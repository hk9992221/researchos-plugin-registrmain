import './main.js'
import { kinds, names, other, linkTitle, buildGraph, tagLinks, shortest, snapshot, initialFocus, mapSlice, byRelevance } from './graph.js'
import { canvas, libraryIcon } from './canvas.js'
const {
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
  mark,
  copy,
  navigate,
  message
} = window.tools
let projectId = null,
  graph = null,
  version = 0,
  busy = false,
  notice = '',
  error = '',
  tab = 'map',
  center = '',
  kind = '',
  relation = '',
  query = '',
  all = false,
  resultLimit = 60,
  near = false,
  showTags = false
let from = '',
  to = '',
  route,
  reportNote = null,
  similar = null
const row = (...items) => block('row', ...items)
const meta = (s) => txt('meta', s)
const pill = (s) => txt('pill', s)
const empty = (s) => block('empty', s)
const nodeAt = (key) => graph.nodes.get(key)
const tone = (n) => txt('type ' + n.kind, kinds[n.kind])
const inferred = () => (showTags ? (similar ??= tagLinks(graph.topics)) : { edges: [], capped: false })
function action(title, fn, attrs = {}) {
  return btn(
    title,
    async () => {
      if (busy) return
      const v = version
      busy = true
      notice = error = ''
      render()
      try {
        const msg = await fn()
        if (v === version && typeof msg === 'string') notice = msg
      } catch (e) {
        if (v === version) error = message(e)
      } finally {
        if (v === version) {
          busy = false
          render()
        }
      }
    },
    { disabled: busy, ...attrs }
  )
}
async function collectRuns(projectId, experiments, relations, evidence, check) {
  const needed = new Set()
  for (const r of relations) {
    if (r.srcType === 'run') needed.add(r.srcId)
    if (r.dstType === 'run') needed.add(r.dstId)
  }
  for (const e of evidence)
    if (e.confirmed && !e.sourceBroken && !e.sourceDeleted && e.sourceType === 'run' && e.sourceId)
      needed.add(e.sourceId)
  const runs = []
  const active = experiments.filter((e) => e.runCount > 0)
  for (let i = 0; needed.size && i < active.length; i += 4) {
    check()
    const results = await Promise.all(
      active.slice(i, i + 4).map(async (e) => {
        const list = await rpc('experiments.runs.list', { projectId, experimentId: e.id })
        return list
          .filter((r) => needed.has(r.id))
          .map((r) => ({ id: r.id, title: r.title || r.displayName, status: r.status, experimentId: e.id }))
      })
    )
    for (const run of results.flat()) if (needed.delete(run.id)) runs.push(run)
  }
  return runs
}
async function refresh(id) {
  const v = ++version
  const check = () => {
    if (version !== v) throw Error('项目已切换')
  }
  const changed = projectId !== id
  if (changed) {
    center = query = kind = relation = ''
    tab = 'map'
    all = near = showTags = false
    resultLimit = 60
    reportNote = null
  }
  projectId = id
  graph = null
  similar = null
  route = undefined
  busy = !!id
  error = notice = ''
  render()
  if (!id) return
  try {
    const [papers, notes, ideas, experiments, relations, evidence] = await Promise.all(
      [
        'literature.list',
        'notes.list',
        'ideas.list',
        'experiments.list',
        'relations.page',
        'evidence.list'
      ].map((m) => pages(m, id, check))
    )
    const runs = await collectRuns(id, experiments, relations, evidence, check)
    check()
    graph = buildGraph(papers, notes, ideas, experiments, relations, evidence, runs)
    if (!nodeAt(center)) center = initialFocus(graph)
    if (!graph.edges.some((e) => e.type === relation) && relation !== 'tag') relation = ''
    if (!graph.all.some((n) => n.kind === kind)) kind = ''
    from = center || graph.all[0]?.key || ''
    to = graph.all.find((n) => n.key !== from)?.key || from
  } catch (e) {
    if (v === version) error = message(e)
  } finally {
    if (v === version) {
      busy = false
      render()
    }
  }
}
function pick(key) {
  center = key
  tab = 'map'
  all = false
  resultLimit = 60
  notice = error = query = kind = relation = ''
  render()
}
function jump(n, caption = '打开来源') {
  return action(caption, () => navigate(projectId, n.kind, n.id), { id: 'open-source', class: 'primary' })
}
function choice(n, hint) {
  return btn(
    [block('between', tone(n), meta(hint ?? `${n.links.length} 条关系`)), txt('ellipsis', n.title)],
    () => pick(n.key),
    { class: 'choice', title: n.title, 'data-result': n.key, 'aria-pressed': String(n.key === center) }
  )
}
function detail(n) {
  if (!n) return empty('选择一个节点查看来源')
  const links = [...n.links, ...inferred().edges.filter((e) => e.source === n.key || e.target === n.key)].sort(byRelevance)
  return block(
    'panel',
    block('between', tone(n), meta(n.links.length + ' 条项目关系')),
    h('h2', null, n.title),
    n.meta && h('p', { class: 'meta summary' }, shorten(n.meta, 240)),
    n.tags.length > 0 &&
      row(
        n.tags.map((t) =>
          btn(
            '# ' + t,
            () => {
              query = t
              resultLimit = 60
              render()
            },
            { class: 'mini' }
          )
        )
      ),
    n.kind === 'idea' && row(txt('support', `${n.support} 支持`), txt('oppose', `${n.oppose} 反对`)),
    row(
      jump(n),
      btn(
        '从这里查路径',
        () => {
          from = n.key
          if (to === from) to = graph.all.find((x) => x.key !== from)?.key || from
          route = undefined
          tab = 'path'
          render()
        },
        { class: 'link' }
      )
    ),
    links.length
      ? block(
          'list',
          links.map((e) => {
            const x = nodeAt(other(e, n.key)),
              label =
                e.type === 'tag'
                  ? `共同标签 · ${e.tags.join(' / ')}`
                  : (e.type === 'related_to' ? '↔ ' : e.source === n.key ? '→ ' : '← ') + linkTitle(e)
            return btn(
              [
                row(txt('related ' + e.type, label), tone(x)),
                txt('ellipsis', x.title),
                e.excerpt && txt('meta', shorten(e.excerpt, 130))
              ],
              () => pick(x.key),
              { class: 'choice', title: [x.title, e.excerpt].filter(Boolean).join('\n') }
            )
          })
        )
      : empty('暂无关系')
  )
}
function changeScope(next) {
  all = next
  near = showTags = false
  kind = relation = query = ''
  resultLimit = 60
  if (!next) center = initialFocus(graph)
  render()
}
function unlinked() {
  const papers = graph.all.filter((n) => n.kind === 'paper').length
  return block(
    'plot no-links',
    libraryIcon(),
    h('h2', null, '还没有研究关联'),
    h('p', null, papers
      ? `项目中有 ${papers} 篇文献。在想法或笔记中引用后，关联会显示在这里。`
      : '在想法中关联笔记或实验后，关联会显示在这里。'),
    row(
      action('前往想法', () => rpc('ui.navigate', { projectId, target: 'ideas' }), { id: 'go-ideas', class: 'primary' }),
      btn('浏览全部节点', () => changeScope(true))
    )
  )
}
function results(nodes) {
  return block('stack',
    meta(`${nodes.length} 个节点`),
    block('list', nodes.slice(0, resultLimit).map((n) => choice(n)),
      nodes.length > resultLimit && btn('显示更多', () => { resultLimit += 60; render() })
    )
  )
}
function mapView() {
  const view = mapSlice(graph, { center, all, near, kind, relation, tags: inferred().edges })
  const selected = nodeAt(view.center)
  const target = query.trim().toLowerCase()
  const matches = target
    ? graph.all.filter((n) => [n.title, n.meta, n.year, ...n.tags].join(' ').toLowerCase().includes(target))
    : []
  const types = [...new Set(graph.all.map((n) => n.kind))]
  const filterList = [...new Set([...graph.edges.map((e) => e.type), ...(showTags ? ['tag'] : [])])]
  const tools = block(
    'filters',
    block('scope',
      btn('聚焦关联', () => changeScope(false), { id: 'focus', 'aria-pressed': String(!all) }),
      btn('全部节点', () => changeScope(true), { id: 'all', 'aria-pressed': String(all) })
    ),
    !all && graph.hypotheses.length > 1 &&
      select('切换想法', selected?.kind === 'idea' ? selected.key : '',
        [['', '切换想法'], ...graph.hypotheses.map((n) => [n.key, n.title])],
        (key) => pick(key || initialFocus(graph)), { id: 'idea', title: '切换想法' }),
    all &&
    select(
      '节点类型',
      kind,
      [['', '全部类型'], ...types.map((k) => [k, kinds[k]])],
      (v) => {
        kind = v
        render()
      },
      { id: 'kind' }
    ),
    filterList.length > 0 &&
    select(
      '关系类型',
      relation,
      [['', '全部关系'], ...filterList.map((k) => [k, names[k]])],
      (v) => {
        relation = v
        render()
      },
      { id: 'relation' }
    ),
    !all && !!selected?.links.length &&
    btn(
      '仅看直接关联',
      () => {
        near = !near
        render()
      },
      { id: 'near', 'aria-pressed': String(near) }
    ),
    graph.topics.some(([, keys]) => keys.length > 1) && (all || !!selected || showTags) &&
    btn(
      '共同标签',
      () => {
        showTags = !showTags
        if (!showTags && relation === 'tag') relation = ''
        render()
      },
      { id: 'tags', 'aria-pressed': String(showTags) }
    )
  )
  const search = h('input', {
    id: 'search', type: 'search', 'aria-label': '搜索全部节点',
    placeholder: '搜索全部节点、作者或标签', value: query,
    oninput: (e) => { query = e.target.value; resultLimit = 60; render() }
  })
  const blank = !all && !view.nodes.length && !relation
  const count = all
    ? `显示 ${view.nodes.length} / ${view.pool.length} 个节点`
    : view.hidden
      ? `另有 ${view.hidden} 个直接关联，可在详情中查看`
      : `${view.nodes.length} 个节点 · ${view.edges.length} 条连线`
  const plot = blank ? unlinked() : !view.nodes.length ? empty('此筛选下没有节点') :
    block('stack',
      canvas(view.nodes, view.edges, view.center, pick, names, kinds, !all),
      block('between', row(types.filter((k) => view.nodes.some((n) => n.kind === k)).map((k) => tone({ kind: k }))), meta(count)),
      showTags && meta('虚线表示共同标签，不计入证据或最短路径。' +
        (inferred().capped ? '关联较多，仅绘制前 1200 对。' : ''))
    )
  return block(
    'stack',
    block('map-grid map-tools', tools, search),
    blank && !target ? plot : block('map-grid', plot,
      target ? results(matches) : all ? results(view.pool) : detail(selected))
  )
}
function pathView() {
  const opts = graph.all.map((n) => [n.key, `${kinds[n.kind]} · ${n.title}`])
  const change = (start, end) => {
    from = start
    to = end
    route = undefined
    render()
  }
  return block(
    'panel',
    h('h2', null, '最短关联路径'),
    meta('沿项目关系和已确认的证据双向查找，箭头保留原始方向。'),
    block(
      'path-filters',
      select('起点', from, opts, (v) => change(v, to), { id: 'path-start' }),
      btn('⇄', () => change(to, from), { 'aria-label': '交换起点和终点' }),
      select('终点', to, opts, (v) => change(from, v), { id: 'path-end' }),
      btn(
        '查找路径',
        () => {
          route = shortest(graph, from, to)
          render()
        },
        { id: 'find-path', class: 'primary' }
      )
    ),
    h(
      'div',
      { id: 'path-result', class: 'stack' },
      route === undefined
        ? null
        : route === null
          ? empty('没有找到关联路径')
          : [
              meta(`${route.length - 1} 步 · ${route.length} 个节点`),
              route.map(({ key, edge, reverse }) =>
                block(
                  'stack',
                  edge &&
                    row(
                      txt(
                        'related ' + edge.type,
                        (edge.type === 'related_to' ? '↔ ' : reverse ? '← ' : '→ ') + linkTitle(edge)
                      ),
                      edge.excerpt && meta(shorten(edge.excerpt, 240))
                    ),
                  choice(nodeAt(key))
                )
              )
            ]
    )
  )
}
function report() {
  const g = graph
  const list = (title, items, label = (n) => mark(n.title)) =>
    [
      '## ' + title + '（' + items.length + '）',
      ...items.slice(0, 60).map((n) => '- ' + label(n)),
      ...(items.length > 60 ? ['- 仅列出前 60 项'] : [])
    ].join('\n')
  const sections = [
    '# 项目研究分析 · ' + new Date().toLocaleDateString('zh-CN'),
    `${g.all.length} 个节点，${g.edges.length} 条项目关系。支持 ${g.support} 条，反对 ${g.oppose} 条。未计入 ${g.drafts} 条草稿及 ${g.broken} 条缺失来源的证据。`,
    list('想法与证据', g.hypotheses, (n) => {
      const origins = n.links
        .filter((e) => e.evidenceId)
        .slice(0, 8)
        .map((e) => `  - ${linkTitle(e)} · ${mark(nodeAt(e.source).title)}`)
      return [mark(n.title) + `（支持 ${n.support}，反对 ${n.oppose}）`, ...origins].join('\n')
    }),
    list('待补充证据', g.gaps),
    list('证据有分歧', g.mixed),
    list('尚未关联', g.isolated),
    list('主题标签', g.topics, ([tag, ids]) => `${mark(tag)} · ${ids.length}`),
    list('文献年份', g.years, ([year, ids]) => `${year} · ${ids.length} 篇`)
  ]
  return sections.join('\n\n')
}
async function saveNote() {
  const bodyMd = report(),
    v = version
  if (reportNote?.bodyMd !== bodyMd) {
    const note = await rpc('notes.create', {
      projectId,
      title: '项目研究分析 · ' + new Date().toLocaleDateString('zh-CN'),
      kind: 'scratchpad',
      bodyMd,
      tags: ['研究分析']
    })
    if (v === version) reportNote = { id: note.id, bodyMd }
  }
  return '研究分析已写入项目笔记'
}
function distribution(title, entries) {
  const max = entries.reduce((v, item) => Math.max(v, item[1].length), 1)
  return block(
    'panel',
    h('h3', null, title),
    !entries.length
      ? empty('暂无数据')
      : block(
          'list',
          entries.map(([term, ids]) =>
            btn(
              [txt('ellipsis', term), h('progress', { max, value: ids.length }), meta(ids.length)],
              () => {
                query = term
                tab = 'map'
                center = ids[0]
                resultLimit = 60
                kind = relation = ''
                near = false
                render()
              },
              { class: 'bar', title: term }
            )
          )
        )
  )
}
function groupView(title, items, details) {
  return block(
    'panel',
    block('between', h('h3', null, title), pill(items.length)),
    items.length
      ? block(
          'list',
          items.map((n) => choice(n, details?.(n)))
        )
      : empty('暂无条目')
  )
}
function analysisView() {
  const g = graph
  const counts = (n) => `支持 ${n.support} · 反对 ${n.oppose}`
  const stats = [
    ['有证据的想法', `${g.hypotheses.length - g.gaps.length} / ${g.hypotheses.length}`],
    ['支持', g.support],
    ['反对', g.oppose],
    ['待确认', g.drafts]
  ]
  return block(
    'stack',
    block(
      'between',
      h('h2', null, '研究概览'),
      row(
        action(
          '复制 Markdown',
          async () => {
            await copy(report())
            return '已复制分析报告'
          },
          { id: 'copy' }
        ),
        action('生成笔记', saveNote, { id: 'to-note', class: 'primary' }),
        reportNote?.bodyMd === report() &&
          action('打开笔记', () => navigate(projectId, 'note', reportNote.id), { class: 'link' })
      )
    ),
    block(
      'stats',
      stats.map(([label, num]) => block('stat', meta(label), h('strong', null, num)))
    ),
    meta(`统计仅包含可追溯的已确认证据，已排除 ${g.broken} 条来源失效的证据。`),
    block(
      'analysis-grid',
      groupView('待补充证据', g.gaps),
      groupView('支持与反对并存', g.mixed, counts),
      groupView('想法与证据', g.hypotheses, counts),
      groupView('尚未关联', g.isolated),
      distribution('主题标签', g.topics),
      distribution('文献年份', g.years)
    )
  )
}
function render() {
  const top = block(
    'between',
    block(
      'row',
      h('h1', null, '知识图谱'),
      graph && graph.edges.length > 0 && meta(`${graph.hypotheses.length} 个想法 · ${graph.edges.length} 条关系`)
    ),
    row(
      graph &&
        action(
          '复制 JSON',
          async () => {
            const content = JSON.stringify(snapshot(graph, inferred()))
            if (JSON.stringify({ text: content }).length > 256 * 1024)
              throw Error('图谱超过单次复制上限，请改用研究分析报告。')
            await copy(content)
            return '已复制项目图谱 JSON'
          },
          { id: 'export-json' }
        ),
      projectId && btn('刷新', () => refresh(projectId), { id: 'refresh', disabled: busy })
    )
  )
  const nav = block(
    'tabs',
    [
      ['map', '关系图'],
      ['path', '路径查询'],
      ['analysis', '研究分析']
    ].map(([id, label]) =>
      btn(
        label,
        () => {
          tab = id
          notice = error = ''
          render()
        },
        { 'aria-pressed': String(id === tab), 'data-tab': id }
      )
    )
  )
  mount(
    block(
      'stack',
      top,
      graph && nav,
      error && block('error', error),
      notice && block('notice', notice),
      !projectId
        ? empty('请先打开项目')
        : !graph
          ? busy && empty('正在整理项目关系…')
          : !graph.all.length
            ? empty('项目中尚无文献、笔记、想法或实验。')
            : { map: mapView, path: pathView, analysis: analysisView }[tab]()
    )
  )
}
let received = false
bridge.onEvent(({ type, payload }) => {
  if (type === 'host.context' || type === 'project.changed') {
    received = true
    if (projectId !== payload.projectId) void refresh(payload.projectId)
    else render()
  }
})
mount(empty('正在连接项目…'))
ready()
  .then((ctx) => {
    if (!received) return refresh(ctx.activeProjectId)
  })
  .catch((e) => {
    if (!received) {
      error = message(e)
      render()
    }
  })
