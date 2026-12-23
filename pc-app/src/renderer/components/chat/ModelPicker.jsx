import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconCheck, IconChevronDown, IconCpu } from '../icons.jsx'

// Claude's models, for this button and for the list that "/model" opens. '' means no override: the .env CLAUDE_AGENT_MODEL, else Sonnet.
export const MODELS = [
  ['', 'Default (recommended)', 'CLAUDE_AGENT_MODEL from .env, else Sonnet'],
  ['opus', 'Opus 5.6', 'for hard tasks · uses the allowance faster'],
  ['sonnet', 'Sonnet 5.6', 'balanced, reliable with the browser and tools'],
  ['haiku', 'Haiku 5.5', 'fastest, for quick answers · weaker at using tools'],
  ['fable', 'Fable 5.2', 'most capable, slower · uses the allowance fastest'],
]
const claudeName = (id) => (id ? MODELS.find(([m]) => m === id)?.[1] || id : 'Claude')
const geminiName = (id) => id.replace(/^gemini-/, 'Gemini ').replace(/-/g, ' ')

/** What the button says for what is picked. */
export const pickedName = ({ brain, model, geminiModel }) =>
  brain === 'claude' ? claudeName(model) : brain === 'gemini' ? (geminiModel ? geminiName(geminiModel) : 'Gemini') : brain === 'azure' ? 'Azure' : 'Automatic'

// Who answers, picked with the mouse or the arrow keys. onPick gets { brain, model?, geminiModel? }: what is left out stays as it was.
// `host`: the form around the message box. The list hangs there, since glass inside the box's own glass can't blur what is behind it.
export default function ModelPicker({ agent, onPick, onSetup, host }) {
  const [open, setOpen] = useState(false)
  const [look, setLook] = useState(null) // main/agent/models.js
  const box = useRef(null) // the list
  const button = useRef(null)

  useEffect(() => {
    if (!open) return
    let here = true
    window.ghost.models.get().then((l) => here && setLook(l), () => {})
    const away = (e) => !box.current?.contains(e.target) && !button.current?.contains(e.target) && setOpen(false)
    document.addEventListener('pointerdown', away)
    ;(box.current?.querySelector('[aria-selected="true"]') || box.current?.querySelector('[role="option"]'))?.focus()
    return () => {
      here = false
      document.removeEventListener('pointerdown', away)
    }
  }, [open])

  const brain = agent.brain || 'auto'
  const close = () => {
    setOpen(false)
    button.current?.focus()
  }
  const row = (key, on, name, about, pick) => (
    <button
      type="button"
      role="option"
      key={key}
      aria-selected={on}
      className="cmd-item model-item"
      onClick={() => {
        close()
        pick()
      }}
    >
      <span className="model-text">
        <span className="model-name">{name}</span>
        {about && <span className="model-desc">{about}</span>}
      </span>
      {on && (
        <span className="model-current">
          <IconCheck size={15} strokeWidth={2.4} />
          current
        </span>
      )}
    </button>
  )
  const head = (title, note) => (
    <div className="model-head" key={title} role="presentation">
      <span className="model-head-title">{title}</span>
      {note && <span className="model-head-note">{note}</span>}
    </div>
  )
  const keys = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      return close()
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const all = [...box.current.querySelectorAll('[role="option"]')]
    all[(all.indexOf(document.activeElement) + step + all.length) % all.length]?.focus()
  }
  const gemini = look?.gemini
  const azure = look?.azure
  // One that was picked before stays in the list, also when Google no longer names it.
  const geminis = gemini?.ready ? [...(agent.geminiModel && !gemini.models.some((m) => m.id === agent.geminiModel) ? [{ id: agent.geminiModel, name: agent.geminiModel }] : []), ...gemini.models] : []
  const fixed = look && ['claude', 'gemini', 'azure'].includes(look.mode) ? look.mode : ''

  return (
    <div className="model-pick" onKeyDown={open ? keys : undefined}>
      {open && host.current && createPortal(
        <div className="cmd-menu lg-pop" data-lg="sheet" ref={box}>
          <div className="cmd-list model-menu" role="listbox" aria-label="Choose who answers">
            {row('auto', brain === 'auto', 'Automatic', fixed ? `Always ${fixed}, as GHOST_BRAIN_MODE in .env says` : `Gemini for quick asks, ${claudeName(agent.model)} for the rest`, () => onPick({ brain: 'auto' }))}
            {head('Claude', 'your Claude login')}
            {MODELS.slice(1).map(([id, name, about]) => row(id, brain === 'claude' && agent.model === id, name, about, () => onPick({ brain: 'claude', model: id })))}
            {/* a model typed after /model */}
            {brain === 'claude' && !MODELS.slice(1).some(([id]) => id === agent.model) && row('other', true, agent.model || 'Default', agent.model ? '' : MODELS[0][2], () => {})}
            {head('Gemini', gemini?.ready ? 'your Gemini key' : '')}
            {!look && <div className="model-wait" role="status">Looking…</div>}
            {gemini?.error && <div className="model-wait">These are the usual ones. {gemini.error}</div>}
            {gemini?.ready && row('gemini', brain === 'gemini' && !agent.geminiModel, 'Default', gemini.first, () => onPick({ brain: 'gemini', geminiModel: undefined }))}
            {geminis.map((m) => row(`g-${m.id}`, brain === 'gemini' && agent.geminiModel === m.id, m.name, m.name === m.id ? '' : m.id, () => onPick({ brain: 'gemini', geminiModel: m.id })))}
            {gemini && !gemini.ready && <div className="model-wait">Add GEMINI_API_KEY to .env to use it.</div>}
            {head('Azure', azure?.ready ? 'billed by Azure' : '')}
            {azure?.ready && row('azure', brain === 'azure', azure.deployment, 'your own deployment', () => onPick({ brain: 'azure' }))}
            {azure && !azure.ready && row('azure-setup', false, 'Set up Azure…', 'your own Azure OpenAI deployment', onSetup)}
          </div>
        </div>,
        host.current
      )}
      <button
        type="button"
        ref={button}
        className="btn btn-model"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Who answers: ${pickedName(agent)}`}
        title="Choose which AI model answers"
        onClick={() => setOpen((o) => !o)}
      >
        <IconCpu size={16} />
        <span className="btn-model-name">{pickedName(agent)}</span>
        <IconChevronDown size={14} />
      </button>
    </div>
  )
}
