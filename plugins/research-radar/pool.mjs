import { shift, localDay } from './openalex.mjs'
import { activeHit, collect, moreJobs, plan, retryJobs } from './channels.mjs'
import './rank.js'

export function newPool(topic) {
  return { topic, rows: [], last: null, lastWide: '', digest: null, history: [] }
}

function enrich(p, paper) {
  if (!p.doi && paper.doi) { p.doi = paper.doi; p.url = paper.url }
  if (paper.abstract.length > p.abstract.length) p.abstract = paper.abstract
  if (paper.authors.length > p.authors.length) p.authors = paper.authors
  if (!p.published) p.published = paper.published
  for (const key of ['oaUrl', 'pdfUrl', 'venue', 'registered', 'feedSummary']) {
    if (!p[key] && paper[key]) p[key] = paper[key]
  }
}

function addHit(hit, channel, query, time, refs) {
  hit.channels ??= hit.queries.map(() => 'title')
  const i = hit.queries.findIndex((q, index) => q === query && hit.channels[index] === channel)
  if (i < 0) {
    hit.queries.push(query)
    hit.matchedAt.push(time)
    hit.channels.push(channel)
  } else if (time < hit.matchedAt[i]) hit.matchedAt[i] = time
  if (channel === 'related' || channel === 'cites')
    hit[channel] = [...new Set([...(hit[channel] || []), ...(refs || [])])]
}

// A newly supplied DOI may connect two previously independent records.
function combine(pool, a, b) {
  const [keep, other] = a.hit.firstHit <= b.hit.firstHit ? [a, b] : [b, a]
  const { hit } = keep
  enrich(keep.paper, other.paper)
  keep.sources = [...new Set([...keep.sources, ...other.sources])]
  other.hit.queries.forEach((q, i) => {
    const channel = other.hit.channels?.[i] || 'title'
    addHit(hit, channel, q, other.hit.matchedAt[i], other.hit[channel])
  })
  hit.read ||= other.hit.read
  hit.feedback ||= other.hit.feedback
  hit.recommended ||= other.hit.recommended
  pool.rows.splice(pool.rows.indexOf(other), 1)
  const update = id => id === other.paper.id ? keep.paper.id : id
  if (pool.digest) {
    const cards = new Map()
    for (const item of pool.digest.items) {
      const id = update(item.id)
      cards.set(id, { ...item, id })
    }
    pool.digest.items = [...cards.values()]
    pool.digest.ruleIds = [...new Set(pool.digest.ruleIds.map(update))]
  }
  for (const entry of pool.history) {
    entry.ids = entry.ids.map(update)
    if (entry.ruleIds) entry.ruleIds = [...new Set(entry.ruleIds.map(update))]
  }
  return keep
}

// A stable local ID survives enrichment of a record first found without a DOI.
export function merge(pool, papers, query, now, baseline, channel = 'title') {
  const byDoi = new Map()
  const bySource = new Map()
  for (const row of pool.rows) {
    if (row.paper.doi) byDoi.set(row.paper.doi, row)
    for (const id of row.sources) bySource.set(id, row)
  }
  for (const { seedRefs, ...paper } of papers) {
    const doiMatch = byDoi.get(paper.doi)
    const sourceMatch = bySource.get(paper.sourceId)
    let row = doiMatch || sourceMatch
    if (doiMatch && sourceMatch && doiMatch !== sourceMatch) {
      row = combine(pool, doiMatch, sourceMatch)
      for (const id of row.sources) bySource.set(id, row)
    }
    if (!row) {
      row = {
        paper: { ...paper, id: paper.sourceId, firstSeen: now, lastSeen: now },
        sources: [paper.sourceId],
        hit: { topicId: pool.topic.id, firstHit: now, queries: [], matchedAt: [], baseline, read: false,
          feedback: '', recommended: '' }
      }
      pool.rows.push(row)
    } else {
      const p = row.paper
      p.lastSeen = now
      enrich(p, paper)
      if (!row.sources.includes(paper.sourceId)) row.sources.push(paper.sourceId)
    }
    addHit(row.hit, channel, query, now, seedRefs)
    if (row.paper.doi) byDoi.set(row.paper.doi, row)
    bySource.set(paper.sourceId, row)
  }
}

export function classify(row, topic, day) {
  if (row.hit.baseline) return '首扫补读'
  if (localDay(row.hit.firstHit, topic.timezone) !== day) return '往期补读'
  if (!row.paper.published) return '日期未核实'
  return row.paper.published >= shift(day, -29) && row.paper.published <= day
    ? '近期首见' : '旧文首见'
}

export function needsScan(pool, today) {
  return !pool.last || pool.last.day !== today || !!pool.last.failures.length
}

export function partial(result) {
  return !!result && !!(result.failures.length || result.truncated.length)
}

export function eligible(pool, day) {
  const fresh = [], older = []
  for (const row of pool.rows) {
    const { hit, paper } = row
    if (hit.read || hit.feedback || hit.recommended || hit.topicId !== pool.topic.id ||
        !activeHit(row, pool.topic)) continue
    const bucket = classify(row, pool.topic, day) === '近期首见' ? fresh : older
    bucket.push({ ...paper, queries: hit.queries })
  }
  const rank = papers => globalThis.RadarRank.rank(pool.topic, papers)
  const recent = rank(fresh)
  const strict = recent.length ? recent : rank(older)
  if (strict.length >= 3) return strict
  const seen = new Set(strict.map(item => item.paper.id))
  const candidates = recent.length ? fresh : [...fresh, ...older]
  const extra = globalThis.RadarRank.related(pool.topic, candidates.filter(p => !seen.has(p.id)))
  const titles = new Set(strict.map(item => globalThis.RadarRank.clean(item.paper.title)))
  return [...strict, ...extra.filter(item => {
    const title = globalThis.RadarRank.clean(item.paper.title)
    if (titles.has(title)) return false
    titles.add(title)
    return true
  })]
}

export async function runScan(pool, { request, auth, now = new Date().toISOString(),
  retry = false, onlyErrors = false, more = false, wait, progress, save = async () => {} }) {
  const { topic, last } = pool
  const day = localDay(now, topic.timezone)
  const resume = (retry || more) && last?.day === day && partial(last)
  if (more && !resume) return
  const jobs = more ? moreJobs(topic, last) : resume ? retryJobs(topic, last, onlyErrors) : plan(topic)
  if (!jobs.length) return
  const wide = !pool.lastWide || shift(pool.lastWide, 7) <= day || (last?.day === day && last.days === 90)
  const days = resume ? last.days : wide ? 90 : 30
  const baseline = resume || last?.day === day ? last.baseline : !pool.lastWide
  const before = new Set(pool.rows.map(r => r.paper.id))
  const added = () => pool.rows.filter(r => !before.has(r.paper.id)).length

  // A checkpoint records unfinished queries even if the panel closes mid-scan.
  const result = await collect({
    request, auth, topic, day, days, jobs, wait, progress, onlyErrors, more, previous: resume ? last : null,
    ingest(query, list, channel) {
      merge(pool, list, query, now, baseline, channel)
    },
    async checkpoint(state) {
      pool.last = { ...state, baseline, time: now, added: added() }
      await save(pool)
    }
  })
  pool.last = { ...result, baseline, time: now, added: added() }
  if (result.pages && days === 90 && !result.failures.length) pool.lastWide = day
  // A failed scan leaves the previous day visible under its original date.
  if (!result.pages || (pool.digest?.day === day && pool.digest.items.length)) {
    await save(pool)
    return
  }
  const ranked = eligible(pool, day)
  // Persist rule picks before any optional model call.
  const defaults = ranked.slice(0, 3)
  record(pool, day, defaults, defaults, false, topic.ai && ranked.length > 0)
  await save(pool)
  if (topic.ai && ranked.length) {
    progress?.(0)
    const selection = await globalThis.RadarRank.rerank(request, topic, ranked)
    if (selection.used) {
      let items = selection.items
      if (defaults.some(item => item.related)) {
        // Keep the complete matches first even when only partial matches have abstracts.
        const extra = [...items, ...ranked].filter(item => item.related)
        const unique = new Map()
        for (const item of extra) if (!unique.has(item.paper.id)) unique.set(item.paper.id, item)
        items = [...defaults.filter(item => !item.related), ...unique.values()].slice(0, 3)
      }
      for (const row of pool.rows) if (row.hit.recommended === day) row.hit.recommended = ''
      record(pool, day, items, defaults, true, false)
      await save(pool)
    }
  }
}

function record(pool, day, selection, defaults, ai, fallback) {
  const { topic } = pool
  const items = selection.map(({ paper, reason, use, evidence, related }) => {
    const row = pool.rows.find(r => r.paper.id === paper.id)
    row.hit.recommended = day
    return { id: paper.id, reason, use, evidence, kind: classify(row, topic, day),
      ...(related ? { related: true } : {}) }
  })
  pool.digest = {
    day, items, name: topic.name, question: topic.question, queries: topic.queries,
    ai, fallback: !!fallback && !ai, ruleIds: defaults.map(item => item.paper.id)
  }
  pool.history = pool.history.filter(h => h.day !== day && h.day >= shift(day, -6))
  const entry = { day, ids: items.map(item => item.id) }
  if (ai) entry.ruleIds = pool.digest.ruleIds
  pool.history.push(entry)
}

// Upgrade an existing empty daily list locally. Never replace a decision or call a provider.
export function refillEmpty(pool, day) {
  const { digest, topic } = pool
  if (digest?.day !== day || digest.items.length || digest.settingsChanged ||
      topic.name !== digest.name || topic.question !== digest.question ||
      JSON.stringify(topic.queries) !== JSON.stringify(digest.queries) ||
      pool.history.some(entry => entry.day === day && entry.ids.length)) return false
  const items = eligible(pool, day).slice(0, 3)
  if (!items.length) return false
  record(pool, day, items, items, false, false)
  return true
}

// The frame accepts only 256 KiB per request. Commit changed blocks first and
// publish their version bits together, so a failed write leaves a readable pool.
export function repository(request) {
  const get = async key => (await request('storage.get', { key })).value
  const put = (key, value) => request('storage.set', { key, value })
  const keyOf = (i, v) => 'pool.' + i + '.' + v
  let blocks = [], versions = []
  return {
    async load() {
      const head = await get('radar')
      if (!head) return null
      versions = head.versions
      blocks = []
      const rows = []
      for (const [i, v] of versions.entries()) {
        const block = await get(keyOf(i, v))
        if (!Array.isArray(block)) throw Error('候选池读取失败')
        rows.push(...block)
        blocks.push(JSON.stringify(block))
      }
      return { ...head.meta, rows }
    },
    async save({ rows, ...meta }) {
      const groups = []
      let size = 0
      for (const row of rows) {
        const length = JSON.stringify(row).length + 1
        if (!groups.length || size + length > 120000) { groups.push([]); size = 0 }
        groups.at(-1).push(row)
        size += length
      }
      const next = groups.map(group => JSON.stringify(group))
      const nextVersions = []
      for (const [i, block] of next.entries()) {
        const changed = blocks[i] !== block
        const version = changed ? 1 - (versions[i] || 0) : versions[i]
        if (changed) await put(keyOf(i, version), groups[i])
        nextVersions.push(version)
      }
      await put('radar', { meta, versions: nextVersions })
      blocks = next
      versions = nextVersions
    }
  }
}
