// Shared panel primitives. The background VM has no DOM and initiates no data access.
;(() => {
  'use strict'
  if (typeof window === 'undefined') return
  const bridge = window.pluginBridge
  const root = document.getElementById('plugin-root')
  const rpc = (method, params = {}) => bridge.request(method, params)
  const shorten = (s, n = 64) => (!s ? '' : s.length > n ? s.slice(0, n - 1) + '…' : s)
  function h(tag, attrs, ...children) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue
      if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value)
      else if (key === 'value') node.value = value
      else node.setAttribute(key, value === true ? '' : String(value))
    }
    for (const child of children.flat(Infinity)) {
      if (child !== undefined && child !== null && child !== false) node.append(child)
    }
    return node
  }
  const block = (cls, ...kids) => h('div', { class: cls }, ...kids)
  const txt = (cls, s) => h('span', { class: cls }, s)
  const btn = (label, fn, attrs = {}) => h('button', { type: 'button', onclick: fn, ...attrs }, label)
  const select = (label, value, entries, action, attrs = {}) =>
    h(
      'select',
      { 'aria-label': label, onchange: (e) => action(e.target.value), ...attrs },
      entries.map(([id, name]) => h('option', { value: id, selected: value === id }, name))
    )
  function mount(...nodes) {
    const before = document.activeElement
    const id = before?.id
    const scroll = root.scrollTop
    root.replaceChildren(...nodes.filter(Boolean))
    const next = id && document.getElementById(id)
    if (next && !next.disabled) {
      next.focus({ preventScroll: true })
      if (before.selectionStart != null && next.setSelectionRange)
        next.setSelectionRange(before.selectionStart, before.selectionEnd)
    }
    root.scrollTop = scroll
    resize()
  }
  function resize() {
    requestAnimationFrame(() => {
      const height = Math.ceil(root.getBoundingClientRect().height) + 10
      bridge.resize(Math.min(4000, window.innerWidth || 480), Math.min(4800, Math.max(340, height)))
    })
  }
  if (window.ResizeObserver) new ResizeObserver(resize).observe(root)
  const style = h('link', { href: '/style.css', rel: 'stylesheet' })
  document.head.append(style)
  async function ready() {
    for (let n = 0; n < 24; n++) {
      try {
        return await rpc('host.getContext')
      } catch (e) {
        if (!/not connected/i.test(e.message)) throw e
        await new Promise((resolve) => setTimeout(resolve, 180))
      }
    }
    throw Error('应用连接超时，请重新打开插件。')
  }
  async function pages(method, projectId, check = () => {}, extra = {}) {
    const out = [],
      cursors = new Set()
    let cursor,
      offset = 0
    const byCursor = ['ideas.list', 'evidence.list'].includes(method)
    while (true) {
      check()
      const args = { projectId, ...extra }
      if (method !== 'experiments.list')
        Object.assign(args, { limit: 100 }, byCursor ? (cursor ? { cursor } : {}) : { offset })
      const page = await rpc(method, args)
      check()
      const items = Array.isArray(page) ? page : page?.items
      if (!Array.isArray(items)) throw Error('宿主返回的数据格式不正确')
      out.push(...items)
      if (!items.length || Array.isArray(page)) break
      if (byCursor) {
        if (!page.nextCursor) break
        if (cursors.has(page.nextCursor)) throw Error('重复的分页标记')
        cursors.add(page.nextCursor)
        cursor = page.nextCursor
      } else {
        offset += items.length
        if (!page.more && !(offset < page.total)) break
      }
    }
    return out
  }
  function describe(paper) {
    const m = paper.metadata || {}
    const creators = (Array.isArray(m.creators) ? m.creators : [])
      .filter(Boolean)
      .map((c) => c.name || [c.lastName, c.firstName].filter(Boolean).join(' '))
      .filter(Boolean)
    const authors = String(paper.authors || creators.join(', ') || m.authors || '')
    const year = String(paper.year || m.year || m.date || '').match(/\b(?:1[5-9]|20)\d{2}\b/)?.[0] || ''
    return {
      id: paper.id,
      title: String(paper.title || m.title || paper.id),
      authors,
      year,
      venue: String(m.publicationTitle || m.conferenceName || m.journal || ''),
      doi: paper.doi || m.DOI || m.doi || '',
      tags: (paper.tags || []).map((t) => (typeof t === 'string' ? t : t.name)).filter(Boolean),
      noteId: paper.noteId,
      available: !!paper.filePath && paper.fileState !== 'missing',
      status: paper.readingStatus || 'unread'
    }
  }
  const mark = (s) =>
    String(s ?? '')
      .replace(/\s+/g, ' ')
      .replace(/[\\`*_[\]<>|]/g, '\\$&')
  const copy = (text) => rpc('clipboard.write', { text })
  const navigate = (projectId, entityType, entityId) =>
    rpc('ui.navigate', { projectId, target: 'entity', entityType, entityId })
  const message = (e) =>
    /not available|unknown plugin|unknown method/i.test(e?.message)
      ? '当前版本缺少此插件所需的接口，请更新 ResearchOS 后重试。'
      : e.message || String(e)
  window.tools = {
    root,
    bridge,
    rpc,
    h,
    txt,
    btn,
    block,
    select,
    shorten,
    mount,
    ready,
    pages,
    describe,
    mark,
    copy,
    navigate,
    message
  }
})()
