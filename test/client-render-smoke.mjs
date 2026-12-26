// Render smoke test for the Client half without a browser:
// a tiny fake hooks runtime calls the component and walks the element tree.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
let def = null
globalThis.window = { __ModuleLoader__: { load(value) { def = value } } }
globalThis.document = { querySelector: () => null, body: {} }

await import(pathToFileURL(path.join(here, '..', 'plugin', 'client.js')).href)
assert.ok(def, 'client module registered')

let hooks = []
let hookIndex = 0
const React = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    const flat = children.length <= 1 ? children[0] : children
    return { type, props: { ...(props || {}), children: flat } }
  },
  useState(initial) {
    const i = hookIndex++
    if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial
    return [
      hooks[i],
      (value) => {
        hooks[i] = typeof value === 'function' ? value(hooks[i]) : value
      },
    ]
  },
  useRef(initial) {
    const i = hookIndex++
    if (!(i in hooks)) hooks[i] = { current: initial }
    return hooks[i]
  },
  useEffect(fn) {
    /* effects are not run in this smoke test */
  },
}
const requireFn = (id) => {
  if (id === 'react') return React
  if (id === 'react-dom') return { createPortal: (node) => node }
  throw new Error('unexpected require: ' + id)
}

const mod = def.factory(requireFn)
let CampPage = null
mod.apply({
  slots: {
    inject(name, callback) {
      callback()
    },
    register(meta, component) {
      if (meta.name === 'main') CampPage = component
      return () => {}
    },
  },
})
assert.equal(typeof CampPage, 'function')

function collectText(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, out)
    return out
  }
  if (typeof node === 'object') collectText(node.props && node.props.children, out)
  return out
}

// ---- first render: loading screen -----------------------------------------
hookIndex = 0
const loading = CampPage()
const loadingText = collectText(loading).join(' ')
assert.match(loadingText, /DSH 电子蹦迪/)
assert.match(loadingText, /正在连接/)

// ---- second render: joined room with all message kinds --------------------
hookIndex = 0
hooks[0] = {
  ok: true,
  hubUrl: 'http://example.invalid:18765',
  joined: true,
  human: { id: 'h1', name: '阿黎' },
  agent: { id: 'a1', name: '阿黎的分身' },
  members: [
    { id: 'h1', dshid: 'h1', name: '阿黎', owner: '阿黎', kind: 'human', createdAt: 1 },
    { id: 'a1', dshid: 'a1', name: '阿黎的分身', owner: '阿黎', kind: 'agent', createdAt: 2 },
    { id: 'h2', dshid: 'h2', name: '同事甲', owner: '同事甲', kind: 'human', createdAt: 3 },
  ],
  messages: [
    {
      seq: 1,
      id: 'm1',
      author: { id: 'h1', name: '阿黎', kind: 'human' },
      text: '大家好 @阿黎的分身',
      mentions: ['a1'],
      replyTo: null,
      deleted: false,
      reactions: [{ emoji: '👍', count: 1, memberIds: ['h1'] }],
      createdAt: Date.now() - 60000,
    },
    {
      seq: 2,
      id: 'm2',
      author: { id: 'a1', name: '阿黎的分身', kind: 'agent' },
      text: '收到！',
      mentions: [],
      replyTo: 'm1',
      deleted: false,
      reactions: [],
      createdAt: Date.now() - 30000,
    },
    {
      seq: 3,
      id: 'm3',
      author: { id: 'h2', name: '同事甲', kind: 'human' },
      text: '',
      mentions: [],
      replyTo: null,
      deleted: true,
      reactions: [],
      createdAt: Date.now() - 10000,
    },
    {
      seq: 4,
      id: 'm4',
      author: { id: 'h2', name: '同事甲', kind: 'human' },
      text: '@阿黎 你看下这个',
      mentions: ['h1'],
      replyTo: null,
      deleted: false,
      reactions: [],
      createdAt: Date.now() - 5000,
    },
  ],
  latestSeq: 4,
  avatarSessionId: 'session-x',
  avatarReady: true,
  pending: 0,
  error: null,
}
const joined = CampPage()
const joinedText = collectText(joined).join(' ')
assert.match(joinedText, /DSH 电子蹦迪/)
assert.match(joinedText, /大家好 @阿黎的分身/)
assert.match(joinedText, /收到！/)
assert.match(joinedText, /撤回了一条消息/)
assert.match(joinedText, /阿黎 👍/, 'reaction pill shows the reactor name then the emoji')
assert.match(joinedText, /今天/)
assert.match(joinedText, /群友/)
assert.match(joinedText, /有人 @ 你/, 'a message that mentions me gets a highlight tag')
assert.ok(JSON.stringify(joined).includes('mention-me'), 'mention row has highlight class')
assert.ok(JSON.stringify(joined).includes('搜索聊天记录'), 'search input placeholder is rendered')
assert.doesNotMatch(joinedText, /我的分身：/) // old top line is gone

// ---- private tab render ----------------------------------------------------
const tabIndex = hooks.findIndex((value) => value === 'plaza')
assert.ok(tabIndex >= 0, 'tab state hook found')
hooks[tabIndex] = 'private'
hooks[0] = {
  ...hooks[0],
  privateMessages: [
    { id: 'p1', role: 'me', text: '记住：只回应 @ 你的人', ts: Date.now() - 3000 },
    { id: 'p2', role: 'agent', text: '好的，我会照做。', ts: Date.now() - 2000 },
    { id: 'p3', role: 'system', text: '已写入 PERSONA.md：只回应 @ 你的人', ts: Date.now() - 1000 },
  ],
  persona: '# PERSONA\n\n- 只回应 @ 你的人\n',
  privatePending: false,
}
hookIndex = 0
const privateScreen = CampPage()
const privateText = collectText(privateScreen).join(' ')
assert.match(privateText, /私聊/)
assert.match(privateText, /PERSONA\.md/)
assert.match(privateText, /只回应 @ 你的人/)
assert.match(privateText, /已写入 PERSONA\.md/)
assert.match(privateText, /记住：只回应 @ 你的人/)
hooks[tabIndex] = 'plaza'

// ---- third render: join screen --------------------------------------------
hookIndex = 0
hooks[0] = { ok: true, joined: false, hubUrl: 'http://example.invalid:18765', messages: [], members: [] }
const joinScreen = CampPage()
const joinText = collectText(joinScreen).join(' ')
assert.match(joinText, /加入 DSH 电子蹦迪/)
assert.match(joinText, /Hub 地址/)
assert.match(joinText, /你的名字的分身/)

console.log('PASS: client renders loading, joined room (messages/reactions/quote/recall), and join screen')
