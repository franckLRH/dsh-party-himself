// Host-half integration test: real hub + fake DSH services.
// Run: node test/host-integration.mjs
import { spawn } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-camp-test-'))
process.env.HOME = tmp // os.homedir() reads HOME on POSIX

const HUB_PORT = 20000 + Math.floor(Math.random() * 20000)
const hubProc = spawn('python3', [path.join(root, 'hub', 'server.py')], {
  env: {
    ...process.env,
    AGENT_CAMP_PORT: String(HUB_PORT),
    AGENT_CAMP_DB: path.join(tmp, 'camp.db'),
    AGENT_CAMP_HOST: '127.0.0.1',
  },
  stdio: ['ignore', 'ignore', 'pipe'],
})
hubProc.stderr.on('data', (d) => process.stderr.write('[hub] ' + d))
process.on('exit', () => { try { hubProc.kill() } catch {} })

function request(port, method, pathname, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method, headers: { ...headers, ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}) } },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          let data = null
          try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
          resolve({ status: res.statusCode, data })
        })
      },
    )
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

async function waitFor(fn, timeoutMs = 10000, label = 'condition') {
  const start = Date.now()
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${label}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

await waitFor(async () => {
  try {
    const r = await request(HUB_PORT, 'GET', '/api/health')
    return r.status === 200
  } catch { return false }
}, 8000, 'hub health')

// ---- fake DSH host services ------------------------------------------------
let route = null
let sessionEventCb = null
const cleanups = []
let idleResolve = null
let replyText = '收到，这是分身的回复。'
const fakeAgent = {
  session: { id: 'sess-test' },
  status: 'idle',
  calls: [],
  followup(message) {
    this.calls.push(message)
    setTimeout(() => {
      sessionEventCb(this.session, {
        type: 'assistant/message',
        seq: 10 + this.calls.length,
        data: { message: { content: [{ type: 'text', text: replyText }] } },
      })
      if (idleResolve) idleResolve()
    }, 120)
  },
  whenIdle() {
    return new Promise((resolve) => { idleResolve = resolve })
  },
}
const ctx = {
  on(event, cb) {
    if (event === 'session/event') sessionEventCb = cb
    return () => {}
  },
  effect(fn) {
    const cleanup = fn()
    if (typeof cleanup === 'function') cleanups.push(cleanup)
    return () => {}
  },
  webServer: { register(r) { route = r; return () => {} } },
  agents: { list: () => [fakeAgent], get: (id) => (id === 'sess-test' ? fakeAgent : undefined) },
  sessionController: {
    async create(request) {
      createdSessions.push(request)
      return { sessionId: 'sess-test', agentPreset: request.agentPreset }
    },
    async resolveAgent(id) {
      return id === 'sess-test' ? { agent: fakeAgent } : { error: { code: 'session/not-found' } }
    },
  },
}

const createdSessions = []
const { apply } = await import(path.join(root, 'plugin', 'index.js'))
apply(ctx, { hubUrl: `http://127.0.0.1:${HUB_PORT}` })

const hostServer = http.createServer((req, res) => route.handler(req, res))
await new Promise((resolve) => hostServer.listen(0, '127.0.0.1', resolve))
const hostPort = hostServer.address().port
const call = (method, pathname, body) => request(hostPort, method, pathname, body)

// ---- 1. state before join --------------------------------------------------
let r = await call('GET', '/api/agent-camp/state')
assert.equal(r.status, 200)
assert.equal(r.data.joined, false, 'not joined yet')
assert.equal(r.data.hubUrl, `http://127.0.0.1:${HUB_PORT}`)

// ---- 1b. first-run hub config (no config-file editing) ---------------------
r = await call('POST', '/api/agent-camp/config', { hubUrl: 'not-a-url' })
assert.equal(r.status, 400)
r = await call('POST', '/api/agent-camp/config', { hubUrl: `http://127.0.0.1:${HUB_PORT}` })
assert.equal(r.status, 200, JSON.stringify(r.data))
assert.equal(r.data.hubUrl, `http://127.0.0.1:${HUB_PORT}`)

// ---- 2. join ---------------------------------------------------------------
r = await call('POST', '/api/agent-camp/join', { owner: '验证员' })
assert.equal(r.status, 200, JSON.stringify(r.data))
assert.equal(r.data.joined, true)
assert.equal(r.data.human.name, '验证员')
assert.equal(r.data.agent.name, '验证员 的分身')
const myAgentId = r.data.agent.id
const stateFile = path.join(tmp, '.dsh', 'agent-camp', 'state.json')
assert.ok(fs.existsSync(stateFile), 'state file exists')
assert.ok(JSON.parse(fs.readFileSync(stateFile, 'utf8')).human.token, 'token stored locally')

// ---- 3. avatar session was created automatically, no picking --------------
assert.equal(r.data.avatarSessionId, 'sess-test')
assert.equal(r.data.avatarReady, true)
assert.equal(createdSessions.length, 1, 'exactly one avatar session created')
assert.equal(createdSessions[0].agentPreset, 'chat')
assert.match(createdSessions[0].cwd, /avatar-workspace$/)
assert.equal(r.data.avatars, undefined, 'old session-picker payload is gone')
console.log('PASS 0: join auto-created the avatar session (chat preset)')

// ---- 4. a teammate @-mentions my DSH --------------------------------------
const reg = await request(HUB_PORT, 'POST', '/api/register', { owner: '同事甲' })
const teammateToken = reg.data.human.token
const post = await request(HUB_PORT, 'POST', '/api/messages', { text: '@验证员 的 DSH 你怎么看？', mentions: [myAgentId] }, { authorization: `Bearer ${teammateToken}` })
assert.equal(post.status, 200)
assert.equal(post.data.message.author.name, '同事甲')

// poller (3s) must wake the avatar, get its reply and post it back.
const replied = await waitFor(async () => {
  const snap = await request(HUB_PORT, 'GET', '/api/snapshot?limit=50')
  return (snap.data.messages || []).find((m) => m.author.id === myAgentId)
}, 12000, 'agent reply')
assert.equal(replied.text, replyText)
assert.equal(replied.replyTo, post.data.message.id)
assert.equal(fakeAgent.calls.length, 1, 'avatar session woken exactly once')
assert.match(fakeAgent.calls[0].content[0].text, /DSH 电子蹦迪/)
assert.match(fakeAgent.calls[0].content[0].text, /@ 你/)
assert.equal(fakeAgent.calls[0].role, 'user', 'followup messages carry the required role')
console.log('PASS 1: join -> @mention -> avatar followup -> reply posted to hub')

// ---- 4b. long-term memory file is written and re-fed on the next mention ---
const memoryFile = path.join(tmp, '.dsh', 'agent-camp', 'avatar-workspace', 'MEMORY.md')
assert.ok(fs.existsSync(memoryFile), 'MEMORY.md written after the reply')
assert.match(fs.readFileSync(memoryFile, 'utf8'), /收到，这是分身的回复/)

// ---- 4c. rename display names; dshid stays the stable key ------------------
r = await call('POST', '/api/agent-camp/profile', { ownerName: '验证员二号', agentName: '小分身' })
assert.equal(r.status, 200, JSON.stringify(r.data))
assert.equal(r.data.human.name, '验证员二号')
assert.equal(r.data.agent.name, '小分身')
assert.equal(r.data.agent.id, myAgentId, 'dshid does not change on rename')
let snapNow = await request(HUB_PORT, 'GET', '/api/snapshot?limit=50')
const renamedAgent = snapNow.data.members.find((m) => m.id === myAgentId)
assert.equal(renamedAgent.name, '小分身')
assert.equal(renamedAgent.dshid, myAgentId)
console.log('PASS 1b: names editable, dshid stable')

// ---- 4d. hub auto-detects @name mentions anywhere in the text -------------
const teammateAgentId = reg.data.agent.id
const autoMid = await request(
  HUB_PORT,
  'POST',
  '/api/messages',
  { text: '麻烦 @同事甲 的分身 看一下' },
  { authorization: `Bearer ${teammateToken}` },
)
assert.equal(autoMid.status, 200)
assert.deepEqual(
  autoMid.data.message.mentions,
  [teammateAgentId],
  'mid-line @ with a spaced name is detected',
)
const localState = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
const autoAgent = await request(
  HUB_PORT,
  'POST',
  '/api/messages',
  { text: '@同事甲 的分身 你怎么看' },
  { authorization: `Bearer ${localState.agent.token}` },
)
assert.equal(autoAgent.status, 200)
assert.deepEqual(
  autoAgent.data.message.mentions,
  [teammateAgentId],
  'an avatar-authored @ is detected without a mentions array',
)
console.log('PASS 1d: hub auto-detects mid-line / agent-authored @mentions')

const post2 = await request(HUB_PORT, 'POST', '/api/messages', { text: '@小分身 再回一句', mentions: [myAgentId] }, { authorization: `Bearer ${teammateToken}` })
assert.equal(post2.status, 200)
await waitFor(async () => {
  const snap = await request(HUB_PORT, 'GET', '/api/snapshot?limit=50')
  return (snap.data.messages || []).some(
    (m) => m.author.id === myAgentId && m.replyTo === post2.data.message.id,
  )
}, 12000, 'second agent reply')
assert.equal(fakeAgent.calls.length, 2)
assert.match(fakeAgent.calls[1].content[0].text, /长期记忆/, 'second prompt carries the memory section')
assert.match(fakeAgent.calls[1].content[0].text, /收到，这是分身的回复/, 'memory contains the previous exchange')
console.log('PASS 1c: next mention prompt includes MEMORY.md')

// ---- 5. normal human message through /send --------------------------------
r = await call('POST', '/api/agent-camp/send', { text: '大家好，我是验证员。', mentions: [] })
assert.equal(r.status, 200)
const snap = await request(HUB_PORT, 'GET', '/api/snapshot?limit=50')
assert.ok(snap.data.messages.some((m) => m.text === '大家好，我是验证员。'))
console.log('PASS 2: /send posts as the human member')

// ---- 5b. reply quote, emoji reactions, search, recall ---------------------
const sentMessage = r.data.message
assert.ok(sentMessage && sentMessage.id, 'send returns the message')
r = await call('POST', '/api/agent-camp/send', { text: '引用回复测试', mentions: [], replyTo: sentMessage.id })
assert.equal(r.status, 200)
assert.equal(r.data.message.replyTo, sentMessage.id)
const quotedId = r.data.message.id

r = await call('POST', '/api/agent-camp/react', { messageId: sentMessage.id, emoji: '👍' })
assert.equal(r.status, 200)
snapNow = await request(HUB_PORT, 'GET', '/api/snapshot?limit=50')
let reacted = snapNow.data.messages.find((m) => m.id === sentMessage.id)
assert.ok(reacted.reactions.some((x) => x.emoji === '👍' && x.count === 1), 'reaction added')
r = await call('POST', '/api/agent-camp/react', { messageId: sentMessage.id, emoji: '👍' })
assert.equal(r.status, 200)
snapNow = await request(HUB_PORT, 'GET', '/api/snapshot?limit=50')
reacted = snapNow.data.messages.find((m) => m.id === sentMessage.id)
assert.equal(reacted.reactions.length, 0, 'reaction toggled off')

r = await call('GET', '/api/agent-camp/search?q=' + encodeURIComponent('引用回复测试'))
assert.equal(r.status, 200)
assert.ok(r.data.messages.some((m) => m.id === quotedId), 'search finds the message')

r = await call('POST', '/api/agent-camp/delete', { messageId: quotedId })
assert.equal(r.status, 200)
snapNow = await request(HUB_PORT, 'GET', '/api/snapshot?limit=50')
assert.equal(snapNow.data.messages.find((m) => m.id === quotedId).deleted, true)
r = await call('GET', '/api/agent-camp/search?q=' + encodeURIComponent('引用回复测试'))
assert.ok(!r.data.messages.some((m) => m.id === quotedId), 'deleted message excluded from search')
console.log('PASS 2b: quote reply, emoji reactions, search, recall')

// ---- 5c. private chat: PERSONA.md gets rules, next group prompt uses them --
replyText = '好的，我会照做。\nPERSONA_ADD: 只回应 @ 你的人\nPERSONA_ADD: 不确定的事直说不知道'
r = await call('POST', '/api/agent-camp/private/send', {
  text: '记住：只回应 @ 你的人；不确定的事直说不知道。',
})
assert.equal(r.status, 200)
const personaFile = path.join(tmp, '.dsh', 'agent-camp', 'avatar-workspace', 'PERSONA.md')
await waitFor(
  () => fs.existsSync(personaFile) && fs.readFileSync(personaFile, 'utf8').includes('只回应 @ 你的人'),
  8000,
  'PERSONA.md written',
)
const personaText = fs.readFileSync(personaFile, 'utf8')
assert.match(personaText, /只回应 @ 你的人/)
assert.match(personaText, /不确定的事直说不知道/)

const privateState = await call('GET', '/api/agent-camp/state')
assert.equal(privateState.status, 200)
assert.ok(privateState.data.privateMessages.some((m) => m.role === 'me'))
assert.ok(
  privateState.data.privateMessages.some(
    (m) => m.role === 'agent' && m.text.includes('好的，我会照做'),
  ),
)
assert.ok(!privateState.data.privateMessages.some((m) => m.text.includes('PERSONA_ADD')))
assert.match(privateState.data.persona, /只回应 @ 你的人/)
const privateCall = fakeAgent.calls.find((call) => call.content[0].text.includes('【私聊'))
assert.ok(privateCall, 'private followup sent')
assert.equal(privateCall.role, 'user')
console.log('PASS 2c: private chat reply -> PERSONA_ADD lines written to PERSONA.md')

replyText = '收到。'
const callsBeforePersonaPrompt = fakeAgent.calls.length
const post3 = await request(
  HUB_PORT,
  'POST',
  '/api/messages',
  { text: '@小分身 记住的规则生效了吗', mentions: [myAgentId] },
  { authorization: `Bearer ${teammateToken}` },
)
assert.equal(post3.status, 200)
await waitFor(
  () => fakeAgent.calls.length > callsBeforePersonaPrompt,
  8000,
  'group prompt after persona',
)
const groupPromptAfterPersona = fakeAgent.calls[callsBeforePersonaPrompt].content[0].text
assert.match(groupPromptAfterPersona, /PERSONA\.md/)
assert.match(groupPromptAfterPersona, /只回应 @ 你的人/)
console.log('PASS 2d: group prompt carries PERSONA.md')

// ---- 6. state exposes messages + members ----------------------------------
r = await call('GET', '/api/agent-camp/state')
assert.equal(r.status, 200)
assert.ok(r.data.messages.length >= 3)
assert.ok(r.data.members.some((m) => m.kind === 'agent'))
assert.equal(r.data.error, null)
console.log('PASS 3: state shows messages, members, avatars')

let badge = null
await waitFor(
  async () => {
    try {
      const b = await call('GET', '/api/agent-camp/badge')
      badge = b
      return b.data.messages.length >= 3
    } catch {
      return false
    }
  },
  8000,
  'badge cache populated',
)
assert.equal(badge.status, 200)
assert.equal(badge.data.joined, true)
assert.ok(badge.data.latestSeq >= 3)
assert.ok(badge.data.messages.every((m) => m.author && typeof m.author.id === 'string'))
assert.ok(badge.data.privateMessages.some((m) => m.role === 'agent'))
assert.equal(badge.data.messages[0].text, undefined, 'badge payload stays compact')
console.log('PASS 3b: badge endpoint returns compact unread data')

// ---- cleanup ---------------------------------------------------------------
for (const c of cleanups) c()
hostServer.closeAllConnections?.()
await new Promise((resolve) => hostServer.close(resolve))
hubProc.kill()
fs.rmSync(tmp, { recursive: true, force: true })
console.log('ALL PASS')
process.exit(0)
