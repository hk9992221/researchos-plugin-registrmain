import { doiOf, shift } from './openalex.mjs'

const limit = 12
const maxItems = 500
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const badFeed = '仅支持公开的 HTTPS 期刊订阅，请移除内网地址、登录信息或私人订阅参数。'
const invalidXml = '未收到有效的 RSS 或 Atom 订阅，请检查地址。'

// Feeds are stored with the topic. Allow public journal selectors, never personal feeds.
const selector = /^(?:journal|journalid|facet-journal-id|issn|pubnumber|punumber|id|type|jc|channel|category|format|feed|lang|rss|volume|issue|section|code|size|limit|page)$/i
function publicURL(raw, feed = false) {
  if (typeof raw !== 'string' || raw.length > 2048 || !/^https?:\/\//i.test(raw) ||
      /[\s\\@#]/.test(raw)) return null
  try {
    const url = new URL(raw)
    if (url.username || url.password || url.port || url.href.length > 2048 ||
        (feed && url.protocol !== 'https:')) return null
    const host = url.hostname
    if (!/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(host) ||
        /(?:^|\.)(?:localhost|local|internal|intranet|home|lan|corp|onion|arpa|test|invalid|localhost\.direct|nip\.io|sslip\.io|lvh\.me|localtest\.me)$/.test(host))
      return null
    const path = decodeURIComponent(url.pathname)
    if (/[\\@?#%\x00-\x1f]/.test(path) ||
        /(?:^|[./;=_-])(?:private|personal|secret|auth|token|session|apikey|api_key|password|signature|login|access_token)(?:[./;=_-]|$)/i.test(path) ||
        (feed && /(?:^|\/)(?:[a-z0-9_-]{32,}|[a-f0-9]{20,})(?:[./]|$)/i.test(path))) return null
    for (const [k, v] of url.searchParams) {
      if (feed && (!selector.test(k) || !/^[a-z\d_.-]{1,24}$/i.test(v))) return null
      if (/token|auth|pass|secret|key|sign|session|credential|email|cookie/i.test(k) || v.includes('@')) return null
    }
    return url
  } catch { return null }
}

export function validateFeeds(feeds = []) {
  if (!Array.isArray(feeds) || feeds.length > limit) return '最多填写 12 条公开订阅地址。'
  return feeds.every(value => publicURL(value, true)) ? '' : badFeed
}

// Only XML is parsed. Feed nodes, attachments and markup never enter the panel DOM.
const name = node => node.localName.toLowerCase()
const children = (node, key) => Array.from(node.children).filter(child => name(child) === key)
const raw = node => node?.textContent?.trim() || ''
const field = (node, ...keys) => keys.map(k => raw(children(node, k)[0])).find(Boolean) || ''
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—' }
function plain(value) {
  return value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?[a-z][^<>]*>/gi, ' ')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|ndash|mdash|#\d{1,7}|#x[0-9a-f]{1,6});/gi, (s, code) => {
      if (!code.startsWith('#')) return entities[code.toLowerCase()]
      const cp = Number(code.slice(1).replace(/^x/i, '0x'))
      return cp > 31 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' '
    }).replace(/\s+/g, ' ').trim()
}

function dateOf(value) {
  if (!value) return ''
  const iso = value.match(/^(\d{4}-\d\d-\d\d)(?:$|[T ])/)
  if (iso) return Number.isFinite(Date.parse(iso[1])) && shift(iso[1], 0) === iso[1] ? iso[1] : ''
  // RSS pubDate (RFC 822). Avoid inventing a day for a partial date.
  if (!/\d{1,2}\s+[a-z]{3}\s+\d{2,4}\b/i.test(value)) return ''
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : ''
}

function articleLink(node, feed) {
  const links = children(node, 'link')
    .filter(el => !el.hasAttribute('rel') || el.getAttribute('rel') === 'alternate')
    .map(el => el.getAttribute('href') || raw(el))
  links.push(node.getAttributeNS('http://www.w3.org/1999/02/22-rdf-syntax-ns#', 'about'), field(node, 'guid', 'id'))
  for (let text of links) {
    if (!text) continue
    if (/^\/[^/]/.test(text)) text = feed.origin + text
    const url = publicURL(text)
    if (url) return url
  }
  return null
}

// The entry identifier remains stable if a DOI is added later.
function identity(key) {
  let a = 2166136261, b = 5381
  for (let i = 0; i < key.length; i++) {
    a = Math.imul(a ^ key.charCodeAt(i), 16777619)
    b = Math.imul(b, 33) ^ key.charCodeAt(i)
  }
  return 'feed:' + (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36)
}

function article(node, feed, venue) {
  const title = plain(field(node, 'title')).slice(0, 1800)
  const link = articleLink(node, feed)
  const path = link?.pathname.match(/\/(10\.\d{4,9}\/.+)$/i)?.[1]
  const doi = ['doi', 'identifier', 'guid', 'id'].flatMap(key => children(node, key))
    .map(el => doiOf(raw(el).replace(/^urn:doi:/i, ''))).find(Boolean) || doiOf(path)
  if (!title || (!link && !doi)) return null
  const url = doi ? 'https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/') : link.href
  const authorNodes = [...children(node, 'author'), ...children(node, 'creator')]
  const authors = authorNodes.map(el => plain(field(el, 'name') || raw(el))
    .replace(/\S+@\S+/g, '').trim().slice(0, 240)).filter(Boolean)
  // Feed descriptions may be announcements or snippets, even for journal entries.
  const abstract = plain(field(node, 'abstract'))
  const summary = plain(field(node, 'summary', 'description'))
  const published = dateOf(field(node, 'published', 'pubdate', 'publicationdate', 'date', 'issued', 'coverdate'))
  const key = field(node, 'guid', 'id')
  const sourceId = identity(key ? feed.href + '\n' + key : link?.href || url)
  return {
    source: 'RSS', sourceId, doi, url, title, published, venue,
    authors: [...new Set(authors)].slice(0, 100),
    abstract: abstract === title ? '' : abstract.slice(0, 24000),
    feedSummary: summary === title || summary === abstract ? '' : summary.slice(0, 24000)
  }
}

function parse(body, url, from, day) {
  if (typeof body !== 'string' || !body || /<!\s*(?:DOCTYPE|ENTITY)\b|<\?xml-stylesheet/i.test(body))
    throw Error(invalidXml)
  const doc = new DOMParser().parseFromString(body, 'application/xml')
  const root = doc.documentElement
  if (!root || doc.getElementsByTagNameNS('*', 'parsererror').length) throw Error(invalidXml)
  const type = name(root)
  const channel = type === 'feed' ? root : children(root, 'channel')[0]
  if (!channel || !['feed', 'rss', 'rdf'].includes(type)) throw Error(invalidXml)
  const entries = children(type === 'rss' ? channel : root, type === 'feed' ? 'entry' : 'item')
  const venue = plain(field(channel, 'title')).slice(0, 240)
  const papers = []
  let skipped = 0
  for (const node of entries.slice(0, maxItems)) {
    const item = article(node, url, venue)
    if (!item) { skipped++; continue }
    if (!item.published || (item.published >= from && item.published <= day)) papers.push(item)
  }
  const more = children(channel, 'link').some(el => el.getAttribute('rel') === 'next')
  return { papers, skipped, truncated: more || entries.length > maxItems }
}

async function readFeed(url, request, stats, wait) {
  for (let i = 0; i < 2; i++) {
    let res, timer
    stats.requests++
    try {
      res = await Promise.race([
        request('network.fetch', { url: url.href }),
        new Promise((_, reject) => { timer = setTimeout(reject, 14500) })
      ])
    } catch (e) {
      if (/redirect/i.test(e?.message)) throw Error('订阅发生跳转，请填写最终的 HTTPS 地址。')
      if (/permission|forbidden|denied|grant|allow.list|not allowed|disabled|lacks network|权限/i.test(e?.message))
        throw Error('请在网络权限中授权 ' + url.hostname)
      if (/too large|limit exceeded/i.test(e?.message)) throw Error('订阅超出宿主大小限制。')
    } finally { clearTimeout(timer) }
    if (res?.status === 200) return res.body
    const status = res?.status
    const retry = Number(res?.headers?.['retry-after'] ?? res?.headers?.['Retry-After'] ?? 1)
    if (i === 0 && (!status || status === 429 || status >= 500) && retry <= 8) {
      await wait(Math.max(1, retry) * 1000)
      continue
    }
    if (status === 429) throw Error('订阅源限流，请稍后补扫。')
    if (status >= 300 && status < 400) throw Error('订阅发生跳转，请填写最终的 HTTPS 地址。')
    throw Error(Number.isInteger(status) ? '订阅请求失败（HTTP ' + status + '）' : '订阅暂不可用，请稍后补扫。')
  }
}

export async function scanFeeds({ request, topic, day, days, queries = topic.feeds || [],
  onPage, progress = () => {}, wait = sleep }) {
  const started = Date.now()
  const from = shift(day, 1 - days)
  const result = { day, days, requests: 0, pages: 0, count: 0, failures: [], truncated: [] }
  for (const [n, query] of queries.entries()) {
    progress(n + 1, queries.length, 1)
    const url = publicURL(query, true)
    if (!url || n >= limit || !topic.feeds?.includes(query)) {
      result.failures.push({ query: '订阅 ' + (n + 1), page: 1, message: badFeed })
      continue
    }
    let data
    try {
      const body = await readFeed(url, request, result, wait)
      try { data = parse(body, url, from, day) }
      catch { throw Error(invalidXml) }
    } catch (e) {
      result.failures.push({ query, page: 1, message: e.message })
      continue
    }
    result.pages++
    result.count += data.papers.length
    if (data.papers.length) await onPage(query, data.papers)
    if (data.truncated) result.truncated.push(query)
    if (data.skipped) result.failures.push({ query, page: 1, message: data.skipped + ' 条缺少有效题名或链接。' })
  }
  result.elapsed = Date.now() - started
  return result
}
