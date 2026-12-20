const { describe } = window.tools
const kinds = { paper: '文献', note: '笔记', idea: '想法', experiment: '实验', run: '运行' }
const names = {
  references: '引用',
  derived_from: '源自',
  related_to: '相关',
  validates: '验证',
  support: '支持',
  oppose: '反对',
  contains: '包含运行',
  tag: '共同标签'
}
const other = (edge, key) => (edge.source === key ? edge.target : edge.source)
const linkTitle = (edge) => names[edge.type] || edge.type
const endpoint = (kind, id) => kind + ':' + id
function group(map, key, value) {
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(value)
}
function buildGraph(papers, notes, ideas, experiments, relations, evidence, runs) {
  const nodes = new Map(),
    edges = [],
    seen = new Set(),
    byTag = new Map(),
    years = new Map()
  let drafts = 0,
    broken = 0,
    support = 0,
    oppose = 0
  function add(kind, row, meta = '') {
    if (!row.id || row.deletedAt) return
    const key = endpoint(kind, row.id)
    const tags = [
      ...new Set((row.tags || []).map((t) => (typeof t === 'string' ? t : t.name)).filter(Boolean))
    ]
    const title = row.title || row.displayName || kinds[kind] + ' ' + row.id
    const node = {
      key,
      kind,
      title,
      id: row.id,
      meta,
      tags,
      year: row.year || '',
      support: 0,
      oppose: 0,
      links: []
    }
    nodes.set(key, node)
    for (const tag of tags) group(byTag, tag, key)
    if (kind === 'paper' && node.year) group(years, node.year, key)
  }
  function connect(source, target, type, extra = {}) {
    const a = nodes.get(source),
      b = nodes.get(target)
    if (!a || !b || a === b) return false
    const key = JSON.stringify([source, target, type, extra.evidenceId])
    if (seen.has(key)) return false
    seen.add(key)
    const edge = { source, target, type, ...extra }
    edges.push(edge)
    a.links.push(edge)
    b.links.push(edge)
    return true
  }
  for (const raw of papers) {
    const p = describe(raw)
    if (!raw.deletedAt) add('paper', p, [p.year, p.authors, p.venue, p.doi].filter(Boolean).join(' · '))
  }
  for (const row of notes) add('note', row, row.description)
  for (const row of ideas) add('idea', row, row.description)
  for (const row of experiments) add('experiment', row, `${row.runCount || 0} 次运行`)
  for (const run of runs) {
    add('run', run, run.status)
    connect(endpoint('experiment', run.experimentId), endpoint('run', run.id), 'contains')
  }
  for (const r of relations) {
    if (['related_to', 'derived_from', 'validates', 'references'].includes(r.relation))
      connect(endpoint(r.srcType, r.srcId), endpoint(r.dstType, r.dstId), r.relation)
  }
  for (const p of papers)
    if (p.noteId) connect(endpoint('note', p.noteId), endpoint('paper', p.id), 'references')
  for (const n of notes)
    if (n.paperId) connect(endpoint('note', n.id), endpoint('paper', n.paperId), 'references')
  for (const e of evidence) {
    if (e.deletedAt) continue
    if (!e.confirmed) {
      drafts++
      continue
    }
    const target = endpoint('idea', e.ideaId),
      source = endpoint(e.sourceType, e.sourceId)
    if (!e.sourceId || e.sourceDeleted || e.sourceBroken || !nodes.has(source) || !nodes.has(target)) {
      broken++
      continue
    }
    if (!['support', 'oppose'].includes(e.direction)) continue
    if (
      connect(source, target, e.direction, { evidenceId: e.id, excerpt: (e.content || '').slice(0, 600) })
    ) {
      nodes.get(target)[e.direction]++
      if (e.direction === 'support') support++
      else oppose++
    }
  }
  const all = [...nodes.values()].sort(
    (a, b) => b.links.length - a.links.length || a.title.localeCompare(b.title)
  )
  const topics = [...byTag].sort((a, b) => b[1].length - a[1].length)
  const hypotheses = all.filter((n) => n.kind === 'idea')
  return {
    all,
    nodes,
    edges,
    topics,
    years: [...years].sort(([a], [b]) => a.localeCompare(b)),
    support,
    oppose,
    drafts,
    broken,
    hypotheses,
    isolated: all.filter((n) => !n.links.length),
    gaps: hypotheses.filter((n) => !n.support && !n.oppose),
    mixed: hypotheses.filter((n) => n.support && n.oppose)
  }
}
// Optional similarity is shown separately, never counted as evidence or used for shortest paths.
function tagLinks(topics) {
  const pairs = new Map()
  let capped = false
  for (const [tag, keys] of topics) {
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        if (pairs.size >= 1200) {
          capped = true
          break
        }
        const [source, target] = [keys[i], keys[j]].sort()
        const key = JSON.stringify([source, target])
        if (!pairs.has(key)) pairs.set(key, { source, target, type: 'tag', tags: [] })
        pairs.get(key).tags.push(tag)
      }
      if (capped) break
    }
    if (capped) break
  }
  return { edges: [...pairs.values()], capped }
}
function shortest(graph, start, end) {
  if (!graph.nodes.has(start) || !graph.nodes.has(end)) return null
  const visited = new Map([[start, null]]),
    queue = [start]
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i]
    if (key === end) {
      const steps = []
      let at = end
      while (at !== start) {
        const { from, edge } = visited.get(at)
        steps.push({ key: at, edge, reverse: at === edge.source })
        at = from
      }
      return [{ key: start }, ...steps.reverse()]
    }
    for (const edge of graph.nodes.get(key).links) {
      const next = other(edge, key)
      if (!visited.has(next)) {
        visited.set(next, { from: key, edge })
        queue.push(next)
      }
    }
  }
  return null
}

// Keep the complete project graph for search, analysis, paths and export.
// Only the drawing is reduced. Never treat tag overlap as research evidence.
const priority = ['support', 'oppose', 'validates', 'derived_from', 'references', 'contains', 'related_to', 'tag']
function byRelevance(a, b) {
  return priority.indexOf(a.type) - priority.indexOf(b.type)
}
function initialFocus(graph, eligible = () => true) {
  const ideas = graph.hypotheses.filter(eligible)
  const strongest = ideas.reduce((best, n) =>
    !best || n.support + n.oppose > best.support + best.oppose ? n : best, null)
  return (strongest?.support || strongest?.oppose ? strongest :
    ideas.find((n) => n.links.length) ||
    graph.all.find((n) => n.links.length && n.kind !== 'paper' && eligible(n)) ||
    graph.all.find((n) => n.links.length && eligible(n)) ||
    ideas[0])?.key || ''
}
function mergeLines(edges) {
  const lines = new Map()
  for (const edge of edges) {
    const id = JSON.stringify([edge.source, edge.target, edge.type])
    const line = lines.get(id)
    if (line) line.count++
    else lines.set(id, { ...edge, count: 1 })
  }
  return [...lines.values()]
}
function mapSlice(graph, { center, all, near, kind, relation, tags }) {
  const edges = [...graph.edges, ...tags].filter((e) => !relation || e.type === relation)
  const adj = new Map()
  for (const edge of edges) {
    group(adj, edge.source, edge)
    group(adj, edge.target, edge)
  }
  const eligible = (n) => !!n && (!kind || n.kind === kind) && (!relation || adj.has(n.key))
  if (!eligible(graph.nodes.get(center))) {
    center = initialFocus(graph, eligible) || (relation || kind ? graph.all.find(eligible)?.key : '')
  }
  const limit = all ? 48 : 9
  const shown = new Set()
  function take(key) {
    if (key && shown.size < limit && eligible(graph.nodes.get(key))) shown.add(key)
  }
  take(center)
  const direct = (adj.get(center) || []).slice().sort(byRelevance)
  // Reserve a slot for each strong relationship before filling the remaining slots.
  const strong = direct.filter((edge) => edge.type !== 'tag' && edge.type !== 'related_to')
  const first = new Set()
  for (const edge of strong) {
    if (!first.has(edge.type)) take(other(edge, center))
    first.add(edge.type)
  }
  for (const edge of strong) take(other(edge, center))

  // Pair a note with its source (or a run with its experiment). Other links
  // remain accessible by selecting the neighbour, without crossing the focus.
  const context = new Set(), paired = new Set()
  function trace(key) {
    if (all || near || key === center || !shown.has(key) || paired.has(key)) return
    for (const edge of adj.get(key) || []) {
      const reference = edge.source === key && (edge.type === 'references' || edge.type === 'derived_from')
      if (!reference && !(edge.target === key && edge.type === 'contains')) continue
      const source = other(edge, key)
      if (source === center || paired.has(source)) continue
      take(source)
      if (!shown.has(source)) continue
      context.add(edge)
      paired.add(key)
      paired.add(source)
      break
    }
  }
  for (const key of [...shown]) trace(key)
  for (const edge of direct) {
    if (edge.type !== 'related_to') continue
    const key = other(edge, center)
    take(key)
    trace(key)
  }
  for (const edge of direct) if (edge.type === 'tag') take(other(edge, center))
  const pool = all ? graph.all.filter(eligible) : []
  for (const n of pool) take(n.key)
  const visible = (all ? edges : [...direct, ...context]).filter((edge) =>
    shown.has(edge.source) && shown.has(edge.target))
  const lines = mergeLines(visible)
  return {
    nodes: [...shown].map((key) => graph.nodes.get(key)),
    edges: lines.slice(0, 180),
    center,
    pool,
    hidden: new Set(direct.map((edge) => other(edge, center)).filter((key) => !shown.has(key))).size
  }
}
function snapshot(graph, inferred) {
  return {
    nodes: graph.all.map(({ key, kind, title, year, tags }) => ({ id: key, kind, title, year, tags })),
    edges: graph.edges.map(({ source, target, type, evidenceId }) => ({ source, target, type, evidenceId })),
    inferred: inferred.edges,
    inferredTruncated: inferred.capped
  }
}
export { kinds, names, other, linkTitle, buildGraph, tagLinks, shortest, snapshot, initialFocus, mapSlice, byRelevance }
