export const pageSize = 25
export const fields = 'id,doi,title,authorships,abstract_inverted_index,publication_date,primary_location,open_access,best_oa_location'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export function emptyTopic() {
  return {
    id: 'main', name: '', question: '', queries: [],
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
    optionalSeedRefs: [], feeds: [], crossref: false, broad: false, semantic: '',
    cites: false, related: false, pageLimit: 3, ai: false, auto: true
  }
}

export function localDay(time, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(time))
  return ['year', 'month', 'day'].map(k => parts.find(p => p.type === k).value).join('-')
}

export function shift(day, offset) {
  return new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10)
}

export function doiOf(value) {
  if (typeof value !== 'string') return ''
  let doi = value.trim().toLowerCase().replace(/^doi\s*:\s*/, '')
    .replace(/^(?:https?:\/\/)?(?:dx\.)?doi\.org\//, '')
  try { doi = decodeURIComponent(doi).toLowerCase() } catch {}
  return /^10\.\d{4,9}\/[^\s<>"\\|\u0000-\u001F\u007F\uD800-\uDFFF]+$/u.test(doi) && doi.length <= 300 ? doi : ''
}

function encodedLength(value) {
  try { return encodeURIComponent(value).length } catch { return Infinity }
}

export function validate(topic) {
  if (!topic.name.trim() || !topic.question.trim()) return '请填写主题和研究问题。'
  if (!topic.queries.length || topic.queries.length > 16) return '请填写 1 到 16 条检索式。'
  if (topic.queries.some(q => !q.trim() || q.length > 300 ||
    encodedLength(q) > 1100)) return '请缩短检索式，每行最多 300 个字符。'
  if (!Number.isInteger(topic.pageLimit) || topic.pageLimit < 1 || topic.pageLimit > 10)
    return '每条检索式的页数应在 1 到 10 之间。'
  if (topic.optionalSeedRefs.length > 50 || topic.optionalSeedRefs.some(d => !doiOf(d)))
    return '最多填写 50 条有效 DOI，每行一条。'
  if ((topic.cites || topic.related) && !topic.optionalSeedRefs.length) return '请填写需要追踪的代表作 DOI。'
  if (topic.semantic && encodedLength(topic.semantic) > 1400) return '请缩短语义检索描述。'
  try { localDay(Date.now(), topic.timezone) } catch { return '请填写有效时区，如 Asia/Shanghai。' }
  return ''
}

function unpack(index) {
  if (!index || typeof index !== 'object') return ''
  const words = []
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions)) continue
    for (const n of positions) {
      if (Number.isInteger(n) && n >= 0 && n < 8000) words[n] = word.slice(0, 500)
    }
  }
  return words.join(' ').replace(/\s+/g, ' ').trim().slice(0, 24000)
}

function httpsLink(value) {
  try {
    const u = new URL(value)
    if (u.protocol === 'https:' && !u.username && !u.password && u.href.length < 2048) return u.href
  } catch {}
  return ''
}

export function normalize(work) {
  const sourceId = String(work?.id || '').match(/^(?:https?:\/\/openalex\.org\/)?(W\d+)$/i)?.[1]?.toUpperCase()
  if (!sourceId || typeof work.title !== 'string' || !work.title.trim()) return null
  const doi = doiOf(work.doi)
  let url = httpsLink(work.primary_location?.landing_page_url) || 'https://openalex.org/' + sourceId
  const venue = work.primary_location?.source?.display_name
  const best = work.best_oa_location
  const pdfUrl = httpsLink(best?.pdf_url)
  const oaUrl = httpsLink(best?.landing_page_url) || httpsLink(work.open_access?.oa_url)
  if (doi) url = 'https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/')
  const authors = (Array.isArray(work.authorships) ? work.authorships : [])
    .map(row => row?.author?.display_name).filter(s => typeof s === 'string').slice(0, 100)
    .map(s => s.slice(0, 240))
  const date = work.publication_date
  return {
    source: 'OpenAlex', sourceId, doi, title: work.title.trim().slice(0, 1800), authors, url,
    venue: typeof venue === 'string' ? venue.slice(0, 320) : '',
    oaUrl, pdfUrl,
    abstract: unpack(work.abstract_inverted_index),
    published: /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
      shift(date, 0) === date ? date : ''
  }
}

// Page numbers also work with the anonymous API. The key never enters a URL.
function worksURL(query, page, from, to, refs, mode = 'title') {
  const params = new URLSearchParams({ select: fields, page, per_page: pageSize })
  if (mode === 'semantic') {
    const first = from.slice(0, 4), last = to.slice(0, 4)
    params.set('filter', 'publication_year:' + (first === last ? first : first + '|' + last))
    params.set('search.semantic', query)
    return 'https://api.openalex.org/works?' + params
  }
  if (query) params.set(mode === 'broad' ? 'search' : 'search.title_and_abstract', query)
  if (refs) params.set('filter', 'doi:' + refs.map(d => d.includes(',') ? '"' + d + '"' : d).join('|'))
  else params.set('filter', 'from_publication_date:' + from + ',to_publication_date:' + to)
  return 'https://api.openalex.org/works?' + params
}

export function api(request, auth, stats, wait = sleep) {
  let blocked = ''
  function stop(message) {
    blocked = message
    throw Error(message)
  }
  return async url => {
    if (blocked) throw Error(blocked)
    if (new URL(url).origin !== 'https://api.openalex.org') throw Error('OpenAlex 地址无效')
    if (url.length > 2048) throw Error('检索式或 DOI 过长')
    for (let i = 0; i < 3; i++) {
      let timer, res
      stats.requests++
      try {
        res = await Promise.race([
          request('network.fetch', { ...auth, url }),
          new Promise((_, reject) => { timer = setTimeout(reject, 14500) })
        ])
      } catch (e) {
        if (/permission|forbidden|denied|not allowed|grant|allow.list|disabled|lacks network|权限/i.test(e?.message))
          stop('请授权 network，并填写域名 api.openalex.org')
        if (/too large|limit exceeded/i.test(e?.message)) throw Error('响应超过宿主上限，请缩小检索范围')
      } finally { clearTimeout(timer) }
      if (res?.status === 200) {
        try {
          const body = JSON.parse(res.body)
          if (Array.isArray(body.results) && Number.isSafeInteger(body.meta?.count) && body.meta.count >= 0)
            return body
        } catch {}
        throw Error('数据格式异常')
      }
      const status = res?.status
      if (status === 401 || status === 403) stop('请检查 OpenAlex 密钥和访问权限')
      if (status && status !== 429 && status < 500) throw Error('检索请求失败（HTTP ' + status + '）')
      const retry = Number(res?.headers?.['retry-after'] || res?.headers?.['Retry-After'] || 0)
      if (i === 2 || retry > 8) {
        if (status === 429) stop('OpenAlex 限流，请稍后补扫')
        if (!res) stop('网络或服务暂不可用')
        throw Error('网络或服务暂不可用')
      }
      await wait(Math.max(700 * 2 ** i, (retry || 0) * 1000))
    }
  }
}

export async function scan({ request, auth = {}, topic, day, days, queries = topic.queries, startPage = 1,
  onPage, progress = () => {}, wait = sleep, mode = 'title' }) {
  const start = Date.now()
  const from = shift(day, 1 - days)
  const result = { day, days, requests: 0, pages: 0, count: 0, failures: [], truncated: [] }
  const fetchPage = api(request, auth, result, wait)
  for (const [n, query] of queries.entries()) {
    for (let page = startPage; page <= topic.pageLimit; page++) {
      progress(n + 1, queries.length, page)
      let data
      try {
        if (mode === 'semantic' && page > 1) await wait(1050)
        data = await fetchPage(worksURL(query, page, from, day, null, mode))
      } catch (e) {
        result.failures.push({ query, page, message: e.message })
        break
      }
      const parsed = data.results.map(normalize).filter(Boolean)
      // Semantic search only accepts year filters. Apply the exact window locally.
      const list = mode === 'semantic' ? parsed.filter(p => p.published >= from && p.published <= day) : parsed
      result.pages++
      result.count += list.length
      if (list.length) await onPage(query, list)
      const more = (page - 1) * pageSize + data.results.length < data.meta.count
      if ((more && data.results.length < pageSize) || parsed.length !== data.results.length) {
        result.failures.push({ query, page, message: '源数据缺失，请补扫' })
        break
      }
      if (!more) break
      if (page === topic.pageLimit) result.truncated.push(query)
    }
  }
  result.elapsed = Date.now() - start
  return result
}

// Search in the supplied reference set only. No date filter, writes to the pool or AI calls.
export async function backtest({ request, auth = {}, topic, wait = sleep }) {
  const refs = [...new Set(topic.optionalSeedRefs.map(doiOf).filter(Boolean))]
  if (!refs.length) throw Error('请先填写代表作 DOI。')
  const report = { requests: 0, rows: refs.map(doi => ({ doi, queries: [] })), failures: [] }
  const fetchPage = api(request, auth, report, wait)
  for (const q of ['', ...topic.queries]) {
    const groups = []
    for (const ref of refs) {
      const group = groups.at(-1)
      if (!group || group.length === pageSize ||
        worksURL(q, 1, null, null, [...group, ref]).length > 2048) groups.push([ref])
      else group.push(ref)
    }
    for (const group of groups) {
      try {
        const data = await fetchPage(worksURL(q, 1, null, null, group))
        if (data.meta.count > data.results.length) throw Error('回测结果被截断')
        for (const work of data.results) {
          const row = report.rows.find(r => r.doi === doiOf(work.doi))
          if (row) {
            row.title = work.title
            if (q && !row.queries.includes(q)) row.queries.push(q)
          }
        }
      } catch (e) { report.failures.push({ query: q || 'DOI 收录检查', message: e.message }) }
    }
  }
  return report
}
