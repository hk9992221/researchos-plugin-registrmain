const { btn, block, shorten } = window.tools
const svg = (tag, attrs = {}, label) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value))
  if (label !== undefined) el.textContent = label
  return el
}
function libraryIcon() {
  const icon = svg('svg', { width: 68, height: 60, viewBox: '0 0 68 60', 'aria-hidden': 'true' })
  for (const tilt of [-19, 19, 0]) {
    const sheet = svg('g', { transform: 'rotate(' + tilt + ' 34 49)' })
    sheet.append(
      svg('rect', { x: 17, y: 5, width: 34, height: 46, rx: 5, stroke: 'var(--accent)',
        fill: tilt ? 'var(--tint)' : 'var(--bg)', 'stroke-width': 1.5 }),
      svg('path', { d: 'M25 16H37 M25 24H43 M25 30H43 M25 36H35', stroke: 'var(--accent)',
        'stroke-width': 2, 'stroke-linecap': 'round', opacity: 0.8 })
    )
    icon.append(sheet)
  }
  return icon
}

// The focus stays in the middle. Put two-hop sources beside the node that cites them.
function focusLayout(nodes, edges) {
  const center = nodes[0].key
  const rest = nodes.slice(1).map((n) => n.key)
  const adjacent = edges.filter((e) => e.source !== center && e.target !== center)
  const slots = [[0, -189], [214, -146], [278, 0], [214, 146], [0, 189], [-214, 146], [-278, 0], [-214, -146]]
  const order = [
    [], [6], adjacent.length ? [7, 1] : [6, 2], [7, 1, 4], [7, 1, 3, 5],
    [7, 1, 3, 4, 5], [7, 1, 2, 3, 5, 6], [7, 0, 1, 2, 3, 5, 6], [7, 0, 1, 2, 3, 4, 5, 6]
  ][rest.length]
  const positions = new Map([[center, { x: 0, y: 0 }]])
  for (const index of order) {
    const last = [...positions.keys()].at(-1)
    const next = rest.findIndex((key) => adjacent.some((edge) =>
      (edge.source === key && edge.target === last) || (edge.target === key && edge.source === last)))
    const [key] = rest.splice(Math.max(0, next), 1)
    const [x, y] = slots[index]
    positions.set(key, { x, y })
  }
  return positions
}

function titleLines(title, width) {
  const chars = Array.from(title.replace(/\s+/g, ' ').trim())
  const size = (c) => /[MW@]/.test(c) ? 14 : /[ ilI.,]/.test(c) ? 4 : /[ -~–]/.test(c) ? 8 : 14
  function fit(start, room) {
    let i = start
    while (i < chars.length && room >= size(chars[i])) room -= size(chars[i++])
    return i
  }
  function boundary(start, end) {
    const word = /[a-zA-Z0-9–-]/
    let i = end
    while (i > start && word.test(chars[i - 1]) && word.test(chars[i] || '')) i--
    return i > start ? i : end
  }
  const cut = fit(0, width)
  if (cut === chars.length) return [chars.join('')]
  // Balance short Chinese titles. Keep words intact unless a single word is too wide.
  const first = chars.length <= 2 * cut && chars.every((c) => size(c) === 14)
    ? Math.ceil(chars.length / 2) : boundary(0, cut)
  const start = chars[first] === ' ' ? first + 1 : first
  const more = fit(start, width) < chars.length
  const end = more ? boundary(start, fit(start, width - 14)) : chars.length
  return [chars.slice(0, first).join('').trimEnd(), chars.slice(start, end).join('').trimEnd() + (more ? '…' : '')]
}
function drawCard(group, node, kinds, active) {
  const width = active ? 184 : 164
  const height = active ? 82 : 74
  const x = 14 - width / 2
  const lines = titleLines(node.title, width - 28)
  const subtitle = kinds[node.kind] + (node.kind === 'paper' && node.year ? ' · ' + node.year : '')
  group.append(
    svg('rect', { class: 'node-card', x: -width / 2, y: -height / 2, width, height, rx: 11 }),
    svg('circle', { class: 'core', cx: x + 4, cy: -18, r: 4 }),
    svg('text', { class: 'node-kind', x: x + 15, y: -14 }, subtitle)
  )
  lines.forEach((line, i) => group.append(
    svg('text', { class: 'node-title', x, y: lines.length === 1 ? 14 : 6 + i * 19 }, line)
  ))
}

// A deterministic layout keeps a project stable across refreshes. Only the visible slice is simulated.
function layout(nodes, edges) {
  const width = Math.max(660, Math.sqrt(nodes.length) * 182)
  const height = width * 0.72
  const positions = new Map(
    nodes.map((node, i) => {
      const angle = i * 2.4,
        radius = i ? Math.sqrt((i + 0.6) / nodes.length) * 0.46 : 0
      return [
        node.key,
        { x: width * (0.5 + Math.cos(angle) * radius), y: height * (0.5 + Math.sin(angle) * radius) }
      ]
    })
  )
  const list = [...positions.values()]
  for (let n = 0; n < 86; n++) {
    const heat = 1 - (0.9 * n) / 86
    for (const p of list) {
      p.fx = (width / 2 - p.x) * 0.022
      p.fy = (height / 2 - p.y) * 0.022
    }
    for (const edge of edges) {
      const a = positions.get(edge.source),
        b = positions.get(edge.target)
      const dx = b.x - a.x,
        dy = b.y - a.y
      const d = Math.hypot(dx, dy) || 0.1
      const k = ((d - 158) * 0.06) / d
      a.fx += dx * k
      b.fx -= dx * k
      a.fy += dy * k
      b.fy -= dy * k
    }
    for (let i = 0; i < list.length; i++) {
      const a = list[i]
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j],
          dx = b.x - a.x,
          dy = b.y - a.y
        const d = Math.hypot(dx, dy * 1.25) || 0.01
        const force = Math.min(18, 72000 / (d * d)) / d
        a.fx -= dx * force
        b.fx += dx * force
        a.fy -= dy * force
        b.fy += dy * force
        if (Math.abs(dx) < 149 && Math.abs(dy) < 78) {
          const amount = (78 - Math.abs(dy)) * 0.29 * (dy < 0 ? -1 : 1)
          a.fy -= amount
          b.fy += amount
        }
      }
    }
    for (const p of list) {
      p.x += Math.min(19, Math.max(-19, p.fx)) * heat
      p.y += Math.min(19, Math.max(-19, p.fy)) * heat
    }
  }
  return positions
}
function canvas(nodes, edges, focus, pick, names, kinds, focused) {
  const pos = focused ? focusLayout(nodes, edges) : layout(nodes, edges)
  const view = svg('svg', { class: focused ? 'canvas focused' : 'canvas', role: 'group', 'aria-label': '项目关系图' })
  const defs = svg('defs')
  const layers = svg('g')
  view.append(defs, layers)
  for (const type of new Set(edges.map((e) => e.type))) {
    const m = svg('marker', {
      id: 'arrow-' + type,
      viewBox: '0 0 8 8',
      refX: 7,
      refY: 4,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto'
    })
    m.append(svg('path', { d: 'M0 0 L8 4 L0 8 Z', class: 'arrow ' + type }))
    defs.append(m)
  }
  const byId = new Map(nodes.map((n) => [n.key, n]))
  const r = (key) => (key === focus ? 19 : Math.min(16, 9 + Math.sqrt(byId.get(key).links.length) * 2))
  const pairs = new Map()
  const lines = edges.map((edge) => {
    const { source, target, type } = edge
    const group = svg('g', { 'data-edge': type, class: `strand ${type}` })
    const line = svg(
      'path',
      type === 'tag' || type === 'related_to' ? {} : { 'marker-end': `url(#arrow-${type})` }
    )
    const text = names[type] + (edge.count > 1 ? ' × ' + edge.count : '')
    const caption = text + (edge.tags ? ' · ' + edge.tags.join(' / ') : '')
    group.append(svg('title', {}, `${byId.get(source).title} · ${caption} · ${byId.get(target).title}`), line)
    const label = svg('text', {}, text)
    if (edges.length <= 14 || source === focus || target === focus) group.append(label)
    layers.append(group)
    const key = JSON.stringify([source, target].sort())
    const index = pairs.get(key) || 0
    pairs.set(key, index + 1)
    const bend = (source < target ? 1 : -1) * (index % 2 ? 1 : -1) * Math.ceil(index / 2) * (focused ? 52 : 30)
    return () => {
      const a = pos.get(source),
        b = pos.get(target)
      const dx = b.x - a.x,
        dy = b.y - a.y,
        d = Math.hypot(dx, dy) || 1
      const x = (a.x + b.x) / 2 - (bend * dy) / d,
        y = (a.y + b.y) / 2 + (bend * dx) / d
      const inset = (p, key) => {
        const k = focused
          ? Math.min(1, (key === focus ? 96 : 86) / Math.abs(x - p.x), (key === focus ? 45 : 41) / Math.abs(y - p.y))
          : (r(key) + 4) / (Math.hypot(x - p.x, y - p.y) || 1)
        return { x: p.x + (x - p.x) * k, y: p.y + (y - p.y) * k }
      }
      const start = inset(a, source), end = inset(b, target)
      line.setAttribute('d', `M ${start.x} ${start.y} Q ${x} ${y} ${end.x} ${end.y}`)
      label.setAttribute('x', (start.x + end.x + 2 * x) / 4)
      label.setAttribute('y', (start.y + end.y + 2 * y) / 4 + (focused ? 4 : -4))
    }
  })
  const dots = nodes.map((node) => {
    const key = node.key,
      p = pos.get(key),
      radius = r(key)
    const group = svg('g', {
      'data-node': key,
      role: 'button',
      tabindex: 0,
      class: `dot ${node.kind}`,
      'aria-label': kinds[node.kind] + ' ' + node.title,
      'aria-pressed': key === focus
    })
    group.append(svg('title', {}, node.title))
    if (focused) drawCard(group, node, kinds, key === focus)
    else group.append(
      svg('circle', { class: 'halo', r: radius + 5 }),
      svg('circle', { class: 'core', r: radius }),
      svg('text', { class: 'letter', y: 4 }, kinds[node.kind].slice(0, 1)),
      svg('text', { class: 'caption', y: radius + 21 }, shorten(node.title, 15))
    )
    group.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        pick(key)
      }
    })
    group.addEventListener('click', () => {
      if (!moved) pick(key)
    })
    layers.append(group)
    return () => group.setAttribute('transform', `translate(${p.x} ${p.y})`)
  })
  const draw = () => {
    for (const update of [...lines, ...dots]) update()
  }
  let box,
    drag = null,
    moved = false
  const apply = () => view.setAttribute('viewBox', box.join(' '))
  const fit = () => {
    const xs = [...pos.values()].map((p) => p.x),
      ys = [...pos.values()].map((p) => p.y)
    const w = Math.max(focused ? 560 : 465, Math.max(...xs) - Math.min(...xs) + 216)
    const height = Math.max(focused ? 370 : 335, Math.max(...ys) - Math.min(...ys) + 144)
    box = [
      (Math.max(...xs) + Math.min(...xs) - w) / 2,
      (Math.max(...ys) + Math.min(...ys) - height) / 2 + 8,
      w,
      height
    ]
    apply()
  }
  const zoom = (factor) => {
    const [x, y, w, height] = box
    if (w * factor < 140 || w * factor > 5000) return
    box = [x + (w * (1 - factor)) / 2, y + (height * (1 - factor)) / 2, w * factor, height * factor]
    apply()
  }
  view.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      zoom(e.deltaY > 0 ? 1.12 : 1 / 1.12)
    },
    { passive: false }
  )
  view.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    moved = false
    const node = e.target.closest('[data-node]')
    const origin = node ? pos.get(node.dataset.node) : null
    const point = view.getScreenCTM()
    if (!point) return
    drag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      s: point.a,
      origin,
      base: origin ? [origin.x, origin.y] : box.slice(0, 2)
    }
    ;(node || view).setPointerCapture(e.pointerId)
  })
  view.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y
    if (!moved && Math.hypot(dx, dy) < 4) return
    moved = true
    const { s, origin, base } = drag
    if (origin) {
      origin.x = base[0] + dx / s
      origin.y = base[1] + dy / s
      draw()
    } else {
      box[0] = base[0] - dx / s
      box[1] = base[1] - dy / s
      apply()
    }
  })
  const stop = () => {
    drag = null
  }
  view.addEventListener('pointerup', stop)
  view.addEventListener('pointercancel', stop)
  draw()
  fit()
  return block(
    'plot',
    view,
    block(
      'zoom',
      btn('−', () => zoom(1.22), { 'aria-label': '缩小' }),
      btn('适应', fit),
      btn('＋', () => zoom(1 / 1.22), { 'aria-label': '放大' })
    )
  )
}
export { canvas, libraryIcon }
