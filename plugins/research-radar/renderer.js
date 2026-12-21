import { emptyTopic, validate, localDay, backtest, shift } from './openalex.mjs'
import { suggest } from './guide.mjs'
import { repository, newPool, runScan, needsScan, partial, refillEmpty } from './pool.mjs'
import { parseSeeds } from './citations.mjs'
import { validateFeeds } from './feeds.mjs'
import { activeHit, channelNames, moreJobs } from './channels.mjs'
import { secureSettings } from './profile.mjs'

const root = document.getElementById('plugin-root')
const bridge = window.pluginBridge
const request = (method, params = {}) => bridge.request(method, params)
const store = repository(request)
const $ = id => document.getElementById(id)
const today = () => localDay(Date.now(), pool.topic.timezone)
let pool, editing, busy = false, token = '', report, notice = '', error = '', progress = ''
let started = false, checkingDay = ''
let tab = 'reading'
const filters = { search: '', channel: '', availability: '', state: '', sort: 'published', page: 1, matched: false }
const channelName = key => key === 'seeds' ? '代表作追踪' : channelNames[key || 'title']

function el(tag, attrs, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs || {})) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (key === 'value') node.value = value
    else if (value !== null && value !== false) node.setAttribute(key, value === true ? '' : value)
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined && child !== false) node.append(child)
  }
  return node
}
const box = (cls, ...content) => el('div', { class: cls }, ...content)
const span = (cls, text) => el('span', { class: cls }, text)
const button = (label, action, cls = '', attrs = {}) =>
  el('button', { type: 'button', class: cls, disabled: busy, onclick: action, ...attrs }, label)
const detail = (label, ...content) => el('details', {}, el('summary', {}, label), ...content)
const lines = value => [...new Set(value.split(/\r?\n/).map(s => s.trim()).filter(Boolean))]

function resize() {
  bridge.resize(Math.min(4000, window.innerWidth), Math.min(1200, Math.max(340, root.scrollHeight + 6)))
}
root.addEventListener('toggle', resize, true)
if (!document.querySelector('link[href$="style.css"]'))
  document.head.append(el('link', { rel: 'stylesheet', href: '/style.css' }))
if (window.ResizeObserver) new ResizeObserver(resize).observe(root)
const time = stamp => new Intl.DateTimeFormat('zh-CN', {
  timeZone: pool.topic.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}).format(new Date(stamp))

function seedCount() {
  const { refs, skipped } = parseSeeds($('refs').value)
  $('seedCount').textContent = '识别 ' + refs.length + ' 条 DOI' + (skipped ? ' · 跳过 ' + skipped + ' 条无效或缺失 DOI 的记录' : '')
  return { refs, skipped }
}

async function importRefs(event) {
  const file = event.target.files?.[0]
  if (!file) return
  const target = $('refs')
  const message = $('validation')
  event.target.value = ''
  if (file.size > 4 * 1024 * 1024) { message.textContent = '文件超过 4 MB，请分批导入。'; return }
  try {
    const { refs, skipped } = parseSeeds(await file.text())
    if (target !== $('refs')) return
    const merged = [...new Set([...parseSeeds(target.value).refs, ...refs])]
    if (merged.length > 50) { message.textContent = '合计超过 50 条，请精简后再导入。'; return }
    if (refs.length) target.value = merged.join('\n')
    seedCount()
    $('seedCount').textContent += ' · 文件中识别 ' + refs.length + ' 条，跳过 ' + skipped + ' 条'
    message.textContent = refs.length ? '' : '未在文件中找到 DOI。'
  } catch { message.textContent = '无法读取文件，请粘贴 DOI。' }
}

// Only the description is sent to the configured model. Keep the draft in the
// form until the user saves or scans, independently of the AI ranking setting.
async function draftQueries() {
  const description = $('question').value.trim()
  const guide = $('guide')
  const generate = $('generate')
  const queries = $('queries')
  const name = $('name')
  const setMessage = (text, kind = 'note') => guide.replaceChildren(span(kind, text))
  if (generate.disabled) return
  $('validation').textContent = ''
  if (!description) {
    setMessage('先用一两句话描述你想研究的问题。', 'error')
    $('question').focus()
    return
  }
  const buttons = [...root.querySelectorAll('button:not(:disabled)')]
  for (const b of buttons) b.disabled = true
  generate.textContent = '正在生成…'
  guide.replaceChildren()
  try {
    const result = await suggest(request, description)
    if (!guide.isConnected) return
    if (description !== $('question').value.trim()) {
      setMessage('研究描述已修改，请重新生成。')
      return
    }
    const use = append => {
      const next = lines((append ? queries.value + '\n' : '') + result.queries.join('\n'))
      if (next.length > 16) {
        $('validation').textContent = '合并后超过 16 条，请先精简原检索式。'
        return
      }
      $('validation').textContent = ''
      if (!name.value.trim()) name.value = result.name
      queries.value = next.join('\n')
      queries.rows = Math.min(10, Math.max(4, next.length + 1))
      setMessage('已填入 ' + next.length + ' 条检索式。可直接修改，确认后再扫描。')
      generate.textContent = '重新生成'
      resize()
    }
    if (!queries.value.trim()) use(false)
    else guide.replaceChildren(box('suggestions',
      el('strong', {}, '建议的检索式'),
      result.queries.map(q => el('p', { class: 'mono' }, q)),
      box('actions', button('追加到原检索式', () => use(true), '', { id: 'append' }),
        button('替换原检索式', () => use(false), '', { id: 'replace' }),
        button('保留原内容', () => guide.replaceChildren(), 'plain'))))
  } catch (e) {
    setMessage(e.message || '无法生成，请检查模型配置或手动填写检索式。', 'error')
  } finally {
    for (const b of buttons) b.disabled = false
    if (generate.textContent === '正在生成…') generate.textContent = 'AI 生成检索式'
    resize()
  }
}

function readForm() {
  const { refs, skipped } = seedCount()
  if (skipped && !refs.length) { $('validation').textContent = '未找到有效 DOI，请检查代表作或清空输入。'; return false }
  const topic = {
    id: pool.topic.id,
    name: $('name').value.trim() || Array.from($('question').value.trim()).slice(0, 32).join(''),
    question: $('question').value.trim(),
    queries: lines($('queries').value),
    optionalSeedRefs: refs,
    semantic: $('semantic').value.trim(),
    feeds: lines($('feeds').value),
    broad: $('broad').checked, crossref: $('crossref').checked,
    cites: $('cites').checked, related: $('related').checked,
    timezone: $('timezone').value.trim(),
    pageLimit: Number($('limit').value), ai: $('ai').checked, auto: $('auto').checked
  }
  const message = validate(topic) || validateFeeds(topic.feeds)
  if (message) { $('validation').textContent = message; return false }
  if (!secureSettings) {
    token = $('token').value.trim()
    if (token && !/^[!-~]{1,512}$/.test(token)) {
      $('validation').textContent = '请检查密钥，粘贴时无需 Bearer 前缀。'
      return false
    }
  }
  const previous = pool.topic
  const defaults = emptyTopic()
  const keys = ['timezone', 'queries', 'feeds', 'broad', 'crossref', 'semantic', 'cites', 'related']
  if (previous.cites || previous.related || topic.cites || topic.related) keys.push('optionalSeedRefs')
  if (keys.some(k => JSON.stringify(previous[k] ?? defaults[k]) !== JSON.stringify(topic[k]))) {
    pool.lastWide = ''
    pool.last = null
    if (pool.digest) pool.digest.settingsChanged = true
  }
  pool.topic = topic
  return true
}

async function credentials() {
  if (secureSettings) {
    const settings = await request('settings.get')
    return settings.boundSecrets.includes('openalex') ? { bearerTokenKey: 'openalex' } : {}
  }
  return token ? { headers: { Authorization: 'Bearer ' + token } } : {}
}

async function perform(task) {
  if (busy) return
  busy = true
  error = notice = ''
  try {
    await task()
  } catch {
    error = '操作未完成，请检查插件授权与存储空间。已保留上次保存的数据。'
    try {
      const saved = await store.load()
      if (saved) pool = saved
      else editing = true
    } catch {}
  } finally {
    busy = false
    progress = ''
    draw()
  }
}

function updateProgress(n, total, page, label) {
  progress = n ? label + ' · ' + n + ' / ' + total + ' · 第 ' + page + ' 页'
    : '正在用宿主模型选读…'
  if ($('progress')) $('progress').textContent = progress
}

function start(mode = 'scan') {
  if (busy || (editing && !readForm())) return
  editing = false
  report = null
  return perform(async () => {
    if (mode === 'save') {
      await store.save(pool)
      notice = '已保存。' + (pool.digest ? '选读设置将在下一份清单生效。' : '点「立即扫描」开始检索。')
      return
    }
    progress = mode === 'test' ? '正在核对代表作…' : '正在连接 OpenAlex…'
    draw()
    const auth = await credentials()
    if (mode === 'test') {
      await store.save(pool)
      report = await backtest({ request, auth, topic: pool.topic })
      return
    }
    await runScan(pool, { request, auth, retry: mode === 'retry' || mode === 'auto',
      onlyErrors: mode === 'retry' || mode === 'auto', more: mode === 'more',
      save: store.save, progress: updateProgress })
  })
}

function form() {
  const t = pool.topic
  const input = (id, value, attrs = {}) => el('input', { id, value, ...attrs })
  const area = (id, value, rows, attrs = {}) => el('textarea', { id, value, rows, ...attrs })
  const field = (title, node) => el('label', { class: 'field' }, title, node)
  const check = (id, title) => el('label', { class: 'check' }, input(id, '', {
    type: 'checkbox', checked: t[id]
  }), title)
  const first = !pool.lastWide && !pool.rows.length
  const tracking = detail('语义检索、代表作与期刊订阅',
    field('语义描述 · 可选，发送给 OpenAlex', area('semantic', t.semantic || '', 2, {
      maxlength: 1000, placeholder: '用一句话描述研究对象和方法，留空关闭'
    })),
    field('代表作 · 最多 50 个 DOI', area('refs', t.optionalSeedRefs.join('\n'), 3, {
      spellcheck: 'false', oninput: seedCount, placeholder: '每行一个 DOI，或粘贴 RIS 文本'
    })),
    box('choices', el('label', { class: 'file' }, '导入 RIS / TXT', input('file', '', {
      type: 'file', accept: '.ris,.txt', onchange: importRefs
    })), el('span', { id: 'seedCount' }, '识别 ' + t.optionalSeedRefs.length + ' 条 DOI')),
    box('choices', check('cites', '追踪引用代表作的论文'), check('related', '追踪相似论文')),
    el('p', {}, '本地只提取 DOI。启用追踪或回测时将 DOI 发给 OpenAlex。'),
    button('保存并回测标题与摘要', () => {
      if (!seedCount().refs.length) { $('validation').textContent = '请先填写代表作 DOI。'; return }
      start('test')
    }),
    field('公开 RSS / Atom · 每行一个 HTTPS 地址', area('feeds', (t.feeds || []).join('\n'), 2, {
      spellcheck: 'false', placeholder: '需单独授权订阅域名，请勿粘贴私人订阅链接'
    })))
  tracking.id = 'tracking'
  tracking.open = !!(t.cites || t.related || t.semantic || t.feeds?.length)
  return box('editor',
    box('intro',
      field('你正在研究什么？', area('question', t.question, 3, {
        maxlength: 600, placeholder: '用自己的话描述研究对象、想解决的问题，或希望找到的方法。',
        oninput: () => $('guide').replaceChildren()
      })),
      box('actions', button('AI 生成检索式', draftQueries, 'primary', { id: 'generate' }),
        span('note', '点击后只将上方描述发送给 ResearchOS 配置的模型。')),
      el('div', { id: 'guide', role: 'status', 'aria-live': 'polite' })),
    field('主题名称', input('name', t.name, { maxlength: 90, placeholder: '可由 AI 起名，留空时使用描述开头' })),
    field('检索式 · 每行一条', area('queries', t.queries.join('\n'), 4, {
      spellcheck: 'false', maxlength: 5000, placeholder: '在这里检查 AI 生成的检索式，或手动填写关键词。'
    })),
    el('p', { class: 'privacy' }, 'AND 要求同时出现，OR 连接同义词，双引号用于固定短语。'),
    box('choices', check('broad', '扩展到全文索引'), check('crossref', '同时检索 Crossref')),
    el('p', { class: 'privacy' }, '请授权 api.openalex.org。勾选 Crossref 会将检索词发给 api.crossref.org，需另行授权。'),
    tracking,
    box('choices', check('auto', '打开时自动补扫'), check('ai', 'AI 辅助选读')),
    el('p', { class: 'privacy' }, '启用 AI 后，研究问题、候选编号、题名与公开摘要将发送给 ResearchOS 配置的模型服务。'),
    detail('时区、页数与密钥',
      box('pair', field('时区', input('timezone', t.timezone, { maxlength: 70 })),
        field('每条最多页数', input('limit', t.pageLimit, { type: 'number', min: 1, max: 10 }))),
      secureSettings ? el('p', {}, '可在插件设置中绑定 OpenAlex 密钥，留空使用匿名额度。')
        : field('OpenAlex 密钥 · 可选，仅当前面板有效', input('token', token, {
          type: 'password', autocomplete: 'off', maxlength: 512, placeholder: '留空使用匿名额度'
        }))
    ),
    el('div', { id: 'validation', class: 'error', role: 'alert' }),
    box('actions', button(first ? '扫描近 90 天' : '保存并扫描', () => start(), 'primary', { id: 'scan' }),
      button('仅保存', () => start('save')),
      !first && button('取消', () => { editing = false; draw() }, 'plain'))
  )
}

function review() {
  const matches = report.rows.filter(r => r.queries.length).length
  return box('review', el('h2', {}, '代表作回测 · 命中 ' + matches + ' / ' + report.rows.length),
    report.failures.map(f => box('error', f.query + ' · ' + f.message)),
    report.rows.map(row => box('result',
      span('tag', row.queries.length ? '命中' : report.failures.length ? '未确定' : row.title ? '未命中' : '未查到 DOI'),
      row.queries.length ? detail(row.title || row.doi, ...row.queries.map(q => el('p', {}, q))) : row.title || row.doi)))
}

function status() {
  const s = pool.last
  if (!s) return null
  const prefix = s.day === today() ? '今天' : s.day
  const period = s.more ? '续查第 ' + s.depth + ' 页' : s.days + ' 天'
  const text = [prefix + ' ' + time(s.time), period, s.requests + ' 次请求',
    '新增 ' + s.added + ' 篇', '累计候选 ' + pool.rows.length + ' 篇'].join(' · ')
  const label = f => channelName(f.channel) + ' · ' + (f.channel === 'seeds' ? channelName(f.query) : f.query)
  const problems = [...s.failures.map(f => label(f) + ' · 第 ' + f.page + ' 页 · ' + f.message),
    ...(s.capped || s.truncated.map(query => ({ query }))).map(f => label(f) +
      (f.channel === 'feeds' ? ' · 仅处理当前订阅页，最多 500 条' : s.depth ? ' · 已查至第 ' + s.depth + ' 页，仍有后续结果' : ' · 仍有后续结果'))]
  const missing = s.missingSeeds || []
  const summary = []
  if (s.failures.length) summary.push(s.failures.length + ' 项请求失败')
  if (s.truncated.length) summary.push(s.truncated.length + ' 项还有后续结果')
  return box('status' + (s.failures.length ? ' warning' : ''),
    span('', text),
    s.reports?.length > 0 && detail('本次来源 · ' + s.count + ' 条命中（含重复）',
      s.reports.map(r => el('p', {}, channelName(r.channel) + ' · ' + r.requests + ' 次请求' +
        (r.received != null ? ' · 返回 ' + r.received + ' 条 · 有效记录中 ' + r.noAbstract + ' 条缺摘要' : '') +
        ' · ' + (r.approximate ? '本地核对后' : '') + '命中 ' + r.count + ' 条' +
        (r.failures ? ' · ' + r.failures + ' 项失败' : '')))),
    missing.length > 0 && detail(missing.length + ' 篇代表作未在 OpenAlex 查到', missing.map(d => el('p', {}, d))),
    s.day === today() && moreJobs(pool.topic, s).length > 0 &&
      button('续查第 ' + (s.depth + 1) + ' 页', () => start('more'), '', { id: 'more' }),
    partial(s) && detail(summary.join(' · '),
      s.truncated.length > 0 && el('p', {}, '题名、全文索引和 Crossref 当天可续查至第 10 页。订阅仅检查当前页。'),
      problems.map(p => el('p', {}, p))),
    !partial(s) && s.added === 0 && span('', '本次未发现新论文'))
}

function mark(row, key, value) {
  return perform(async () => {
    row.hit[key] = value
    await store.save(pool)
  })
}
function vote(row, value, label) {
  const active = row.hit.feedback === value
  return button(label, () => mark(row, 'feedback', active ? '' : value), 'vote', { 'aria-pressed': String(active) })
}

function linkRow(url, title) {
  const link = el('input', { readonly: true, value: url, 'aria-label': title,
    onfocus: e => e.target.select() })
  const copy = button((secureSettings ? '复制' : '选中') + title, async e => {
    const target = e.currentTarget
    if (secureSettings) {
      try {
        if (await request('clipboard.write', { text: url }) !== false) {
          target.textContent = '已复制'
          setTimeout(() => { target.textContent = '复制' + title }, 1800)
          return
        }
      } catch {}
    }
    link.focus()
    link.select()
    target.textContent = '请按 Ctrl+C'
  }, 'copy')
  return box('source', link, copy)
}

const channelsOf = hit => [...new Set(hit.channels || ['title'])]
const isIEEE = paper => paper.doi?.startsWith('10.1109/')
function metadata(row) {
  const { paper, hit } = row
  const links = new Set([paper.url])
  const extra = (url, title) => {
    if (!url || links.has(url)) return null
    links.add(url)
    return linkRow(url, title)
  }
  return [
    detail('摘要与命中记录',
      el('p', {}, paper.authors.join('、') || '作者未提供'),
      paper.doi && el('p', {}, 'DOI · ' + paper.doi),
      paper.registered && el('p', {}, 'Crossref 首次登记 · ' + paper.registered),
      el('p', {}, paper.abstract || '来源未提供摘要'),
      paper.feedSummary && el('p', {}, '订阅简介 · ' + paper.feedSummary),
      hit.queries.map((q, i) => {
        const key = hit.channels?.[i] || 'title'
        const terms = ['related', 'cites'].includes(key) ? hit[key]?.join('、') : q
        return el('p', { class: 'mono' },
          localDay(hit.matchedAt[i], pool.topic.timezone) + ' · ' + channelName(key) + ' · ' + terms)
      })),
    linkRow(paper.url, '原文链接'),
    extra(paper.pdfUrl, 'PDF 链接'), extra(paper.oaUrl, '开放版链接'),
    box('feedback',
      vote(row, 'yes', '值得读'), vote(row, 'no', '不相关'),
      button(hit.read ? '已读' : '标为已读', () => mark(row, 'read', !hit.read), 'plain',
        { 'aria-pressed': String(hit.read) }))]
}

function venue(paper) {
  return box('meta', paper.venue && span('', paper.venue),
    isIEEE(paper) && span('kind', 'IEEE DOI'),
    paper.pdfUrl ? span('kind', 'PDF') : paper.oaUrl && span('kind', '开放版'))
}

function article(item, n) {
  const row = pool.rows.find(r => r.paper.id === item.id)
  if (!row) return null
  const { paper, hit } = row
  return el('article', { class: hit.read ? 'read' : '' },
    box('meta', span('order', '0' + (n + 1)), span('kind', item.kind),
      item.related && span('kind', '相关补选'),
      span('', '发表 ' + (paper.published || '未知')),
      span('', '发现 ' + localDay(hit.firstHit, pool.topic.timezone))),
    el('h3', {}, paper.title),
    venue(paper),
    box('use', item.use),
    box('reason', item.reason),
    item.evidence ? el('blockquote', {}, item.evidence) : box('missing', '摘要依据未核实'),
    metadata(row))
}

function candidate(row) {
  const { paper, hit } = row
  const entry = el('details', { class: 'candidate' + (hit.read ? ' read' : '') },
    el('summary', {},
      box('meta', span('', paper.published || '发表日期未知'),
        span('', channelsOf(hit).map(channelName).join(' · ')),
        hit.read && span('kind', '已读'),
        hit.feedback && span('kind', hit.feedback === 'yes' ? '值得读' : '不相关')),
      el('h3', {}, paper.title), venue(paper)))
  entry.addEventListener('toggle', () => {
    if (entry.open && entry.children.length === 1) {
      entry.append(box('meta', '首次发现 ' + localDay(hit.firstHit, pool.topic.timezone) +
        ' · 最近发现 ' + localDay(paper.lastSeen, pool.topic.timezone)))
      const [info, ...actions] = metadata(row)
      info.open = true
      entry.append(info, ...actions.filter(Boolean))
    }
  })
  return entry
}

function library() {
  const list = box('catalog')
  const amount = span('count', '')
  const pager = box('actions')
  let matched
  function render() {
    const { channel, availability, state, sort } = filters
    const words = filters.search.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (filters.matched && !matched) {
      const papers = pool.rows.filter(row => activeHit(row, pool.topic)).map(row => row.paper)
      matched = new Set(globalThis.RadarRank.rank(pool.topic, papers).map(item => item.paper.id))
    }
    const rows = pool.rows.filter(({ paper: p, hit: h }) => {
      if (filters.matched && !matched.has(p.id)) return false
      if (channel === 'ieee' ? !isIEEE(p) : channel && !channelsOf(h).includes(channel)) return false
      if (availability === 'open' && !(p.pdfUrl || p.oaUrl)) return false
      if (availability === 'pdf' && !p.pdfUrl) return false
      if (state === 'read' && !h.read || state === 'unread' && h.read) return false
      if (['yes', 'no'].includes(state) && h.feedback !== state) return false
      if (!words.length) return true
      const text = [p.title, p.doi, p.venue, p.abstract, p.feedSummary, ...p.authors].join(' ').toLowerCase()
      return words.every(word => text.includes(word))
    })
    rows.sort((a, b) => (sort === 'first' ? b.hit.firstHit.localeCompare(a.hit.firstHit) : 0) ||
      (b.paper.published || '').localeCompare(a.paper.published || '') ||
      a.paper.title.localeCompare(b.paper.title))
    const size = 15
    const pages = Math.max(1, Math.ceil(rows.length / size))
    filters.page = Math.min(pages, Math.max(filters.page, 1))
    const offset = (filters.page - 1) * size
    amount.textContent = rows.length + ' 篇'
    list.replaceChildren(...(rows.length ? rows.slice(offset, offset + size).map(candidate)
      : [box('empty', '没有符合筛选条件的论文。')]))
    const turn = delta => { filters.page += delta; render() }
    pager.replaceChildren(...(pages > 1 ? [
      button('上一页', () => turn(-1), '', { disabled: busy || filters.page === 1 }),
      span('', filters.page + ' / ' + pages),
      button('下一页', () => turn(1), '', { disabled: busy || filters.page === pages })
    ] : []))
    if (list.isConnected) resize()
  }
  const change = key => event => { filters[key] = event.target.value; filters.page = 1; render() }
  function select(key, label, choices) {
    const node = el('select', { id: key, 'aria-label': label, onchange: change(key) },
      Object.entries(choices).map(([value, text]) => el('option', { value }, text)))
    node.value = filters[key]
    return node
  }
  const tools = box('filters',
    el('input', { id: 'search', value: filters.search, type: 'search', oninput: change('search'),
      'aria-label': '搜索候选', placeholder: '题名、摘要、作者、期刊或 DOI' }),
    select('channel', '来源', { '': '全部来源', ieee: 'IEEE · 10.1109', ...channelNames }),
    select('availability', '链接', { '': '全部链接', open: '有开放版', pdf: '有 PDF' }),
    select('state', '阅读状态', { '': '全部状态', unread: '未读', read: '已读', yes: '值得读', no: '不相关' }),
    select('sort', '排序', { published: '最新发表', first: '最新发现' }))
  render()
  const matchOnly = el('label', { class: 'check' }, el('input', {
    id: 'matched', type: 'checkbox', checked: filters.matched, disabled: busy,
    onchange: event => { filters.matched = event.target.checked; filters.page = 1; render() }
  }), '只看严格命中')
  return box('library', tools, box('section', box('choices', amount, matchOnly), pager), list)
}

function weekly() {
  const days = pool.history.filter(h => h.day >= shift(today(), -6) && h.day <= today())
  if (!days.length) return null
  const ids = days.flatMap(h => h.ids)
  const rows = pool.rows.filter(r => ids.includes(r.paper.id))
  const votes = value => rows.filter(r => r.hit.feedback === value).length
  const stats = ['近 7 天 · ' + days.length + ' 天有记录', '推荐 ' + ids.length,
    '值得读 ' + votes('yes'), '不相关 ' + votes('no'), '重复 ' + (ids.length - rows.length)].join(' · ')
  return detail(stats, ...days.slice().reverse().map(entry =>
    box('day', el('strong', {}, entry.day),
      entry.ruleIds && span('', 'AI 与规则共同选中 ' +
        entry.ids.filter(id => entry.ruleIds.includes(id)).length + ' / ' + entry.ids.length + ' 篇'),
      !entry.ids.length && '无推荐',
      entry.ids.map(id => {
        const row = rows.find(r => r.paper.id === id)
        const label = !entry.ruleIds ? '' : entry.ruleIds.includes(id)
          ? '规则第 ' + (entry.ruleIds.indexOf(id) + 1) + ' 名 · ' : 'AI 调入 · '
        return row && box('past', span('', label + row.paper.title), vote(row, 'yes', '值得读'), vote(row, 'no', '不相关'))
      }))))
}

function reading() {
  const { digest, last } = pool
  if (!digest) return last ? box('empty', '尚未生成清单，补扫后再试。') : null
  const day = digest.day === today() ? '今日' : digest.day
  const changed = digest.settingsChanged || pool.topic.name !== digest.name || pool.topic.question !== digest.question ||
    JSON.stringify(pool.topic.queries) !== JSON.stringify(digest.queries)
  const heading = day + (digest.items.length && digest.items[0].kind !== '近期首见' ? '补读' : '选读')
  return box('reading',
    changed && box('notice', '保留「' + digest.name + '」原清单。新设置将在下一份清单生效。'),
    box('section', el('h2', {}, heading), digest.items.length > 0 &&
      span('source-type', digest.ai ? 'AI 辅助选读' : digest.fallback ? 'AI 未返回可核实的结果，已用规则选读' : '规则选读')),
    digest.items.map(article),
    !digest.items.length && box('empty', pool.rows.length
      ? '本次没有足够相关的未读论文。可在「全部候选」查看，或减少检索式中必须同时出现的条件。'
      : '还没有候选论文，请检查来源或调整检索式。'),
    weekly())
}

function draw() {
  const { topic, last } = pool
  const retry = last?.day === today() && last.failures.length
  const view = (key, title) => button(title, () => { tab = key; draw() }, '',
    { id: 'view-' + key, 'aria-pressed': String(tab === key) })
  root.replaceChildren(el('main', {},
    el('header', {},
      box('heading', span('radar', ''), el('h1', {}, editing ? (last ? '编辑主题' : '论文雷达') : topic.name)),
      !editing && box('actions',
        button('编辑主题', () => { editing = true; report = null; error = notice = ''; draw() }),
        !!retry && button('补扫失败项', () => start('retry')),
        button('立即扫描', () => start(), 'primary', { id: 'scan' }))),
    !editing && el('p', { class: 'question' }, topic.question),
    error && el('p', { role: 'alert', class: 'error' }, error),
    notice && box('notice', notice),
    busy && el('p', { id: 'progress', role: 'status' }, progress),
    editing ? form() : [report && review(), !busy && status(),
      pool.rows.length > 0 && box('tabs', view('reading', '选读'), view('pool', '全部候选 ' + pool.rows.length)),
      tab === 'pool' ? library() : reading()]
  ))
  resize()
}

async function check() {
  if (!started || busy || editing || document.hidden) return
  const day = today()
  if (checkingDay === day) return
  checkingDay = day
  if (pool.topic.auto && needsScan(pool, day)) await start('auto')
  else draw()
}

async function init() {
  root.textContent = '正在载入论文雷达…'
  try {
    for (let i = 0; ; i++) {
      try { await request('host.getContext'); break }
      catch (e) {
        if (i >= 25 || !/not connected/i.test(e.message)) throw e
        await new Promise(resolve => setTimeout(resolve, 150))
      }
    }
    pool = await store.load()
    editing = !pool
    if (!pool) pool = newPool({ ...emptyTopic(), broad: true })
    else if (refillEmpty(pool, today())) {
      try { await store.save(pool) }
      catch { error = '已从本地候选生成选读，但保存失败。请检查存储空间。' }
    }
    started = true
    checkingDay = editing ? today() : ''
    draw()
    await check()
  } catch {
    root.replaceChildren(box('error', '无法读取本地清单，请重新打开插件。'))
  }
}
document.addEventListener('visibilitychange', check)
window.addEventListener('focus', check)
window.addEventListener('pageshow', check)
window.addEventListener('pagehide', () => { token = ''; if ($('token')) $('token').value = '' })
setInterval(check, 60_000)
init()
