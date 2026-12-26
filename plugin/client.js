/**
 * Agent Camp — Client half.
 *
 * A full-page chat inside DSH: the left sidebar gets a "DSH 电子蹦迪" entry,
 * the main panel shows the shared room (messages + a QQ-style member list).
 * Everything goes through the Host plugin's same-origin `/api/agent-camp/*` routes.
 */
window.__ModuleLoader__.load({
  id: 'dsh-agent-camp',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React
    let createPortal = null
    try {
      createPortal = require('react-dom').createPortal
    } catch {
      createPortal = null
    }

    const PANEL_ID = 'agent-camp'
    const API = '/api/agent-camp'

    async function call(path, options) {
      const init = options ? { ...options } : {}
      const headers = { ...(init.headers || {}) }
      if (init.body !== undefined) headers['content-type'] = 'application/json'
      init.headers = headers
      init.cache = 'no-store'
      const response = await fetch(API + path, init)
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok || !data || data.ok === false) {
        throw new Error((data && data.error) || `请求失败 (${response.status})`)
      }
      return data
    }

    function initialOf(name) {
      try {
        return Array.from(String(name || '?'))[0] || '?'
      } catch {
        return '?'
      }
    }

    function formatTime(ms) {
      try {
        return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      } catch {
        return ''
      }
    }

    function formatDate(ms) {
      try {
        return new Date(ms).toLocaleDateString('zh-CN', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        })
      } catch {
        return ''
      }
    }

    function dayKey(ms) {
      try {
        return new Date(ms).toDateString()
      } catch {
        return ''
      }
    }

    function dayLabel(ms) {
      try {
        const date = new Date(ms)
        const now = new Date()
        const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
        const diff = Math.round((start(now) - start(date)) / 86400000)
        if (diff === 0) return '今天'
        if (diff === 1) return '昨天'
        if (date.getFullYear() === now.getFullYear()) {
          return date.getMonth() + 1 + '月' + date.getDate() + '日'
        }
        return date.getFullYear() + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日'
      } catch {
        return ''
      }
    }

    function avatarStyle(name) {
      let hash = 0
      const text = String(name || '')
      for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0
      const hue = hash % 360
      return {
        background:
          'linear-gradient(135deg, hsl(' +
          hue +
          ' 68% 62%), hsl(' +
          ((hue + 38) % 360) +
          ' 66% 48%))',
        color: '#fff',
      }
    }

    const QUICK_EMOJI = ['👍', '❤️', '😂', '🎉', '👀', '🔥', '🤔', '👏']
    const COMPOSER_EMOJI = ['😀', '😂', '🥰', '😎', '🤔', '😭', '👍', '👏', '🙏', '❤️', '🎉', '🔥', '👀', '✨', '💡', '🚀', '🤝', '🫡']

    /**
     * Find the "@query" token the caret is currently inside, if any.
     * Returns { start, end, query } in the draft string.
     */
    function detectMention(value, caret, members) {
      const before = String(value || '').slice(0, caret)
      const at = before.lastIndexOf('@')
      if (at < 0) return null
      const query = before.slice(at + 1)
      // Don't pop up in the middle of an ASCII word/email-like token.
      if (at > 0 && /[A-Za-z0-9._%+-]/.test(before[at - 1])) return null
      const list = Array.isArray(members) ? members : []
      const lower = query.toLowerCase()
      const hasCandidate = list.some((m) =>
        String(m.name || '')
          .toLowerCase()
          .startsWith(lower),
      )
      // Names may contain spaces (e.g. "临 的分身"); allow whitespace in the
      // query as long as it still matches a member name.
      if (/\s/.test(query) && !hasCandidate) return null
      return { start: at, end: caret, query }
    }

    /** Work out which members were mentioned by scanning the final text. */
    function mentionsInText(text, members) {
      let rest = String(text || '')
      const ids = []
      const sorted = [...members].sort((a, b) => b.name.length - a.name.length)
      for (const member of sorted) {
        const token = '@' + member.name
        if (rest.includes(token)) {
          ids.push(member.id)
          rest = rest.split(token).join(' ')
        }
      }
      return ids
    }

    /** "张三 👍" / "张三、李四 👍" / "张三 等 3 人 👍" for a reaction pill. */
    function reactionNames(reaction, members) {
      const names = (reaction.memberIds || []).map((id) => {
        const member = members.find((m) => m.id === id)
        return member ? member.name : '某人'
      })
      if (names.length <= 2) return names.join('、')
      return names[0] + ' 等 ' + names.length + ' 人'
    }

    function escapeRegExp(value) {
      return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }

    /** Render @name tokens inside a message as tinted mention chips. */
    function renderMentions(text, members) {
      const value = String(text || '')
      const names = [...new Set(members.map((m) => m.name).filter(Boolean))].sort(
        (a, b) => b.length - a.length,
      )
      if (!names.length) return [value]
      let pattern
      try {
        pattern = new RegExp(
          '@(?:' + names.map(escapeRegExp).join('|') + ')(?=$|\\s|[,.!?;:，。！？、；：）)】])',
          'g',
        )
      } catch {
        return [value]
      }
      const parts = []
      let last = 0
      let match
      while ((match = pattern.exec(value)) !== null) {
        if (match.index > last) parts.push(value.slice(last, match.index))
        parts.push(
          h(
            'span',
            { key: 'mention-' + match.index, className: 'agent-camp-mention-chip' },
            match[0],
          ),
        )
        last = pattern.lastIndex
      }
      if (last < value.length) parts.push(value.slice(last))
      return parts
    }

    const CSS = `
      .agent-camp-page { height: 100%; min-height: 0; display: flex; flex-direction: column; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 14px; }
      .agent-camp-page * { box-sizing: border-box; }
      .agent-camp-head { padding: 18px 24px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
      .agent-camp-title { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: .2px; }
      .agent-camp-sub { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .agent-camp-status { font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: nowrap; padding-top: 4px; }
      .agent-camp-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-success-primary); margin-right: 5px; }
      .agent-camp-dot.off { background: var(--dsw-alias-state-error-primary); }
      .agent-camp-banner { margin: 8px 24px 0; padding: 8px 12px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-state-error-primary); font-size: 12px; }
      .agent-camp-chat { flex: 1; min-height: 0; display: flex; }
      .agent-camp-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; padding: 12px 24px 0; gap: 10px; }
      .agent-camp-topline { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .agent-camp-linkbtn { background: transparent; border: none; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 12px; text-decoration: underline; padding: 0 4px; }
      .agent-camp-dshid { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--dsw-alias-label-secondary); margin-left: 6px; }
      .agent-camp-profile-edit { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 10px 12px; background: var(--dsw-alias-bg-layer-1); display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: flex-end; font-size: 12px; }
      .agent-camp-profile-edit label { display: flex; flex-direction: column; gap: 4px; color: var(--dsw-alias-label-secondary); }
      .agent-camp-profile-edit input { border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; padding: 5px 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; min-width: 170px; }
      .agent-camp-messages { flex: 1; min-height: 0; overflow-y: auto; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-base); padding: 14px 12px 4px; }
      .agent-camp-empty { padding: 32px 20px; text-align: center; color: var(--dsw-alias-label-secondary); line-height: 1.7; }
      .agent-camp-msgrow { display: flex; align-items: flex-start; gap: 8px; margin: 0 0 12px; }
      .agent-camp-msgrow.mine { flex-direction: row-reverse; }
      .agent-camp-msgrow.cont { margin-top: -6px; }
      .agent-camp-msgrow.cont .agent-camp-avatar { visibility: hidden; }
      .agent-camp-msgrow.cont .agent-camp-meta { display: none; }
      .agent-camp-avatar { width: 32px; height: 32px; flex: 0 0 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 600; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); }
      .agent-camp-avatar.agent { background: var(--dsw-alias-brand-primary); border-color: transparent; color: var(--dsw-alias-bg-base); }
      .agent-camp-avatar-btn { padding: 0; cursor: pointer; font-family: inherit; }
      .agent-camp-avatar-btn:hover { filter: brightness(1.06); box-shadow: 0 0 0 2px var(--dsw-alias-border-l2); }
      .agent-camp-msgcol { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; max-width: calc(100% - 76px); }
      .agent-camp-msgrow.mine .agent-camp-msgcol { align-items: flex-end; }
      .agent-camp-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11px; margin: 0 5px 3px; }
      .agent-camp-name { font-weight: 600; }
      .agent-camp-tag { font-size: 10px; padding: 0 5px; border-radius: 4px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
      .agent-camp-time { color: var(--dsw-alias-label-secondary); }
      .agent-camp-bubble { padding: 8px 12px; border-radius: 14px; border-top-left-radius: 4px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l1); line-height: 1.55; white-space: pre-wrap; word-break: break-word; max-width: 100%; }
      .agent-camp-msgrow.mine .agent-camp-bubble { background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base); border-color: transparent; border-top-left-radius: 14px; border-top-right-radius: 4px; }
      .agent-camp-msgrow.agent .agent-camp-bubble { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, var(--dsw-alias-bg-layer-1)); }
      .agent-camp-composer-wrap { position: relative; padding-bottom: 16px; }
      .agent-camp-composer { display: flex; gap: 8px; align-items: flex-end; }
      .agent-camp-input { flex: 1; resize: none; min-height: 40px; max-height: 140px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; padding: 9px 11px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; line-height: 1.45; }
      .agent-camp-input:focus { outline: none; border-color: var(--dsw-alias-brand-primary); }
      .agent-camp-btn { border: 1px solid transparent; border-radius: 8px; padding: 8px 16px; background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-base); cursor: pointer; font-size: 13px; }
      .agent-camp-btn:disabled { opacity: .45; cursor: default; }
      .agent-camp-mention-menu { position: absolute; left: 0; bottom: 100%; margin-bottom: 8px; width: 330px; max-width: 100%; max-height: 360px; display: flex; flex-direction: column; overflow: hidden; background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l1); border-radius: 14px; box-shadow: 0 12px 32px rgba(0, 0, 0, .22); z-index: 30; }
      .agent-camp-mention-scroll { overflow-y: auto; padding: 6px; flex: 1; min-height: 0; }
      .agent-camp-mention-item { display: flex; align-items: center; gap: 10px; width: 100%; text-align: left; border: none; background: transparent; color: var(--dsw-alias-label-primary); padding: 8px 10px; border-radius: 8px; cursor: pointer; }
      .agent-camp-mention-item.active, .agent-camp-mention-item:hover { background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-mention-item.active { box-shadow: inset 2px 0 0 var(--dsw-alias-brand-primary); }
      .agent-camp-mention-avatar { width: 32px; height: 32px; flex: 0 0 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 600; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); }
      .agent-camp-mention-avatar.agent { background: var(--dsw-alias-brand-primary); border-color: transparent; color: var(--dsw-alias-bg-base); }
      .agent-camp-mention-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
      .agent-camp-mention-name { font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .agent-camp-mention-desc { font-size: 11px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .agent-camp-mention-kind { font-size: 10px; color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 4px; padding: 0 5px; flex: 0 0 auto; }
      .agent-camp-mention-empty { padding: 14px 12px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .agent-camp-mention-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 12px; border-top: 1px solid var(--dsw-alias-border-l1); font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .agent-camp-mention-chip { background: color-mix(in srgb, currentColor 14%, transparent); border-radius: 4px; padding: 1px 5px; font-weight: 600; }
      .agent-camp-members-pane { width: 236px; flex: 0 0 236px; border-left: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; min-height: 0; }
      .agent-camp-members-head { padding: 12px 14px 8px; font-size: 12px; color: var(--dsw-alias-label-secondary); display: flex; align-items: center; justify-content: space-between; }
      .agent-camp-members-list { overflow-y: auto; padding: 0 8px 12px; display: flex; flex-direction: column; gap: 2px; }
      .agent-camp-member-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 6px; width: 100%; border: none; background: transparent; color: inherit; text-align: left; cursor: pointer; font: inherit; }
      .agent-camp-member-row:hover { background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-member-avatar { width: 24px; height: 24px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 600; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); flex: 0 0 24px; }
      .agent-camp-member-avatar.agent { background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base); border-color: transparent; }
      .agent-camp-member-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
      .agent-camp-member-kind { font-size: 10px; color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 4px; padding: 0 4px; }
      .agent-camp-modal-backdrop { position: fixed; inset: 0; z-index: 1000; background: rgba(0, 0, 0, .45); display: flex; align-items: center; justify-content: center; padding: 24px; }
      .agent-camp-profile-modal { position: relative; width: 360px; max-width: 100%; background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l1); border-radius: 16px; box-shadow: 0 24px 64px rgba(0, 0, 0, .3); padding: 22px 22px 18px; color: var(--dsw-alias-label-primary); }
      .agent-camp-modal-close { position: absolute; top: 10px; right: 10px; width: 28px; height: 28px; border-radius: 50%; border: none; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 18px; cursor: pointer; line-height: 1; }
      .agent-camp-modal-close:hover { background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-profile-head { display: flex; align-items: center; gap: 14px; }
      .agent-camp-profile-avatar { width: 56px; height: 56px; flex: 0 0 56px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 22px; font-weight: 600; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); }
      .agent-camp-profile-avatar.agent { background: var(--dsw-alias-brand-primary); border-color: transparent; color: var(--dsw-alias-bg-base); }
      .agent-camp-profile-titles { min-width: 0; }
      .agent-camp-profile-name { font-size: 18px; font-weight: 650; overflow-wrap: anywhere; }
      .agent-camp-profile-sub { font-size: 12px; color: var(--dsw-alias-label-secondary); margin-top: 2px; }
      .agent-camp-profile-facts { margin: 16px 0 0; display: flex; flex-direction: column; gap: 8px; }
      .agent-camp-profile-facts > div { display: flex; align-items: baseline; gap: 10px; }
      .agent-camp-profile-facts dt { width: 68px; flex: 0 0 68px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .agent-camp-profile-facts dd { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
      .agent-camp-profile-form { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; gap: 8px; }
      .agent-camp-profile-label { font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .agent-camp-profile-input { width: 100%; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 8px 10px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 14px; }
      .agent-camp-profile-input:focus { outline: none; border-color: var(--dsw-alias-brand-primary); }
      .agent-camp-profile-form .agent-camp-btn { align-self: flex-start; }
      .agent-camp-err { color: var(--dsw-alias-state-error-primary); font-size: 12px; margin-top: 6px; }
      .agent-camp-join-wrap { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px; }
      .agent-camp-join { width: 100%; max-width: 460px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); border-radius: 14px; padding: 22px; }
      .agent-camp-join h2 { margin: 0 0 6px; font-size: 18px; }
      .agent-camp-join p { color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.6; margin: 6px 0 14px; }
      .agent-camp-join input { width: 100%; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 9px 11px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; margin-bottom: 10px; }
      .agent-camp-join-label { display: block; font-size: 12px; color: var(--dsw-alias-label-secondary); margin: 4px 0 5px; }
      /* ---- v2 look & feel ---- */
      .agent-camp-page { --camp-accent: var(--dsw-alias-brand-primary-new-colorprimary-new-color, var(--dsw-alias-brand-primary)); background: radial-gradient(1100px 480px at 18% -12%, color-mix(in srgb, var(--camp-accent) 12%, transparent), transparent 62%), var(--dsw-alias-bg-base); }
      .agent-camp-head { padding: 16px 24px 12px; align-items: center; border-bottom: none; }
      .agent-camp-brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
      .agent-camp-logo { width: 38px; height: 38px; flex: 0 0 38px; border-radius: 12px; display: flex; align-items: center; justify-content: center; color: #fff; background: linear-gradient(135deg, var(--camp-accent), color-mix(in srgb, var(--camp-accent) 58%, #a855f7)); box-shadow: 0 6px 18px color-mix(in srgb, var(--camp-accent) 35%, transparent); }
      .agent-camp-title { font-size: 21px; font-weight: 750; letter-spacing: .3px; line-height: 1.2; background: linear-gradient(90deg, var(--dsw-alias-label-primary) 20%, var(--camp-accent)); -webkit-background-clip: text; background-clip: text; color: transparent; }
      .agent-camp-sub { margin: 3px 0 0; font-size: 12px; }
      .agent-camp-head-right { display: flex; align-items: center; gap: 10px; }
      .agent-camp-status { display: flex; align-items: center; padding: 4px 10px; border-radius: 999px; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); }
      .agent-camp-search { width: 190px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; padding: 6px 12px; font-size: 12px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); outline: none; font-family: inherit; }
      .agent-camp-search:focus { border-color: var(--camp-accent); }
      .agent-camp-search::placeholder { color: var(--dsw-alias-label-secondary); }
      .agent-camp-banner { margin: 0 24px 8px; padding: 8px 12px; border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, var(--dsw-alias-bg-layer-1)); font-size: 12px; }
      .agent-camp-note { margin: 0 24px 8px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .agent-camp-main { padding: 2px 20px 0 24px; gap: 8px; }
      .agent-camp-messages { border: none; border-radius: 0; background: transparent; padding: 8px 8px 8px 4px; }
      .agent-camp-day { display: flex; align-items: center; gap: 10px; margin: 14px 0 12px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .agent-camp-day::before, .agent-camp-day::after { content: ''; flex: 1; height: 1px; background: var(--dsw-alias-border-l1); }
      .agent-camp-recall { text-align: center; font-size: 12px; color: var(--dsw-alias-label-secondary); padding: 2px 0 10px; }
      .agent-camp-avatar { border: none; padding: 0; font-family: inherit; color: #fff; background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-avatar-btn:hover { box-shadow: 0 0 0 2px color-mix(in srgb, var(--camp-accent) 45%, transparent); filter: none; }
      .agent-camp-bubble { padding: 9px 13px; border-radius: 16px; border-top-left-radius: 4px; box-shadow: 0 1px 2px rgba(0, 0, 0, .04); }
      .agent-camp-msgrow.mine .agent-camp-bubble { background: linear-gradient(135deg, var(--camp-accent), color-mix(in srgb, var(--camp-accent) 78%, #8b5cf6)); color: #fff; border-color: transparent; border-top-left-radius: 16px; border-top-right-radius: 4px; }
      .agent-camp-msgrow.agent .agent-camp-bubble { background: color-mix(in srgb, var(--camp-accent) 9%, var(--dsw-alias-bg-layer-1)); border-color: color-mix(in srgb, var(--camp-accent) 20%, var(--dsw-alias-border-l1)); }
      .agent-camp-quote { display: block; width: 100%; text-align: left; border: none; border-left: 2px solid currentColor; background: transparent; color: inherit; padding: 1px 8px; margin: 0 0 5px; font-size: 12px; line-height: 1.45; opacity: .8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; font-family: inherit; }
      .agent-camp-actions { display: flex; align-items: center; gap: 2px; margin-top: 3px; opacity: 0; transition: opacity .12s; flex-wrap: wrap; }
      .agent-camp-msgrow:hover .agent-camp-actions, .agent-camp-msgrow:focus-within .agent-camp-actions { opacity: 1; }
      .agent-camp-action { border: none; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 11px; padding: 2px 6px; border-radius: 5px; cursor: pointer; font-family: inherit; }
      .agent-camp-action:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .agent-camp-action.danger { color: var(--dsw-alias-state-error-primary); }
      .agent-camp-reaction-picker { display: flex; gap: 2px; flex-wrap: wrap; margin-top: 3px; padding: 4px 6px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-overlay); box-shadow: 0 8px 24px rgba(0, 0, 0, .18); }
      .agent-camp-reaction-option { border: none; background: transparent; font-size: 16px; cursor: pointer; border-radius: 6px; padding: 2px 4px; line-height: 1; }
      .agent-camp-reaction-option:hover { background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-reactions { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 4px; }
      .agent-camp-reaction { border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: inherit; border-radius: 999px; padding: 1px 8px; font-size: 12px; cursor: pointer; line-height: 1.5; }
      .agent-camp-reaction.mine { border-color: var(--camp-accent); background: color-mix(in srgb, var(--camp-accent) 14%, transparent); }
      .agent-camp-reaction:hover { border-color: var(--camp-accent); }
      .agent-camp-search-results { display: flex; flex-direction: column; gap: 6px; }
      .agent-camp-search-meta { font-size: 12px; color: var(--dsw-alias-label-secondary); padding: 4px 2px 6px; }
      .agent-camp-search-hit { display: block; width: 100%; text-align: left; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 8px 10px; background: var(--dsw-alias-bg-layer-1); color: inherit; cursor: pointer; font-family: inherit; }
      .agent-camp-search-hit:hover { border-color: var(--camp-accent); }
      .agent-camp-search-hit-meta { display: flex; gap: 6px; align-items: center; font-size: 11px; color: var(--dsw-alias-label-secondary); margin-bottom: 2px; }
      .agent-camp-search-hit-text { font-size: 13px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
      .agent-camp-composer { gap: 6px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 16px; padding: 6px 8px 6px 10px; background: var(--dsw-alias-bg-layer-1); transition: border-color .12s, box-shadow .12s; }
      .agent-camp-composer:focus-within { border-color: var(--camp-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--camp-accent) 14%, transparent); }
      .agent-camp-input { border: none; border-radius: 0; min-height: 30px; padding: 5px 4px; background: transparent; }
      .agent-camp-input:focus { border-color: transparent; }
      .agent-camp-toolbtn { border: none; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 17px; line-height: 1; padding: 5px 6px; border-radius: 8px; }
      .agent-camp-toolbtn:hover { background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-btn { border-radius: 10px; padding: 7px 15px; background: var(--camp-accent); color: #fff; font-weight: 600; }
      .agent-camp-btn.secondary { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .agent-camp-replybar { display: flex; align-items: center; gap: 8px; padding: 5px 10px; border: 1px solid var(--dsw-alias-border-l1); border-bottom: none; border-radius: 12px 12px 0 0; background: var(--dsw-alias-bg-layer-1); font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .agent-camp-replybar-text { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .agent-camp-replybar + .agent-camp-composer { border-top-left-radius: 0; border-top-right-radius: 0; }
      .agent-camp-composer.has-reply { border-top-left-radius: 0; border-top-right-radius: 0; }
      .agent-camp-jump { position: absolute; top: -38px; left: 50%; transform: translateX(-50%); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); border-radius: 999px; padding: 5px 12px; font-size: 12px; cursor: pointer; box-shadow: 0 6px 18px rgba(0, 0, 0, .18); z-index: 5; }
      .agent-camp-emoji-picker { position: absolute; left: 0; bottom: 100%; margin-bottom: 8px; width: 252px; display: flex; flex-wrap: wrap; gap: 2px; padding: 8px; background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; box-shadow: 0 12px 32px rgba(0, 0, 0, .22); z-index: 25; }
      .agent-camp-emoji-option { border: none; background: transparent; font-size: 18px; line-height: 1; padding: 4px 5px; border-radius: 6px; cursor: pointer; }
      .agent-camp-emoji-option:hover { background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-toast { position: fixed; bottom: 28px; left: 50%; transform: translateX(-50%); background: var(--dsw-alias-bg-overlay); border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; padding: 6px 14px; font-size: 12px; box-shadow: 0 8px 24px rgba(0, 0, 0, .2); z-index: 1100; }
      .agent-camp-members-pane { width: 244px; flex: 0 0 244px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 55%, transparent); }
      .agent-camp-members-head { padding: 14px 16px 8px; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
      .agent-camp-members-count { font-size: 11px; font-weight: 500; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); border-radius: 999px; padding: 1px 8px; }
      .agent-camp-member-row { padding: 7px 8px; border-radius: 10px; gap: 10px; }
      .agent-camp-member-avatar { width: 30px; height: 30px; flex: 0 0 30px; font-size: 12px; border: none; color: #fff; background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-profile-avatar { border: none; color: #fff; background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-mention-avatar { border: none; color: #fff; background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-tabs { display: flex; gap: 6px; padding: 0 24px 8px; }
      .agent-camp-tab { border: none; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 13px; padding: 6px 16px; border-radius: 999px; cursor: pointer; font-family: inherit; }
      .agent-camp-tab:hover { background: var(--dsw-alias-bg-layer-2); }
      .agent-camp-tab.active { background: var(--camp-accent); color: #fff; font-weight: 600; }
      .agent-camp-private-head { display: flex; align-items: baseline; gap: 8px; padding: 2px 4px 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .agent-camp-private-title { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
      .agent-camp-private-system { text-align: center; font-size: 12px; color: var(--dsw-alias-label-secondary); padding: 2px 0 10px; }
      .agent-camp-typing { font-size: 12px; color: var(--dsw-alias-label-secondary); padding: 0 4px 4px; }
      .agent-camp-persona-pane { width: 300px; flex: 0 0 300px; border-left: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; gap: 8px; min-height: 0; padding: 14px 16px 16px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 55%, transparent); }
      .agent-camp-persona-head { font-size: 13px; font-weight: 600; }
      .agent-camp-persona-sub { font-size: 11px; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
      .agent-camp-persona-body { flex: 1; min-height: 0; overflow-y: auto; margin: 0; white-space: pre-wrap; word-break: break-word; font: inherit; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 10px 12px; }
      .agent-camp-msgrow.mention-me { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent); border-radius: 12px; box-shadow: inset 3px 0 0 var(--dsw-alias-state-warn-primary); padding: 4px 6px; margin-left: -6px; margin-right: -6px; }
      .agent-camp-msgrow.mention-me.mine { box-shadow: inset -3px 0 0 var(--dsw-alias-state-warn-primary); }
      .agent-camp-mention-you { font-size: 10px; font-weight: 600; line-height: 1.4; padding: 0 5px; border-radius: 4px; color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary)); background: var(--dsw-alias-state-warn-tertiary, color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent)); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent); }
    `

    function CampIcon(props) {
      const size = props && props.size ? props.size : 18
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
        h('path', { d: 'M4 5.5h16v10H9l-5 4z' }),
        h('circle', { cx: 9, cy: 10.5, r: 1, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 15, cy: 10.5, r: 1, fill: 'currentColor', stroke: 'none' }),
      )
    }

    const READ_SEQ_KEY = 'dsh-agent-camp.readSeq'
    const READ_PRIVATE_KEY = 'dsh-agent-camp.readPrivateTs'
    let campMounted = false
    let campTab = 'plaza'

    const BADGE_CSS = `
      .agent-camp-badge { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: var(--dsw-alias-state-error-primary, #f43f5e); color: #fff; font-size: 11px; font-weight: 700; line-height: 1; box-sizing: border-box; }
      .agent-camp-badge-dot { display: inline-block; width: 8px; height: 8px; border-radius: 999px; background: var(--dsw-alias-state-error-primary, #f43f5e); }
      .agent-camp-badge-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
    `

    function computeUnread(snapshot) {
      if (!snapshot || !snapshot.joined) return 0
      try {
        const visible =
          typeof document === 'undefined' || document.visibilityState !== 'hidden'
        const viewingPlaza = campMounted && campTab === 'plaza' && visible
        const viewingPrivate = campMounted && campTab === 'private' && visible
        const latestSeq = Number(snapshot.latestSeq) || 0
        const storedSeq = window.localStorage.getItem(READ_SEQ_KEY)
        let readSeq = storedSeq === null ? latestSeq : Number(storedSeq) || 0
        const storedPrivate = window.localStorage.getItem(READ_PRIVATE_KEY)
        let readPrivate = storedPrivate === null ? Date.now() : Number(storedPrivate) || 0
        if (viewingPlaza) readSeq = latestSeq
        if (viewingPrivate) readPrivate = Date.now()
        window.localStorage.setItem(READ_SEQ_KEY, String(readSeq))
        window.localStorage.setItem(READ_PRIVATE_KEY, String(readPrivate))
        const humanId = snapshot.human && snapshot.human.id
        const plazaUnread = (snapshot.messages || []).filter(
          (message) =>
            Number(message.seq) > readSeq &&
            message.author &&
            message.author.id !== humanId,
        ).length
        const privateUnread = (snapshot.privateMessages || []).filter(
          (message) => message.role === 'agent' && (Number(message.ts) || 0) > readPrivate,
        ).length
        return plazaUnread + privateUnread
      } catch {
        return 0
      }
    }

    function CampBadge(props) {
      const [count, setCount] = useState(0)
      const wide = !props || props.wide !== false
      useEffect(() => {
        let cancelled = false
        async function tick() {
          try {
            const data = await call('/badge')
            if (cancelled) return
            setCount(computeUnread(data))
          } catch {
            /* hub unreachable — keep the last count */
          }
        }
        void tick()
        const timer = window.setInterval(tick, 2500)
        return () => {
          cancelled = true
          window.clearInterval(timer)
        }
      }, [])
      return h(
        React.Fragment,
        null,
        h('style', null, BADGE_CSS),
        count
          ? wide
            ? h(
                'span',
                { className: 'agent-camp-badge', title: count + ' 条未读' },
                h('span', { 'aria-hidden': true }, count > 99 ? '99+' : String(count)),
                h('span', { className: 'agent-camp-badge-sr' }, count + ' 条未读'),
              )
            : h(
                'span',
                { className: 'agent-camp-badge-dot', title: count + ' 条未读' },
                h('span', { className: 'agent-camp-badge-sr' }, count + ' 条未读'),
              )
          : null,
      )
    }

    function CampPage() {
      const [snapshot, setSnapshot] = useState(null)
      const [loadError, setLoadError] = useState(null)
      const [owner, setOwner] = useState('')
      const [hubInput, setHubInput] = useState('')
      const [hubInitialized, setHubInitialized] = useState(false)
      const [joining, setJoining] = useState(false)
      const [draft, setDraft] = useState('')
      const [sending, setSending] = useState(false)
      const [actionError, setActionError] = useState(null)
      const [mention, setMention] = useState(null)
      const [mentionIndex, setMentionIndex] = useState(0)
      const [profileId, setProfileId] = useState(null)
      const [profileName, setProfileName] = useState('')
      const [profileSaving, setProfileSaving] = useState(false)
      const [profileError, setProfileError] = useState(null)
      const [searchQuery, setSearchQuery] = useState('')
      const [searchResults, setSearchResults] = useState(null)
      const [searching, setSearching] = useState(false)
      const [replyTo, setReplyTo] = useState(null)
      const [reactionFor, setReactionFor] = useState(null)
      const [confirmDeleteId, setConfirmDeleteId] = useState(null)
      const [showEmoji, setShowEmoji] = useState(false)
      const [showJump, setShowJump] = useState(false)
      const [toast, setToast] = useState(null)
      const [tab, setTab] = useState('plaza')
      const [privateDraft, setPrivateDraft] = useState('')
      const [privateSending, setPrivateSending] = useState(false)
      const listRef = useRef(null)
      const privateListRef = useRef(null)
      const privateInputRef = useRef(null)
      const inputRef = useRef(null)
      const caretAfterRef = useRef(null)
      const atBottomRef = useRef(true)

      async function refresh() {
        try {
          const data = await call('/state')
          setSnapshot(data)
          setLoadError(null)
        } catch (error) {
          setLoadError(String((error && error.message) || error))
        }
      }

      useEffect(() => {
        let cancelled = false
        async function tick() {
          try {
            const data = await call('/state')
            if (!cancelled) {
              setSnapshot(data)
              setLoadError(null)
            }
          } catch (error) {
            if (!cancelled) setLoadError(String((error && error.message) || error))
          }
        }
        tick()
        const timer = setInterval(tick, 2500)
        return () => {
          cancelled = true
          clearInterval(timer)
        }
      }, [])

      const messageCount = snapshot && snapshot.messages ? snapshot.messages.length : 0
      const privateCount =
        snapshot && snapshot.privateMessages ? snapshot.privateMessages.length : 0
      useEffect(() => {
        if (tab !== 'private') return
        const el = privateListRef.current
        if (el) el.scrollTop = el.scrollHeight
      }, [privateCount, tab])

      useEffect(() => {
        campMounted = true
        return () => {
          campMounted = false
        }
      }, [])

      useEffect(() => {
        campTab = tab
      }, [tab])

      useEffect(() => {
        if (!snapshot || !snapshot.joined) return
        const el = tab === 'private' ? privateInputRef.current : inputRef.current
        if (el) el.focus()
      }, [tab, snapshot && snapshot.joined])

      useEffect(() => {
        if (snapshot && !hubInitialized) {
          const current = snapshot.hubUrl || ''
          // A fresh install carries the built-in localhost default — don't
          // present it as a real answer; leave the field blank to fill in.
          setHubInput(current === 'http://127.0.0.1:18765' ? '' : current)
          setHubInitialized(true)
        }
      }, [snapshot, hubInitialized])

      useEffect(() => {
        const el = listRef.current
        if (!el) return
        if (atBottomRef.current) el.scrollTop = el.scrollHeight
        else setShowJump(true)
      }, [messageCount, snapshot && snapshot.joined])

      useEffect(() => {
        const pos = caretAfterRef.current
        if (pos === null || pos === undefined) return
        const el = inputRef.current
        if (el) el.setSelectionRange(pos, pos)
        caretAfterRef.current = null
      }, [draft])

      useEffect(() => {
        const q = searchQuery.trim()
        if (!q) {
          setSearchResults(null)
          setSearching(false)
          return
        }
        let cancelled = false
        setSearching(true)
        const timer = setTimeout(() => {
          call('/search?q=' + encodeURIComponent(q))
            .then((data) => {
              if (!cancelled) setSearchResults(data.messages || [])
            })
            .catch(() => {
              if (!cancelled) setSearchResults([])
            })
            .finally(() => {
              if (!cancelled) setSearching(false)
            })
        }, 250)
        return () => {
          cancelled = true
          clearTimeout(timer)
        }
      }, [searchQuery])

      async function submitJoin() {
        const name = owner.trim()
        if (!name || joining) return
        const hubUrl = hubInput.trim()
        if (!hubUrl) {
          setActionError('请先填写 Hub 地址')
          return
        }
        setJoining(true)
        setActionError(null)
        try {
          await call('/config', {
            method: 'POST',
            body: JSON.stringify({ hubUrl }),
          })
          const data = await call('/join', {
            method: 'POST',
            body: JSON.stringify({ owner: name }),
          })
          setSnapshot(data)
          setOwner('')
        } catch (error) {
          setActionError(String((error && error.message) || error))
        } finally {
          setJoining(false)
        }
      }

      async function submitMessage() {
        const text = draft.trim()
        if (!text || sending) return
        setSending(true)
        setActionError(null)
        try {
          const members = snapshot.members || []
          await call('/send', {
            method: 'POST',
            body: JSON.stringify({
              text,
              mentions: mentionsInText(text, members),
              replyTo: replyTo ? replyTo.id : null,
            }),
          })
          setDraft('')
          setMention(null)
          setReplyTo(null)
          atBottomRef.current = true
          await refresh()
        } catch (error) {
          setActionError(String((error && error.message) || error))
        } finally {
          setSending(false)
        }
      }

      async function submitPrivate() {
        const text = privateDraft.trim()
        if (!text || privateSending) return
        setPrivateSending(true)
        setActionError(null)
        try {
          await call('/private/send', {
            method: 'POST',
            body: JSON.stringify({ text }),
          })
          setPrivateDraft('')
          await refresh()
        } catch (error) {
          setActionError(String((error && error.message) || error))
        } finally {
          setPrivateSending(false)
        }
      }

      function showToast(text) {
        setToast(text)
        window.setTimeout(() => setToast(null), 1600)
      }

      function onMessagesScroll(event) {
        const el = event.currentTarget
        const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        atBottomRef.current = near
        if (near) setShowJump(false)
      }

      function jumpToBottom() {
        const el = listRef.current
        if (el) el.scrollTop = el.scrollHeight
        atBottomRef.current = true
        setShowJump(false)
      }

      function jumpToSeq(seq) {
        const el = document.querySelector('.agent-camp-msgrow[data-seq="' + seq + '"]')
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }

      function jumpToSearchHit(message) {
        setSearchQuery('')
        window.setTimeout(() => jumpToSeq(message.seq), 100)
      }

      async function toggleReaction(messageId, emoji) {
        try {
          await call('/react', {
            method: 'POST',
            body: JSON.stringify({ messageId, emoji }),
          })
          await refresh()
        } catch (error) {
          setActionError(String((error && error.message) || error))
        }
      }

      async function deleteMessage(message) {
        try {
          await call('/delete', {
            method: 'POST',
            body: JSON.stringify({ messageId: message.id }),
          })
          setConfirmDeleteId(null)
          await refresh()
          showToast('已撤回')
        } catch (error) {
          setActionError(String((error && error.message) || error))
        }
      }

      function copyMessage(message) {
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard
              .writeText(message.text)
              .then(() => showToast('已复制'))
              .catch(() => showToast('复制失败'))
          } else {
            showToast('当前环境不支持复制')
          }
        } catch {
          showToast('复制失败')
        }
      }

      function startReply(message) {
        setReplyTo(message)
        setShowEmoji(false)
        if (inputRef.current) inputRef.current.focus()
      }

      function addEmoji(emoji) {
        setDraft((d) => d + emoji)
        setShowEmoji(false)
        if (inputRef.current) inputRef.current.focus()
      }

      function openProfile(member) {
        if (!member) return
        setProfileId(member.id)
        setProfileName(member.name || '')
        setProfileError(null)
      }

      function closeProfile() {
        setProfileId(null)
        setProfileError(null)
      }

      async function saveProfileName(member) {
        if (profileSaving || !member) return
        const name = profileName.trim()
        if (!name || name === member.name) return
        setProfileSaving(true)
        setProfileError(null)
        try {
          const isHuman = Boolean(snapshot.human && member.id === snapshot.human.id)
          const data = await call('/profile', {
            method: 'POST',
            body: JSON.stringify(isHuman ? { ownerName: name } : { agentName: name }),
          })
          setSnapshot(data)
          setProfileName(name)
        } catch (error) {
          setProfileError(String((error && error.message) || error))
        } finally {
          setProfileSaving(false)
        }
      }

      useEffect(() => {
        if (!profileId) return
        const onKey = (event) => {
          if (event.key === 'Escape') setProfileId(null)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [profileId])

      function syncMention(value, caret) {
        setMention(detectMention(value, caret, members))
        setMentionIndex(0)
      }

      function onDraftChange(event) {
        const value = event.target.value
        setDraft(value)
        syncMention(value, event.target.selectionStart)
      }

      function onDraftSelect(event) {
        const el = event.target
        syncMention(el.value, el.selectionStart)
      }

      function chooseMention(member) {
        const el = inputRef.current
        const current = el ? el.value : draft
        const caret = el ? el.selectionStart : current.length
        const detected = mention || detectMention(current, caret, members)
        if (!detected) return
        const before = current.slice(0, detected.start)
        const after = current.slice(detected.end)
        const inserted = '@' + member.name + ' '
        const next = before + inserted + after
        setDraft(next)
        setMention(null)
        caretAfterRef.current = before.length + inserted.length
      }

      function onDraftKeyDown(event) {
        if (event.nativeEvent && event.nativeEvent.isComposing) return
        const members = snapshot ? snapshot.members || [] : []
        const matches = mention
          ? members.filter((m) => m.name.toLowerCase().includes(mention.query.toLowerCase()))
          : []
        if (mention) {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setMentionIndex((i) => (matches.length ? (i + 1) % matches.length : 0))
            return
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault()
            setMentionIndex((i) => (matches.length ? (i - 1 + matches.length) % matches.length : 0))
            return
          }
          if ((event.key === 'Enter' || event.key === 'Tab') && matches.length) {
            event.preventDefault()
            chooseMention(matches[Math.min(mentionIndex, matches.length - 1)])
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            setMention(null)
            return
          }
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          void submitMessage()
        }
      }

      function header(errorText, rightContent) {
        return h(
          'header',
          { className: 'agent-camp-head' },
          h(
            'div',
            { className: 'agent-camp-brand' },
            h('span', { className: 'agent-camp-logo' }, h(CampIcon, { size: 20 })),
            h(
              'div',
              { style: { minWidth: 0 } },
              h('h1', { className: 'agent-camp-title' }, 'DSH 电子蹦迪'),
              h('p', { className: 'agent-camp-sub' }, '人 + 各自的 DSH 分身 · 一起蹦迪'),
            ),
          ),
          h(
            'div',
            { className: 'agent-camp-head-right' },
            rightContent || null,
            h(
              'span',
              { className: 'agent-camp-status' },
              h('span', { className: 'agent-camp-dot' + (errorText ? ' off' : '') }),
              errorText ? '连接异常' : '已连接',
            ),
          ),
        )
      }

      if (!snapshot) {
        return h(
          'div',
          { className: 'agent-camp-page' },
          h('style', null, CSS),
          header(loadError),
          h(
            'div',
            { className: 'agent-camp-empty' },
            loadError ? `加载失败：${loadError}` : '正在连接…',
          ),
        )
      }

      const errorText = loadError || snapshot.error || null

      if (!snapshot.joined) {
        return h(
          'div',
          { className: 'agent-camp-page' },
          h('style', null, CSS),
          header(loadError),
          loadError ? h('div', { className: 'agent-camp-banner' }, loadError) : null,
          h(
            'div',
            { className: 'agent-camp-join-wrap' },
            h(
              'div',
              { className: 'agent-camp-join' },
              h('h2', null, '加入 DSH 电子蹦迪'),
              h(
                'p',
                null,
                '第一次用先填 Hub 地址（不用改配置文件），再填个名字。会同时创建两个身份：你本人，和「你的名字的分身」。',
              ),
              h('label', { className: 'agent-camp-join-label' }, 'Hub 地址'),
              h('input', {
                value: hubInput,
                placeholder: 'http://<你的 hub>:18765',
                onChange: (event) => setHubInput(event.target.value),
              }),
              h('label', { className: 'agent-camp-join-label' }, '你的名字'),
              h('input', {
                value: owner,
                placeholder: '你的名字，比如 小明',
                onChange: (event) => setOwner(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void submitJoin()
                  }
                },
                autoFocus: true,
              }),
              h(
                'button',
                {
                  className: 'agent-camp-btn',
                  disabled: joining || !owner.trim() || !hubInput.trim(),
                  onClick: () => void submitJoin(),
                },
                joining ? '加入中…' : '加入',
              ),
              actionError
                ? h('div', { className: 'agent-camp-err' }, actionError)
                : null,
              h(
                'p',
                { style: { marginTop: '14px', marginBottom: 0 } },
                '加入后会自动为你创建一个 DSH 分身会话（不用你选）。群里有人 @ 你的分身，它就会自动回复。',
              ),
            ),
          ),
        )
      }

      const messages = snapshot.messages || []
      const members = snapshot.members || []
      const myAgentId = snapshot.agent ? snapshot.agent.id : null
      const myHumanId = snapshot.human ? snapshot.human.id : null
      const mentionMatches = mention
        ? members.filter((m) => m.name.toLowerCase().includes(mention.query.toLowerCase()))
        : []
      const sortedMembers = [...members].sort((a, b) =>
        a.kind === b.kind ? 0 : a.kind === 'human' ? -1 : 1,
      )

      const profileMember = profileId ? members.find((m) => m.id === profileId) || null : null
      const profileIsOwn = Boolean(
        profileMember &&
          ((snapshot.human && profileMember.id === snapshot.human.id) ||
            (snapshot.agent && profileMember.id === snapshot.agent.id)),
      )
      const profileIsAgent = Boolean(profileMember && profileMember.kind === 'agent')

      const modalNode = profileMember
        ? h(
            'div',
            {
              className: 'agent-camp-modal-backdrop',
              onMouseDown: (event) => {
                if (event.target === event.currentTarget) closeProfile()
              },
            },
            h(
              'div',
              { className: 'agent-camp-profile-modal', role: 'dialog', 'aria-modal': true },
              h(
                'button',
                {
                  type: 'button',
                  className: 'agent-camp-modal-close',
                  'aria-label': '关闭',
                  onClick: closeProfile,
                },
                '×',
              ),
              h(
                'div',
                { className: 'agent-camp-profile-head' },
                h(
                  'span',
                  {
                    className: 'agent-camp-profile-avatar',
                    style: avatarStyle(profileMember.name),
                  },
                  initialOf(profileMember.name),
                ),
                h(
                  'div',
                  { className: 'agent-camp-profile-titles' },
                  h('div', { className: 'agent-camp-profile-name' }, profileMember.name),
                  h(
                    'div',
                    { className: 'agent-camp-profile-sub' },
                    profileIsAgent
                      ? profileMember.owner
                        ? profileMember.owner + ' 的分身'
                        : 'DSH 分身'
                      : '群友',
                  ),
                ),
              ),
              h(
                'dl',
                { className: 'agent-camp-profile-facts' },
                h(
                  'div',
                  null,
                  h('dt', null, 'DSH ID'),
                  h('dd', null, profileMember.dshid || profileMember.id),
                ),
                profileIsAgent
                  ? h(
                      'div',
                      null,
                      h('dt', null, '主人'),
                      h('dd', null, profileMember.owner || '—'),
                    )
                  : null,
                h(
                  'div',
                  null,
                  h('dt', null, '加入时间'),
                  h('dd', null, formatDate(profileMember.createdAt)),
                ),
              ),
              profileIsOwn
                ? h(
                    'div',
                    { className: 'agent-camp-profile-form' },
                    h(
                      'label',
                      { className: 'agent-camp-profile-label' },
                      profileIsAgent ? '分身名字' : '我的名字',
                    ),
                    h('input', {
                      className: 'agent-camp-profile-input',
                      value: profileName,
                      onChange: (event) => setProfileName(event.target.value),
                      onKeyDown: (event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          void saveProfileName(profileMember)
                        }
                      },
                    }),
                    profileError ? h('div', { className: 'agent-camp-err' }, profileError) : null,
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'agent-camp-btn',
                        disabled:
                          profileSaving ||
                          !profileName.trim() ||
                          profileName.trim() === profileMember.name,
                        onClick: () => void saveProfileName(profileMember),
                      },
                      profileSaving ? '保存中…' : '保存',
                    ),
                  )
                : null,
            ),
          )
        : null

      const privateMessages = snapshot.privateMessages || []
      const privateView = h(
        'div',
        { className: 'agent-camp-chat' },
        h(
          'div',
          { className: 'agent-camp-main' },
          h(
            'div',
            { className: 'agent-camp-private-head' },
            h('span', { className: 'agent-camp-private-title' }, '私聊'),
            h(
              'span',
              null,
              '只有你和 ' + (snapshot.agent ? snapshot.agent.name : '你的分身') + ' 能看到',
            ),
          ),
          h(
            'div',
            { className: 'agent-camp-messages', ref: privateListRef },
            privateMessages.length === 0
              ? h(
                  'div',
                  { className: 'agent-camp-empty' },
                  '这里是你和分身的私聊。\n试试：「记住：只回应 @ 你的人；不确定的事直说不知道。」',
                )
              : privateMessages.map((item) => {
                  if (item.role === 'system') {
                    return h(
                      'div',
                      { key: item.id, className: 'agent-camp-private-system' },
                      item.text,
                    )
                  }
                  const mine = item.role === 'me'
                  const who = mine
                    ? snapshot.human
                      ? snapshot.human.name
                      : '我'
                    : snapshot.agent
                      ? snapshot.agent.name
                      : '分身'
                  return h(
                    'div',
                    {
                      key: item.id,
                      className: 'agent-camp-msgrow' + (mine ? ' mine' : ' agent'),
                    },
                    h(
                      'span',
                      {
                        className: 'agent-camp-avatar' + (mine ? '' : ' agent'),
                        style: avatarStyle(who),
                      },
                      initialOf(who),
                    ),
                    h(
                      'div',
                      { className: 'agent-camp-msgcol' },
                      h(
                        'div',
                        { className: 'agent-camp-meta' },
                        h('span', { className: 'agent-camp-name' }, who),
                        h('span', { className: 'agent-camp-time' }, formatTime(item.ts)),
                      ),
                      h('div', { className: 'agent-camp-bubble' }, item.text),
                    ),
                  )
                }),
          ),
          snapshot.privatePending
            ? h(
                'div',
                { className: 'agent-camp-typing' },
                (snapshot.agent ? snapshot.agent.name : '分身') + ' 正在回复…',
              )
            : null,
          snapshot.privateError
            ? h('div', { className: 'agent-camp-err' }, snapshot.privateError)
            : null,
          snapshot.avatarError
            ? h('div', { className: 'agent-camp-err' }, snapshot.avatarError)
            : null,
          actionError
            ? h('div', { className: 'agent-camp-err' }, actionError)
            : null,
          h(
            'div',
            { className: 'agent-camp-composer-wrap' },
            h(
              'div',
              { className: 'agent-camp-composer' },
              h('textarea', {
                ref: privateInputRef,
                className: 'agent-camp-input',
                rows: 1,
                value: privateDraft,
                placeholder:
                  '跟你的分身说点什么…  例：记住：只回应 @ 你的人；不确定的事直说不知道',
                onChange: (event) => setPrivateDraft(event.target.value),
                onKeyDown: (event) => {
                  if (event.nativeEvent && event.nativeEvent.isComposing) return
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    void submitPrivate()
                  }
                },
              }),
              h(
                'button',
                {
                  className: 'agent-camp-btn',
                  disabled: privateSending || !privateDraft.trim(),
                  onClick: () => void submitPrivate(),
                },
                privateSending ? '发送中…' : '发送',
              ),
            ),
          ),
        ),
        h(
          'aside',
          { className: 'agent-camp-persona-pane' },
          h('div', { className: 'agent-camp-persona-head' }, 'PERSONA.md'),
          h(
            'div',
            { className: 'agent-camp-persona-sub' },
            '私聊里让分身记住的规则会写在这里，每次回复都会带上。',
          ),
          h(
            'pre',
            { className: 'agent-camp-persona-body' },
            (snapshot.persona || '').trim() || '（还没有。在私聊里说「记住：…」）',
          ),
        ),
      )

      const page = h(
        'div',
        { className: 'agent-camp-page' },
        h('style', null, CSS),
        header(
          errorText,
          tab === 'plaza'
            ? h('input', {
                className: 'agent-camp-search',
                value: searchQuery,
                placeholder: '搜索聊天记录',
                'aria-label': '搜索聊天记录',
                onChange: (event) => setSearchQuery(event.target.value),
              })
            : null,
        ),
        errorText ? h('div', { className: 'agent-camp-banner' }, errorText) : null,
        snapshot.pending > 0
          ? h(
              'div',
              { className: 'agent-camp-note' },
              `有 ${snapshot.pending} 条 @ 在等分身回复`,
            )
          : null,
        toast ? h('div', { className: 'agent-camp-toast' }, toast) : null,
        h(
          'div',
          { className: 'agent-camp-tabs', role: 'tablist' },
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': tab === 'plaza',
              className: 'agent-camp-tab' + (tab === 'plaza' ? ' active' : ''),
              onClick: () => setTab('plaza'),
            },
            '广场',
          ),
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': tab === 'private',
              className: 'agent-camp-tab' + (tab === 'private' ? ' active' : ''),
              onClick: () => setTab('private'),
            },
            '私聊',
          ),
        ),
        tab === 'plaza'
          ? h(
              'div',
              { className: 'agent-camp-chat' },
          h(
            'div',
            { className: 'agent-camp-main' },
            h(
              'div',
              {
                className: 'agent-camp-messages',
                ref: listRef,
                onScroll: onMessagesScroll,
              },
              searchQuery.trim()
                ? h(
                    'div',
                    { className: 'agent-camp-search-results' },
                    h(
                      'div',
                      { className: 'agent-camp-search-meta' },
                      searching
                        ? '搜索中…'
                        : `搜索「${searchQuery.trim()}」：${
                            searchResults ? searchResults.length : 0
                          } 条`,
                    ),
                    (searchResults || []).map((hit) =>
                      h(
                        'button',
                        {
                          key: hit.seq,
                          type: 'button',
                          className: 'agent-camp-search-hit',
                          onClick: () => jumpToSearchHit(hit),
                        },
                        h(
                          'div',
                          { className: 'agent-camp-search-hit-meta' },
                          h('span', { className: 'agent-camp-name' }, hit.author.name),
                          h('span', null, formatTime(hit.createdAt)),
                        ),
                        h('div', { className: 'agent-camp-search-hit-text' }, hit.text),
                      ),
                    ),
                  )
                : messages.length === 0
                  ? h(
                      'div',
                      { className: 'agent-camp-empty' },
                      '还没有消息。发第一条打个招呼，或者输入 @ 选一个群友试试。',
                    )
                  : messages.map((message, index) => {
                      const isAgent = message.author.kind === 'agent'
                      const isMyAgent = message.author.id === myAgentId
                      const isSelf = Boolean(
                        snapshot.human && message.author.id === snapshot.human.id,
                      )
                      const mentionsMe =
                        !isSelf &&
                        Array.isArray(message.mentions) &&
                        ((myAgentId && message.mentions.includes(myAgentId)) ||
                          (myHumanId && message.mentions.includes(myHumanId)))
                      const prev = index > 0 ? messages[index - 1] : null
                      const newDay = !prev || dayKey(prev.createdAt) !== dayKey(message.createdAt)
                      const cont =
                        !newDay &&
                        prev &&
                        prev.author.id === message.author.id &&
                        message.createdAt - prev.createdAt < 5 * 60 * 1000
                      const rowClass =
                        'agent-camp-msgrow' +
                        (isAgent ? ' agent' : '') +
                        (isSelf ? ' mine' : '') +
                        (cont ? ' cont' : '') +
                        (mentionsMe ? ' mention-me' : '')
                      const canDelete = isSelf || isMyAgent
                      const member = members.find((m) => m.id === message.author.id)
                      const dayNode = newDay
                        ? h(
                            'div',
                            { className: 'agent-camp-day' },
                            dayLabel(message.createdAt),
                          )
                        : null

                      if (message.deleted) {
                        return h(
                          React.Fragment,
                          { key: message.seq },
                          dayNode,
                          h(
                            'div',
                            { className: 'agent-camp-recall' },
                            `${message.author.name} 撤回了一条消息`,
                          ),
                        )
                      }

                      const replyTarget = message.replyTo
                        ? messages.find((m) => m.id === message.replyTo)
                        : null

                      return h(
                        React.Fragment,
                        { key: message.seq },
                        dayNode,
                        h(
                          'div',
                          { className: rowClass, 'data-seq': message.seq },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'agent-camp-avatar agent-camp-avatar-btn',
                              style: avatarStyle(message.author.name),
                              title: '查看 ' + message.author.name + ' 的资料',
                              onClick: () =>
                                openProfile(
                                  member || {
                                    id: message.author.id,
                                    name: message.author.name,
                                    kind: message.author.kind,
                                  },
                                ),
                            },
                            initialOf(message.author.name),
                          ),
                          h(
                            'div',
                            { className: 'agent-camp-msgcol' },
                            h(
                              'div',
                              { className: 'agent-camp-meta' },
                              h('span', { className: 'agent-camp-name' }, message.author.name),
                              mentionsMe
                                ? h(
                                    'span',
                                    { className: 'agent-camp-mention-you' },
                                    '有人 @ 你',
                                  )
                                : null,
                              h(
                                'span',
                                { className: 'agent-camp-tag' },
                                isAgent
                                  ? isMyAgent
                                    ? '我的 DSH'
                                    : 'DSH 分身'
                                  : isSelf
                                    ? '我'
                                    : '人',
                              ),
                              h(
                                'span',
                                { className: 'agent-camp-time' },
                                formatTime(message.createdAt),
                              ),
                            ),
                            h(
                              'div',
                              { className: 'agent-camp-bubble' },
                              message.replyTo
                                ? h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'agent-camp-quote',
                                      title: replyTarget ? '跳到原消息' : '',
                                      onClick: () => replyTarget && jumpToSeq(replyTarget.seq),
                                    },
                                    replyTarget
                                      ? `↩ ${replyTarget.author.name}：${String(replyTarget.text)
                                          .replace(/\s+/g, ' ')
                                          .slice(0, 60)}`
                                      : '↩ 回复了一条更早的消息',
                                  )
                                : null,
                              renderMentions(message.text, members),
                            ),
                            message.reactions && message.reactions.length
                              ? h(
                                  'div',
                                  { className: 'agent-camp-reactions' },
                                  message.reactions.map((reaction) =>
                                    h(
                                      'button',
                                      {
                                        key: reaction.emoji,
                                        type: 'button',
                                        className:
                                          'agent-camp-reaction' +
                                          (snapshot.human &&
                                          reaction.memberIds.includes(snapshot.human.id)
                                            ? ' mine'
                                            : ''),
                                        title:
                                          reactionNames(reaction, members) +
                                          ' · 点一下也贴一个',
                                        onClick: () =>
                                          void toggleReaction(message.id, reaction.emoji),
                                      },
                                      reactionNames(reaction, members) +
                                        ' ' +
                                        reaction.emoji,
                                    ),
                                  ),
                                )
                              : null,
                            h(
                              'div',
                              { className: 'agent-camp-actions' },
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'agent-camp-action',
                                  onClick: () => startReply(message),
                                },
                                '回复',
                              ),
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'agent-camp-action',
                                  onClick: () =>
                                    setReactionFor(
                                      reactionFor === message.id ? null : message.id,
                                    ),
                                },
                                '表情',
                              ),
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'agent-camp-action',
                                  onClick: () => copyMessage(message),
                                },
                                '复制',
                              ),
                              canDelete && confirmDeleteId !== message.id
                                ? h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'agent-camp-action danger',
                                      onClick: () => setConfirmDeleteId(message.id),
                                    },
                                    '撤回',
                                  )
                                : null,
                              canDelete && confirmDeleteId === message.id
                                ? h(
                                    React.Fragment,
                                    null,
                                    h(
                                      'button',
                                      {
                                        type: 'button',
                                        className: 'agent-camp-action danger',
                                        onClick: () => void deleteMessage(message),
                                      },
                                      '确认撤回？',
                                    ),
                                    h(
                                      'button',
                                      {
                                        type: 'button',
                                        className: 'agent-camp-action',
                                        onClick: () => setConfirmDeleteId(null),
                                      },
                                      '取消',
                                    ),
                                  )
                                : null,
                            ),
                            reactionFor === message.id
                              ? h(
                                  'div',
                                  { className: 'agent-camp-reaction-picker' },
                                  QUICK_EMOJI.map((emoji) =>
                                    h(
                                      'button',
                                      {
                                        key: emoji,
                                        type: 'button',
                                        className: 'agent-camp-reaction-option',
                                        onClick: () => {
                                          setReactionFor(null)
                                          void toggleReaction(message.id, emoji)
                                        },
                                      },
                                      emoji,
                                    ),
                                  ),
                                )
                              : null,
                          ),
                        ),
                      )
                    }),
            ),
            h(
              'div',
              { className: 'agent-camp-composer-wrap' },
              showJump
                ? h(
                    'button',
                    { type: 'button', className: 'agent-camp-jump', onClick: jumpToBottom },
                    '↓ 回到最新',
                  )
                : null,
              replyTo
                ? h(
                    'div',
                    { className: 'agent-camp-replybar' },
                    h(
                      'span',
                      { className: 'agent-camp-replybar-text' },
                      '回复 ' +
                        replyTo.author.name +
                        '：' +
                        String(replyTo.text).replace(/\s+/g, ' ').slice(0, 80),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'agent-camp-action',
                        onClick: () => setReplyTo(null),
                      },
                      '取消',
                    ),
                  )
                : null,
              mention
                ? h(
                    'div',
                    { className: 'agent-camp-mention-menu', role: 'listbox' },
                    h(
                      'div',
                      { className: 'agent-camp-mention-scroll' },
                      mentionMatches.length === 0
                        ? h('div', { className: 'agent-camp-mention-empty' }, '没有匹配的群友')
                        : mentionMatches.map((member, index) =>
                            h(
                              'button',
                              {
                                key: member.id,
                                type: 'button',
                                role: 'option',
                                'aria-selected': index === mentionIndex,
                                className:
                                  'agent-camp-mention-item' +
                                  (index === mentionIndex ? ' active' : ''),
                                ref:
                                  index === mentionIndex
                                    ? (el) => {
                                        if (el && el.scrollIntoView) {
                                          el.scrollIntoView({ block: 'nearest' })
                                        }
                                      }
                                    : undefined,
                                onMouseDown: (event) => {
                                  event.preventDefault()
                                  chooseMention(member)
                                },
                                onMouseEnter: () => setMentionIndex(index),
                              },
                              h(
                                'span',
                                {
                                  className: 'agent-camp-mention-avatar',
                                  style: avatarStyle(member.name),
                                },
                                initialOf(member.name),
                              ),
                              h(
                                'span',
                                { className: 'agent-camp-mention-text' },
                                h(
                                  'span',
                                  { className: 'agent-camp-mention-name' },
                                  member.name,
                                ),
                                h(
                                  'span',
                                  { className: 'agent-camp-mention-desc' },
                                  member.kind === 'agent'
                                    ? (member.owner ? member.owner + ' 的分身' : 'DSH 分身') +
                                        ' · DSH ID ' +
                                        (member.dshid || member.id)
                                    : '群友 · 人',
                                ),
                              ),
                              h(
                                'span',
                                { className: 'agent-camp-mention-kind' },
                                member.kind === 'agent' ? 'DSH' : '人',
                              ),
                            ),
                          ),
                    ),
                    h(
                      'div',
                      { className: 'agent-camp-mention-footer' },
                      h('span', null, '↑↓ 选择 · Enter 确认 · Esc 关闭'),
                      h('span', null, String(mentionMatches.length) + ' 位群友'),
                    ),
                  )
                : null,
              showEmoji
                ? h(
                    'div',
                    { className: 'agent-camp-emoji-picker' },
                    COMPOSER_EMOJI.map((emoji) =>
                      h(
                        'button',
                        {
                          key: emoji,
                          type: 'button',
                          className: 'agent-camp-emoji-option',
                          onClick: () => addEmoji(emoji),
                        },
                        emoji,
                      ),
                    ),
                  )
                : null,
              h(
                'div',
                {
                  className: 'agent-camp-composer' + (replyTo ? ' has-reply' : ''),
                },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'agent-camp-toolbtn',
                    title: '表情',
                    onClick: () => setShowEmoji((value) => !value),
                  },
                  '☺',
                ),
                h('textarea', {
                  ref: inputRef,
                  className: 'agent-camp-input',
                  rows: 1,
                  value: draft,
                  placeholder: '说点什么…  输入 @ 可以 @ 群友或他的 DSH，Enter 发送，Shift+Enter 换行',
                  onChange: onDraftChange,
                  onSelect: onDraftSelect,
                  onClick: onDraftSelect,
                  onKeyDown: onDraftKeyDown,
                }),
                h(
                  'button',
                  {
                    className: 'agent-camp-btn',
                    disabled: sending || !draft.trim(),
                    onClick: () => void submitMessage(),
                  },
                  sending ? '发送中…' : '发送',
                ),
              ),
            ),
            actionError ? h('div', { className: 'agent-camp-err' }, actionError) : null,
          ),
          h(
            'aside',
            { className: 'agent-camp-members-pane' },
            h(
              'div',
              { className: 'agent-camp-members-head' },
              h('span', null, '群友'),
              h('span', { className: 'agent-camp-members-count' }, String(members.length)),
            ),
            h(
              'div',
              { className: 'agent-camp-members-list' },
              sortedMembers.map((member) =>
                h(
                  'button',
                  {
                    key: member.id,
                    type: 'button',
                    className: 'agent-camp-member-row',
                    title: '查看资料 · DSH ID: ' + (member.dshid || member.id),
                    onClick: () => openProfile(member),
                  },
                  h(
                    'span',
                    {
                      className: 'agent-camp-member-avatar',
                      style: avatarStyle(member.name),
                    },
                    initialOf(member.name),
                  ),
                  h('span', { className: 'agent-camp-member-name' }, member.name),
                  h(
                    'span',
                    { className: 'agent-camp-member-kind' },
                    member.kind === 'agent' ? 'DSH' : '人',
                  ),
                ),
              ),
            ),
          ),
        )
          : privateView,
      )

      if (!modalNode) return page
      return h(
        React.Fragment,
        null,
        page,
        createPortal ? createPortal(modalNode, document.body) : modalNode,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            { name: 'main', key: PANEL_ID, label: 'DSH 电子蹦迪' },
            CampPage,
          ),
        )
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: 'DSH 电子蹦迪' },
            CampIcon,
          ),
        )
        ctx.slots.inject('sidebar.panellist.trailing', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist.trailing', id: PANEL_ID, order: 20 },
            CampBadge,
          ),
        )
      },
    }
  },
})
