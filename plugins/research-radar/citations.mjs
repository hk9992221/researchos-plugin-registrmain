import { api, doiOf, fields, normalize, pageSize, shift } from './openalex.mjs'

// Only explicit DOI fields and DOI resolver URLs are imported from a local RIS record.
function seedDoi(value) {
  const raw = String(value || '').trim().replace(/^doi\s*:\s*/i, '')
  const doi = doiOf(/^(?:https?:\/\/)?(?:dx\.)?doi\.org\//i.test(raw) ? raw.split(/[?#]/)[0] : raw)
  return /[|\u0000-\u001f]/.test(doi) ? '' : doi
}

export function parseSeeds(text) {
  const refs = new Set()
  let skipped = 0, record = null
  function add(doi) {
    if (doi) refs.add(doi)
    else skipped++
  }
  function finish() {
    if (record) add(record.doi || record.link)
    record = null
  }
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim()
    if (!line) continue
    const tag = line.match(/^([A-Z0-9]{2})\s+-\s*(.*)$/i)
    const name = tag?.[1].toUpperCase()
    if (name === 'TY') {
      finish()
      record = {}
    } else if (name === 'ER') finish()
    else if (!record) add(seedDoi(line))
    else if (name === 'DO') record.doi ||= seedDoi(tag[2])
    else if (name === 'UR' && /^https?:\/\/(?:dx\.)?doi\.org\//i.test(tag[2]))
      record.link ||= seedDoi(tag[2])
  }
  finish()
  return { refs: [...refs], skipped }
}

const workId = id => typeof id === 'string' &&
  id.match(/^(?:https?:\/\/openalex\.org\/)?(W\d+)$/i)?.[1]?.toUpperCase()

function url(params) {
  return 'https://api.openalex.org/works?' + new URLSearchParams(params)
}

// OpenAlex allows 100 OR values, while the host bounds the entire encoded URL.
function batches(values, build) {
  const groups = []
  let group = []
  for (const value of values) {
    if (group.length && (group.length === 100 || build([...group, value]).length > 2048)) {
      groups.push(group)
      group = []
    }
    group.push(value)
  }
  if (group.length) groups.push(group)
  return groups
}

function link(map, id, doi) {
  if (!map.has(id)) map.set(id, new Set())
  map.get(id).add(doi)
}

export async function scanCitations({ request, auth = {}, topic, day, days,
  queries = ['cites', 'related'], onPage, progress = () => {}, wait }) {
  const start = Date.now()
  const result = { day, days, requests: 0, pages: 0, count: 0, failures: [], truncated: [], missingSeeds: [] }
  const finish = () => ({ ...result, elapsed: Date.now() - start })
  const channels = [...new Set(queries.filter(q => q === 'cites' || q === 'related'))]
  const refs = new Set((topic.optionalSeedRefs || []).map(seedDoi).filter(Boolean))
  if (!refs.size || !channels.length) return finish()
  const fail = (query, page, message) => {
    if (!result.failures.some(f => f.query === query)) result.failures.push({ query, page, message })
  }
  if (refs.size > 50) {
    for (const q of channels) fail(q, 1, '代表作最多填写 50 条 DOI')
    return finish()
  }
  const fetchPage = api(request, auth, result, wait)
  const seeds = new Map(), related = new Map()
  const lookup = list => url({
    select: channels.includes('related') ? 'id,doi,related_works' : 'id,doi',
    per_page: 100, filter: 'doi:' + list.map(d => d.includes(',') ? '"' + d + '"' : d).join('|')
  })
  // Resolve historical seeds without a publication date restriction.
  for (const group of batches(refs, lookup)) {
    let data
    try { data = await fetchPage(lookup(group)) }
    catch (e) {
      for (const q of channels) fail(q, 1, e.message)
      continue
    }
    const missing = new Set(group)
    let incomplete = data.meta.count > data.results.length
    for (const record of data.results) {
      const id = workId(record?.id), doi = doiOf(record?.doi)
      if (!id || !group.includes(doi)) { incomplete = true; continue }
      missing.delete(doi)
      link(seeds, id, doi)
      if (!channels.includes('related')) continue
      if (!Array.isArray(record.related_works)) {
        fail('related', 1, '代表作缺少相似论文数据')
        continue
      }
      for (const key of record.related_works) {
        const target = workId(key)
        if (target) link(related, target, doi)
        else fail('related', 1, '相似论文标识缺失')
      }
    }
    if (incomplete) {
      for (const q of channels) fail(q, 1, '代表作匹配不完整，请补扫')
    } else result.missingSeeds.push(...missing)
  }
  for (const id of seeds.keys()) related.delete(id)

  const from = shift(day, 1 - days)
  const pageLimit = topic.pageLimit ?? 3
  for (const [index, query] of channels.entries()) {
    const cites = query === 'cites'
    const seen = new Map()
    const build = (ids, page = 1000, size = pageSize) => url({
      select: cites ? fields + ',referenced_works' : fields,
      sort: 'publication_date:desc', per_page: size, page,
      filter: (cites ? 'cites:' : 'openalex:') + ids.join('|') +
        ',from_publication_date:' + from + ',to_publication_date:' + day
    })
    const groups = batches((cites ? seeds : related).keys(), build)
    for (const ids of groups) {
      let size = pageSize, offset = 0, pages = 0
      while (pages < pageLimit) {
        const page = offset / size + 1
        progress(index + 1, channels.length, page)
        let data
        try { data = await fetchPage(build(ids, page, size)) }
        catch (e) {
          // Long reference lists may exceed the frame's 1 MiB response limit.
          // 25 -> 5 -> 1 preserves the exact result offset while reducing the payload.
          if (size > 1 && e.message.includes('响应超过宿主上限')) { size /= 5; continue }
          fail(query, page, e.message)
          break
        }
        pages++
        result.pages++
        const additions = new Map()
        for (const raw of data.results) {
          const paper = normalize(raw)
          if (!paper || !paper.published) { fail(query, page, '论文信息缺失，请补扫'); continue }
          if (paper.published < from || paper.published > day ||
              seeds.has(paper.sourceId) || refs.has(paper.doi)) continue
          const matched = new Set()
          if (cites) {
            const links = Array.isArray(raw.referenced_works) ? raw.referenced_works : []
            for (const ref of links) {
              for (const doi of seeds.get(workId(ref)) || []) matched.add(doi)
            }
          } else {
            for (const doi of related.get(paper.sourceId) || []) matched.add(doi)
          }
          if (!matched.size) { fail(query, page, '代表作关系无法核实，请补扫'); continue }
          const key = paper.doi || paper.sourceId
          const prior = seen.get(key) || new Set()
          if ([...matched].every(doi => prior.has(doi))) continue
          for (const doi of matched) prior.add(doi)
          seen.set(key, prior)
          // Duplicate DOI records can have different reference lists. Carry forward
          // new evidence even if the first hit was saved on an earlier page.
          additions.set(key, { ...(additions.get(key) || paper), seedRefs: [...prior] })
        }
        const list = [...additions.values()]
        result.count += list.length
        if (list.length) await onPage(query, list)
        offset += data.results.length
        if (offset >= data.meta.count) break
        if (data.results.length !== size) { fail(query, page, '源数据缺失，请补扫'); break }
        if (pages === pageLimit && !result.truncated.includes(query)) result.truncated.push(query)
      }
    }
  }
  return finish()
}
