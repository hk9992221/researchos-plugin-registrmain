import { doiOf, shift } from './openalex.mjs'
import './rank.js'

const rows = 25
const fields = 'DOI,title,author,abstract,published,published-online,created,container-title,type'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const types = new Set(['journal-article', 'proceedings-article', 'posted-content'])
const entities = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"', nbsp: ' ' }

// Crossref sometimes returns JATS in titles and abstracts. Keep only plain text.
function plain(value, max) {
  if (typeof value !== 'string') return ''
  return value.slice(0, max * 3)
    .replace(/<\/?[\w:-]+(?:\s[^<>]*)?\/?>/g, ' ')
    .replace(/&(amp|lt|gt|apos|quot|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, key) => {
      if (!key.startsWith('#')) return entities[key.toLowerCase()]
      const point = Number(key.slice(1).replace(/^x/i, '0x'))
      return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff)
        ? String.fromCodePoint(point) : ' '
    })
    .replace(/\s+/g, ' ').replace(/ ([.,!?。！？；，])/g, '$1').trim().slice(0, max)
}

function dateOf(value) {
  const parts = value?.['date-parts']?.[0]
  if (!Array.isArray(parts) || parts.length !== 3 || !parts.every(Number.isInteger)) return ''
  const [year, month, day] = parts
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return ''
  const date = parts.map(n => String(n).padStart(2, '0')).join('-')
  return shift(date, 0) === date ? date : ''
}

function normalize(item) {
  const doi = doiOf(item?.DOI)
  const title = Array.isArray(item?.title) ? plain(item.title[0], 1800) : ''
  if (!doi || !title || !doi.isWellFormed()) return null
  const names = Array.isArray(item.author) ? item.author : []
  const authors = names.slice(0, 100).map(a => plain(a?.name ||
    [a?.given, a?.family].filter(n => typeof n === 'string').join(' '), 240)).filter(Boolean)
  // A newly registered DOI can describe an older paper. A year/month alone is not a day.
  const dates = [dateOf(item['published-online']), dateOf(item.published)].filter(Boolean)
  const venues = item['container-title']
  return {
    source: 'Crossref', sourceId: 'cr:' + doi, doi, title, authors,
    abstract: plain(item.abstract, 24000), venue: Array.isArray(venues) ? plain(venues[0], 320) : '',
    registered: dateOf(item.created), published: dates.sort()[0] || '',
    url: 'https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/')
  }
}

function readPage(res) {
  let data
  try { data = JSON.parse(res.body)?.message } catch {}
  const total = data?.['total-results']
  if (!Number.isSafeInteger(total) || total < 0 || !Array.isArray(data.items) ||
      data.items.length > rows || total < data.items.length) throw Error('Crossref 返回的数据格式异常')
  return { total, items: data.items }
}

function client(request, result, wait) {
  let blocked = '', next = 0
  function stop(message) {
    blocked = message
    throw Error(message)
  }
  return async params => {
    if (blocked) throw Error(blocked)
    const url = 'https://api.crossref.org/works?' + new URLSearchParams(params)
    if (url.length > 2048) throw Error('Crossref 检索式过长')
    for (let attempt = 0; attempt < 3; attempt++) {
      // Anonymous lists share a one-request-per-second budget. No OpenAlex auth or mailto.
      const pause = next - Date.now()
      if (pause > 0) await wait(pause)
      next = Date.now() + 1100
      result.requests++
      let res, timer
      try {
        res = await Promise.race([
          request('network.fetch', { url }),
          new Promise((_, reject) => { timer = setTimeout(reject, 14500) })
        ])
      } catch (error) {
        if (/permission|forbidden|denied|not allowed|grant|allow.list|disabled|lacks network|权限/i.test(error?.message))
          stop('请授权 network，并填写域名 api.crossref.org')
        if (/too large|limit exceeded/i.test(error?.message)) throw Error('Crossref 响应超过宿主上限')
      } finally { clearTimeout(timer) }
      const status = res?.status
      if (status === 200) return readPage(res)
      if (status === 401 || status === 403) stop('Crossref 拒绝访问，请稍后重试')
      if (status && status !== 429 && status < 500) throw Error('Crossref 查询失败（HTTP ' + status + '）')
      const retry = res?.headers?.['retry-after'] ?? res?.headers?.['Retry-After']
      const delay = Number.isFinite(Number(retry)) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
      if (attempt === 2 || delay > 8000) {
        if (status === 429) stop('Crossref 限流，请稍后补扫')
        if (!res || delay > 8000) stop('Crossref 暂时无法连接，请稍后补扫')
        throw Error('Crossref 服务暂不可用')
      }
      next = Date.now() + Math.max(delay || 0, 1500 * 2 ** attempt)
    }
  }
}

// The API scores loose bibliographic matches. Only locally verified title/abstract
// hits enter the pool. A page cap still means that unchecked records remain.
export async function scanCrossref({ request, topic, day, days, queries = topic.queries, startPage = 1,
  onPage, progress = () => {}, wait = sleep }) {
  const start = Date.now()
  const result = { day, days, requests: 0, pages: 0, received: 0, noAbstract: 0, count: 0,
    failures: [], truncated: [], approximate: true }
  const fetchPage = client(request, result, wait)
  const filter = 'from-created-date:' + shift(day, 1 - days) + ',until-created-date:' + day
  const limit = Math.min(10, Math.max(1, Math.floor(topic.pageLimit) || 3))
  for (const [n, query] of queries.entries()) {
    const terms = new Set()
    const match = globalThis.RadarRank.compile(query, terms)
    if (!terms.size) {
      result.failures.push({ query, page: 1, message: 'Crossref 需要至少一个正向检索词' })
      continue
    }
    for (let page = startPage; page <= limit; page++) {
      progress(n + 1, queries.length, page)
      const offset = (page - 1) * rows
      let data
      try {
        data = await fetchPage({
          'query.bibliographic': [...terms].join(' '), filter, sort: 'score', order: 'desc',
          rows, offset, select: fields
        })
      } catch (e) {
        result.failures.push({ query, page, message: e.message })
        break
      }
      result.pages++
      result.received += data.items.length
      const list = []
      for (const item of data.items) {
        if (item?.type && !types.has(item.type)) continue
        const paper = normalize(item)
        if (!paper) continue
        if (!paper.abstract) result.noAbstract++
        if (match(globalThis.RadarRank.clean(paper.title) + '  ' +
          globalThis.RadarRank.clean(paper.abstract))?.length)
          list.push(paper)
      }
      result.count += list.length
      if (list.length) await onPage(query, list)
      if (offset + data.items.length >= data.total) break
      if (data.items.length < rows) {
        result.failures.push({ query, page, message: 'Crossref 分页数据缺失，请补扫' })
        break
      }
      if (page === limit) result.truncated.push(query)
    }
  }
  result.elapsed = Date.now() - start
  return result
}
