// The kit's icon set (Icons board) and the ghost mark, built as real SVG nodes (no innerHTML).
// Each icon is a list of [tag, attrs] shapes on a 24-unit grid; class "f" means filled.
const SVG = 'http://www.w3.org/2000/svg'

const P = (d) => ['path', { d }]
export const ICONS = {
  done: [P('M5 12.5l4.5 4.5L19 7.5')],
  close: [P('M6.5 6.5l11 11M17.5 6.5l-11 11')],
  send: [P('M12 19V5M6 11l6-6 6 6')],
  stopAgent: [['rect', { class: 'f', x: 7, y: 7, width: 10, height: 10, rx: 2.5 }]],
  takeOver: [P('M8 13V6.5a1.5 1.5 0 0 1 3 0V12M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V5.5a1.5 1.5 0 0 1 3 0V12M17 9.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7l-2.7-3.6a1.6 1.6 0 0 1 2.5-2L8 14')],
  resume: [['path', { class: 'f', d: 'M8 5.8v12.4a.8.8 0 0 0 1.2.7l10-6.2a.8.8 0 0 0 0-1.4l-10-6.2A.8.8 0 0 0 8 5.8z' }]],
  approval: [P('M12 3.2l7.5 2.9v5.6c0 4.4-3.1 8.2-7.5 9.4-4.4-1.2-7.5-5-7.5-9.4V6.1z'), P('M12 8.2v4.6'), P('M12 16.1v.01')],
  shieldOk: [P('M12 3.2l7.5 2.9v5.6c0 4.4-3.1 8.2-7.5 9.4-4.4-1.2-7.5-5-7.5-9.4V6.1z'), P('M9 12l2 2 4-4')],
  input: [['circle', { cx: 8, cy: 15, r: 4 }], P('M10.9 12.1L19.5 3.5M16 7l2.5 2.5M13.8 9.2l1.8 1.8')],
  secure: [['rect', { x: 5, y: 10.5, width: 14, height: 10, rx: 2.5 }], P('M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5')],
  error: [P('M12 4.2L21 19.5H3z'), P('M12 10v4.2M12 17v.01')],
  enter: [P('M19 5v6a3 3 0 0 1-3 3H6M10 10l-4 4 4 4')],
  chev: [P('M9 6l6 6-6 6')],
  sidebar: [['rect', { x: 3.5, y: 4.5, width: 17, height: 15, rx: 3 }], P('M14.5 4.5v15')],
  globe: [['circle', { cx: 12, cy: 12, r: 8.5 }], P('M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5s1.1-6.1 3.5-8.5z')]
}

export function icon(name, cls = '') {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('class', `gp-i${cls ? ' ' + cls : ''}`)
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  for (const [tag, attrs] of ICONS[name] || []) {
    const el = document.createElementNS(SVG, tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    svg.appendChild(el)
  }
  return svg
}

const BODY = 'M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z'
const EYES = 'M10 18H13L15 11H12ZM17 18H20L22 11H19Z'
export function mark(cls = '') {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('class', `gp-mark${cls ? ' ' + cls : ''}`)
  svg.setAttribute('viewBox', '0 0 32 32')
  svg.setAttribute('aria-hidden', 'true')
  for (const [c, d] of [['gp-mark-body', BODY], ['gp-mark-eyes', EYES]]) {
    const p = document.createElementNS(SVG, 'path')
    p.setAttribute('class', c)
    p.setAttribute('d', d)
    svg.appendChild(p)
  }
  return svg
}

// A small element helper: h('div', { class: 'x', text: 'hi' }, child, …)
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'text') el.textContent = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c)
  return el
}
