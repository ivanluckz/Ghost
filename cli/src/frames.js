// The Studio socket protocol, shared by the CLI and its tests: newline-delimited JSON frames.
// Client → server: hello, ask, answer, stop, open, browse, status, layout. Server → client: ready,
// event (an agent event with `kind`), result, error. Kept in one place so a drift is a test failure.

export const PROTOCOL = 1

export const CLIENT_FRAMES = ['hello', 'ask', 'answer', 'stop', 'open', 'browse', 'status', 'layout']
export const SERVER_FRAMES = ['ready', 'event', 'result', 'error']

let seq = 0
export const nextId = () => `c${++seq}-${Date.now().toString(36)}`

/** Splits a stream of bytes into complete JSON frames; keeps the partial tail for the next chunk. */
export function framer(onFrame) {
  let buf = ''
  return (chunk) => {
    buf += String(chunk)
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      let f
      try { f = JSON.parse(line) } catch { continue }
      if (f && typeof f.type === 'string') onFrame(f)
    }
  }
}

export const encode = (frame) => JSON.stringify(frame) + '\n'

/** One line per agent event for the terminal: text streams inline, tools and approvals get a marker. */
export function describeEvent(ev) {
  switch (ev.kind) {
    case 'text': return { inline: ev.text }
    case 'tool_start': return { line: `  ▸ ${ev.name}${summarize(ev.input)}` }
    case 'tool_end': return ev.isError ? { line: `  ✗ ${ev.id} failed${ev.preview ? `: ${ev.preview.split('\n')[0]}` : ''}` } : null
    case 'approval': return { approval: ev }
    case 'result': return { line: `\n— ${ev.stopped ? 'stopped' : 'done'} · ${ev.turns} turn${ev.turns === 1 ? '' : 's'}${ev.cost == null ? '' : ` · $${Number(ev.cost).toFixed(3)}`}` }
    case 'error': return { line: `\n⚠ ${ev.message}` }
    case 'injection': return { line: `  ⚠ a page (${ev.source}) tried to instruct the agent: ${(ev.kinds || []).join(', ')}` }
    default: return null
  }
}

function summarize(input) {
  if (!input || typeof input !== 'object') return ''
  const v = input.file_path ?? input.path ?? input.command ?? input.url ?? input.pattern ?? input.query ?? input.mode ?? ''
  const s = String(v).replace(/^\/home\/[^/]+\//, '~/')
  return s ? ` ${s.length > 90 ? s.slice(0, 88) + '…' : s}` : ''
}
