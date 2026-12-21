import { scan } from './openalex.mjs'
import { scanCitations } from './citations.mjs'
import { scanCrossref } from './crossref.mjs'
import { scanFeeds } from './feeds.mjs'

export const channelNames = {
  title: '标题与摘要', broad: '全文索引', semantic: '语义相近',
  cites: '引用代表作', related: '相似论文', crossref: 'Crossref', feeds: '期刊订阅'
}

export function plan(topic) {
  const jobs = [{ channel: 'title', queries: topic.queries }]
  const seeds = ['cites', 'related'].filter(key => topic[key] && topic.optionalSeedRefs.length)
  if (seeds.length) jobs.push({ channel: 'seeds', queries: seeds })
  if (topic.semantic) jobs.push({ channel: 'semantic', queries: [topic.semantic] })
  if (topic.feeds?.length) jobs.push({ channel: 'feeds', queries: topic.feeds })
  if (topic.broad) jobs.push({ channel: 'broad', queries: topic.queries })
  if (topic.crossref) jobs.push({ channel: 'crossref', queries: topic.queries })
  return jobs
}

// Keep retries scoped to the same connection and query. Names alone overlap
// between the title, full-text and registration searches.
export function retryJobs(topic, previous, onlyErrors = false) {
  const pending = previous.failures.map(f => ({ channel: f.channel || 'title', query: f.query }))
  if (!onlyErrors) pending.push(...(previous.capped || previous.truncated.map(query => ({ channel: 'title', query }))))
  return plan(topic).map(({ channel, queries }) => ({
    channel, queries: queries.filter(q => pending.some(p => p.channel === channel && p.query === q))
  })).filter(job => job.queries.length)
}

const pageable = new Set(['title', 'broad', 'crossref'])
export function moreJobs(topic, previous) {
  if (!previous?.depth || previous.depth >= 10) return []
  return plan(topic).filter(job => pageable.has(job.channel)).map(({ channel, queries }) => ({
    channel, queries: queries.filter(query => previous.capped?.some(
      c => c.channel === channel && c.query === query))
  })).filter(job => job.queries.length)
}

export function activeHit(row, topic) {
  const hit = row.hit
  return hit.queries.some((q, i) => {
    const key = hit.channels?.[i] || 'title'
    if (key === 'feeds') return topic.feeds?.includes(q)
    if (key === 'semantic') return topic.semantic === q
    if (key === 'cites' || key === 'related')
      return topic[key] && hit[key]?.some(doi => topic.optionalSeedRefs.includes(doi))
    return (key === 'title' || topic[key]) && topic.queries.includes(q)
  })
}

function flatten(jobs) {
  return jobs.flatMap(job => job.queries.map(query => ({
    channel: job.channel, query, page: 1, message: '扫描被中断'
  })))
}

export async function collect({ request, auth, topic, jobs, day, days, wait, progress,
  checkpoint, ingest, previous, onlyErrors, more }) {
  const start = Date.now()
  const depth = more ? previous.depth + 1 : onlyErrors && previous?.depth || topic.pageLimit
  const capped = more ? previous.capped.filter(c => !pageable.has(c.channel)) :
    onlyErrors && previous ? [...(previous.capped ||
    previous.truncated.map(query => ({ channel: 'title', query })))] : []
  const result = { day, days, depth, more: !!more, requests: 0, pages: 0, count: 0,
    failures: more ? [...previous.failures] : [],
    truncated: capped.map(c => c.query), capped, reports: [], missingSeeds: [...(previous?.missingSeeds || [])] }
  const remaining = [...jobs]
  const snapshot = () => checkpoint({ ...result, failures: [...result.failures, ...flatten(remaining)] })
  let stopped = ''
  await snapshot()
  for (const { channel, queries } of jobs) {
    const handler = { crossref: scanCrossref, feeds: scanFeeds, seeds: scanCitations }[channel] || scan
    const startCount = result.count
    const options = {
      request, day, days, queries, topic: pageable.has(channel) ? { ...topic, pageLimit: depth } : topic,
      wait, mode: channel, startPage: more ? depth : 1,
      progress: (n, total, page) => progress?.(n || 1, total || queries.length, page || 1,
        channelNames[channel] || '代表作追踪'),
      async onPage(query, list) {
        const origin = channel === 'seeds' ? query : channel
        ingest(query, list, origin)
        result.count += list.length
        await snapshot()
      }
    }
    // Do not hand the OpenAlex credentials to any other transport.
    const openalex = channel !== 'feeds' && channel !== 'crossref'
    if (openalex) options.auth = auth
    options.progress(1, queries.length, 1)
    const report = openalex && stopped ? {
      requests: 0, pages: 0, failures: queries.map(query => ({ query, page: 1, message: stopped })), truncated: []
    } : await handler(options)
    if (openalex && channel !== 'semantic') {
      stopped = report.failures.find(f => /OpenAlex 限流|OpenAlex 密钥|授权 network|网络或服务暂不可用/.test(f.message))?.message || ''
    }
    result.requests += report.requests
    result.pages += report.pages
    result.failures.push(...report.failures.map(item => ({ ...item, channel })))
    result.truncated.push(...report.truncated)
    result.capped.push(...report.truncated.map(query => ({ channel, query })))
    if (report.missingSeeds) result.missingSeeds = report.missingSeeds
    result.reports.push({ channel, requests: report.requests, pages: report.pages,
      ...(channel === 'crossref' ? { received: report.received, noAbstract: report.noAbstract } : {}),
      count: result.count - startCount, failures: report.failures.length,
      capped: report.truncated.length, approximate: !!report.approximate })
    remaining.shift()
    if (remaining.length) await snapshot()
  }
  result.elapsed = Date.now() - start
  return result
}
