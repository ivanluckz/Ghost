import { useId } from 'react'

// The Ghost-Prime mark (Brand board): a ghost with a knife-cut hem and two slanted prime-mark eyes.
// The same glyph is the logo and the agent, so its state classes come from the kit
// (styles/kit/ghost-prime.css): idle floats, working shivers with glowing eyes, thinking scans,
// waiting floats faster, paused goes grey with half-shut eyes. Reduced motion stills all of it, and at
// rest idle stands still (the end of styles/shell.css says why).
//
//   <GhostMark size={22} state="working" />          flat crimson, for small sizes
//   <GhostMark size={96} glass state="idle" />        smoked-glass gradient + specular, for heroes
//   orbit={busy}                                      a wrapper with the kit's spinning "I'm here"
//                                                     ring, shown while true (omit for a bare mark)
const BODY = 'M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z'
const EYES = 'M10 18H13L15 11H12ZM17 18H20L22 11H19Z'

export default function GhostMark({ size = 20, state = '', glass = false, orbit, className = '' }) {
  const gid = useId().replace(/:/g, '')
  const cls = ['gp-mark', glass && 'hot', state && `is-${state}`, className].filter(Boolean).join(' ')
  const svg = (
    <svg className={cls} viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" focusable="false">
      {glass && (
        <defs>
          <linearGradient id={`gpb${gid}`} x1="0" y1="0" x2="0" y2="1">
            <stop className="s1" offset="0" />
            <stop className="s2" offset=".38" />
            <stop className="s3" offset=".78" />
            <stop className="s4" offset="1" />
          </linearGradient>
        </defs>
      )}
      {glass ? <path d={BODY} fill={`url(#gpb${gid})`} /> : <path className="gp-mark-body" d={BODY} />}
      {glass && <path className="gp-mark-spec" d="M9.2 9.6C10.5 6.7 13 5 16 5" />}
      <path className="gp-mark-eyes" d={EYES} />
    </svg>
  )
  if (orbit === undefined) return svg
  return (
    <span className="mark-wrap" style={{ width: size + 10, height: size + 10 }}>
      <span className={`gp-orbit${orbit ? ' on' : ''}`} aria-hidden="true" />
      {svg}
    </span>
  )
}
