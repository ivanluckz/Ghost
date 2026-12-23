import { useEffect, useRef, useState } from 'react'
import { applyAccent, resetAccent, getSavedHue, accentFor, DEFAULT_HUE, getThemePref, setThemePref, resolvedTheme, onThemeChange, getGlassPref, setGlassPref } from '../theme.js'
import { IconMonitor, IconMoon, IconSun } from './icons.jsx'

// A few one-tap accent presets (hue degrees) alongside the free hue slider.
const HUE_SWATCHES = [352, 24, 45, 150, 175, 205, 265, 320]

// Turn a browser keydown into an Electron accelerator (e.g. "CommandOrControl+Shift+G").
function normalizeKey(e) {
  const k = e.key
  if (['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph'].includes(k)) return null // bare modifier
  if (k === ' ' || e.code === 'Space') return 'Space'
  if (/^Arrow/.test(k)) return k.replace('Arrow', '') // Up/Down/Left/Right
  if (/^F\d{1,2}$/.test(k)) return k // F1–F24
  if (k.length === 1) return k.toUpperCase() // letters, digits, symbols
  const named = { Escape: 'Esc', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown' }
  return named[k] || null
}

function eventToAccelerator(e) {
  const mods = []
  if (e.ctrlKey) mods.push('CommandOrControl')
  if (e.metaKey) mods.push('Super')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  const key = normalizeKey(e)
  return { mods, key, accelerator: key ? [...mods, key].join('+') : null }
}

// Human-friendly rendering of an accelerator for the chip.
function prettyAccel(acc) {
  if (!acc) return '—'
  return acc
    .split('+')
    .map((p) => (p === 'CommandOrControl' ? 'Ctrl' : p))
    .join(' + ')
}

// The sheet of glass Settings lives on. The glass itself stays put and the part below the title
// scrolls: a piece that scrolled itself would carry its lit rim away with the rows.
function Sheet({ innerRef, onClose, children }) {
  return (
    <div className="set-sheet lg-pop" data-lg="sheet" ref={innerRef} role="dialog" aria-label="Settings">
      <div className="set-head">
        <span>Settings</span>
        <button className="set-close" onClick={onClose} aria-label="Close settings">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
            <path d="m4 4 8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <div className="settings-pop">{children}</div>
    </div>
  )
}

// What each quality of glass means, in one line.
const GLASS_NOTE = {
  full: 'The edges bend and split what is behind them, and the middle is frosted.',
  frosted: 'Frosted only: lighter work for modest graphics.',
  solid: 'No see-through at all.'
}

// Settings popover: the three "Claude-for-Chrome parity" controls in one place so the topbar stays
// clean — which tab Ghost drives, whether the chat mirrors into Chrome's side panel, and per-site
// access. Tab target and site policy live in the main process; we load + save them here. The
// mirror toggle is lifted to Main (it drives the push), so it comes in as a prop.
export default function SettingsPanel({ onClose, mirror, onMirrorChange, onChatsCleared }) {
  const [target, setTarget] = useState('active')

  const [policy, setPolicy] = useState({ mode: 'open', allow: [], block: [] })
  const [allowInput, setAllowInput] = useState('')
  const [blockInput, setBlockInput] = useState('')
  const [hotkey, setHotkey] = useState('')
  const [hkDefault, setHkDefault] = useState('')
  const [recording, setRecording] = useState(false)
  const [pending, setPending] = useState('')
  const [hkError, setHkError] = useState('')
  const [discord, setDiscord] = useState(null) // { enabled, tokenSet, allowed, online, user } (Control from Discord)
  useEffect(() => {
    let alive = true
    const load = () => window.ghost.discord?.get().then((d) => alive && setDiscord(d)).catch(() => {})
    load()
    const t = setInterval(load, 4000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])
  const [memCount, setMemCount] = useState(null)
  const [confirm, setConfirm] = useState('') // '' | 'chats' | 'memory' — two-step danger confirm
  const [hue, setHue] = useState(getSavedHue() ?? DEFAULT_HUE)
  const [themePref, setThemePrefState] = useState(getThemePref())
  const [shown, setShown] = useState(resolvedTheme())
  useEffect(() => onThemeChange(setShown), [])
  // What he chose, and what is really drawn: 'auto' may step down when this computer can't keep up.
  const [glassPref, setGlassPrefState] = useState(getGlassPref())
  const [glassTier, setGlassTier] = useState(window.GpGlass.tier)
  useEffect(() => {
    const drawn = (e) => setGlassTier(e.detail.tier)
    document.addEventListener('gp-glass', drawn)
    return () => document.removeEventListener('gp-glass', drawn)
  }, [])
  const [memList, setMemList] = useState(null) // null = not loaded; [] = loaded, empty
  const ref = useRef(null)

  function changeHue(h) {
    setHue(h)
    applyAccent(h)
  }
  function resetHue() {
    resetAccent()
    setHue(DEFAULT_HUE)
  }

  function loadMemories() {
    window.ghost
      .allMemories?.()
      .then((rows) => setMemList(rows || []))
      .catch(() => setMemList([]))
  }
  function deleteOneMemory(id) {
    window.ghost.deleteMemory?.(id).then(() => {
      setMemList((prev) => (prev || []).filter((m) => m.id !== id))
      setMemCount((c) => (c == null ? c : Math.max(0, c - 1)))
    })
  }

  useEffect(() => {
    window.ghost.browserTarget?.get().then(setTarget).catch(() => {})
    window.ghost.sites?.get().then(setPolicy).catch(() => {})
    window.ghost.memoryCount?.().then(setMemCount).catch(() => {})
    window.ghost.hotkey
      ?.get()
      .then((h) => {
        if (!h) return
        setHotkey(h.accelerator || '')
        setHkDefault(h.default || '')
      })
      .catch(() => {})
  }, [])

  // While recording, capture the next chord and register it live. Capture-phase + stopPropagation
  // keeps Escape (cancel) from bubbling to the panel's close handler.
  useEffect(() => {
    if (!recording) return
    const onKey = (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setRecording(false)
        setPending('')
        setHkError('')
        return
      }
      const { mods, key, accelerator } = eventToAccelerator(e)
      if (!key) {
        setPending(mods.map((m) => (m === 'CommandOrControl' ? 'Ctrl' : m)).join(' + ') + (mods.length ? ' + …' : '…'))
        return
      }
      if (!mods.length) {
        setHkError('Add a modifier — Ctrl, Alt, or Super — so it won’t fire while you type.')
        setPending(prettyAccel(accelerator))
        return
      }
      setRecording(false)
      setPending('')
      setHkError('')
      window.ghost.hotkey
        ?.set(accelerator)
        .then((res) => {
          if (res?.ok) {
            setHotkey(res.accelerator)
          } else {
            setHotkey(res?.accelerator || hotkey)
            setHkError(res?.error ? `Couldn’t use that one (${res.error}). Try another.` : 'Couldn’t use that combo. Try another.')
          }
        })
        .catch(() => setHkError('Could not save the shortcut.'))
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording, hotkey])

  function resetHotkey() {
    if (!hkDefault) return
    window.ghost.hotkey
      ?.set(hkDefault)
      .then((res) => {
        setHotkey(res?.accelerator || hkDefault)
        setHkError('')
      })
      .catch(() => {})
  }

  // Two-step confirm for destructive actions: first click arms, second (within 3s) fires.
  function danger(key, fn) {
    if (confirm === key) {
      setConfirm('')
      fn()
    } else {
      setConfirm(key)
      setTimeout(() => setConfirm((c) => (c === key ? '' : c)), 3000)
    }
  }

  function doClearChats() {
    onChatsCleared?.() // Main wipes the DB chats, resets the visible chat, refreshes the list
    onClose()
  }

  function doClearMemory() {
    window.ghost.clearMemory?.().then(() => setMemCount(0)).catch(() => {})
  }

  // Close on outside-click or Escape.
  useEffect(() => {
    const onDown = (e) => {
      if (!ref.current || ref.current.contains(e.target)) return
      // The ⚙ gear is a toggle; let its click close us instead of close-here-then-reopen-there. And an answer to an
      // "Are you sure?" card is no click on the page behind: a key half typed in here would be gone.
      if (e.target.closest?.('button[aria-label="Settings"], .confirm-scrim')) return
      onClose()
    }
    const onKey = (e) => e.key === 'Escape' && onClose()
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  function changeTarget(t) {
    setTarget(t)
    window.ghost.browserTarget?.set(t).catch(() => {})
  }

  function savePolicy(next) {
    setPolicy(next)
    window.ghost.sites?.set(next).then(setPolicy).catch(() => {})
  }

  const clean = (d) =>
    d.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '')

  function addDomain(list) {
    const input = list === 'allow' ? allowInput : blockInput
    const d = clean(input)
    if (!d) return
    savePolicy({ ...policy, [list]: [...new Set([...(policy[list] || []), d])] })
    list === 'allow' ? setAllowInput('') : setBlockInput('')
  }

  function removeDomain(list, d) {
    savePolicy({ ...policy, [list]: (policy[list] || []).filter((x) => x !== d) })
  }

  // Plain render function, not a component: declaring a component inside the render body gives it a
  // new identity every render, which remounts the <input> (and drops focus) on every keystroke.
  const renderDomainList = (list, value, onValue) => (
    <div className="set-domains">
      <div className="set-chips">
        {(policy[list] || []).length === 0 && <span className="set-empty">none</span>}
        {(policy[list] || []).map((d) => (
          <span className="set-chip" key={d}>
            {d}
            <button onClick={() => removeDomain(list, d)} aria-label={`Remove ${d}`}>
              ×
            </button>
          </span>
        ))}
      </div>
      <div className="set-add">
        <input
          value={value}
          onChange={(e) => onValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addDomain(list))}
          placeholder={list === 'allow' ? 'allow a domain, e.g. github.com' : 'block a domain, e.g. mybank.com'}
        />
        <button onClick={() => addDomain(list)}>Add</button>
      </div>
    </div>
  )

  return (
    <Sheet innerRef={ref} onClose={onClose}>
      <section className="set-section">
        <div className="set-title">Browser acts on</div>
        <div className="set-seg lg-seg">
          <button className={target !== 'active' ? 'on' : ''} aria-pressed={target !== 'active'} onClick={() => changeTarget('group')}>
            Its own tab
          </button>
          <button className={target === 'active' ? 'on' : ''} aria-pressed={target === 'active'} onClick={() => changeTarget('active')}>
            The tab I'm on
          </button>
        </div>
        <p className="set-note">
          {target === 'active'
            ? 'Ghost drives whatever tab you’re looking at, and automatically sees it when you ask about “this page” — like Claude for Chrome.'
            : 'Ghost works in its own “Ghost-Prime” tab group, never touching your current tab.'}
        </p>
      </section>

      <section className="set-section">
        <label className="set-row">
          <span>
            <div className="set-title">Mirror chat to Chrome</div>
            <p className="set-note">Show this conversation in Chrome’s side panel (click the Ghost icon in Chrome).</p>
          </span>
          <input type="checkbox" className="set-switch" checked={!!mirror} onChange={(e) => onMirrorChange(e.target.checked)} />
        </label>
      </section>

      {discord && (
        <section className="set-section">
          <label className="set-row">
            <span>
              <div className="set-title">Control from Discord</div>
              <p className="set-note">
                Message your Discord bot and Ghost-Prime does it on this PC; confirmations come to Discord as Approve / Decline
                buttons. While this app is closed, the Ghost-Prime Browser can run the bot (turn it on at ghost://discord there).
              </p>
            </span>
            <input
              type="checkbox"
              className="set-switch"
              checked={!!discord.enabled}
              onChange={(e) => window.ghost.discord.set(e.target.checked).then(setDiscord)}
            />
          </label>
          <p className="set-note">
            {!discord.tokenSet
              ? 'Needs DISCORD_BOT_TOKEN in pc-app/.env.'
              : !discord.allowed
                ? 'Needs your Discord user id in DISCORD_ALLOWED_USER_IDS (pc-app/.env), so only you can use it.'
                : discord.online
                  ? `Online as ${discord.user}.`
                  : discord.enabled
                    ? 'Connecting…'
                    : 'Off.'}
          </p>
        </section>
      )}

      <AzureSettings />

      <section className="set-section">
        <div className="set-title">Appearance</div>
        <div className="set-seg lg-seg" role="group" aria-label="Theme">
          {[
            ['system', 'System', IconMonitor],
            ['night', 'Night', IconMoon],
            ['day', 'Day', IconSun]
          ].map(([id, label, Icon]) => (
            <button
              key={id}
              className={themePref === id ? 'on' : ''}
              aria-pressed={themePref === id}
              onClick={() => setThemePrefState(setThemePref(id))}
            >
              {themePref !== id && <Icon size={15} />}
              {label}
            </button>
          ))}
        </div>
        <p className="set-note">
          {themePref === 'system'
            ? `Follows your computer's light or dark setting (${shown === 'day' ? 'Day' : 'Night'} right now).`
            : themePref === 'day'
              ? 'Day: pale smoked glass, for bright rooms.'
              : 'Night: black glass with crimson, the default.'}
        </p>
        <div className="set-sub">Liquid glass</div>
        <div className="set-seg lg-seg" role="group" aria-label="Liquid glass">
          {[
            ['auto', 'Auto'],
            ['full', 'Full'],
            ['frosted', 'Frosted'],
            ['solid', 'Off']
          ].map(([id, label]) => (
            <button key={id} className={glassPref === id ? 'on' : ''} aria-pressed={glassPref === id} onClick={() => setGlassPrefState(setGlassPref(id))}>
              {label}
            </button>
          ))}
        </div>
        <p className="set-note">
          {glassPref === 'auto' ? `Draws what this computer keeps smooth. Right now: ${glassTier === 'solid' ? 'off' : glassTier}. ` : ''}
          {glassPref !== 'auto' && glassTier !== glassPref ? 'Your computer asks for less transparency or more contrast, so it stays off.' : GLASS_NOTE[glassTier]}
        </p>
      </section>

      <section className="set-section">
        <div className="set-title">Accent colour</div>
        <p className="set-note">Recolour the crimson accent. Everything follows at once.</p>
        <div className="set-swatches">
          {HUE_SWATCHES.map((h) => (
            <button
              key={h}
              className={`set-swatch${Math.round(hue) === h ? ' on' : ''}`}
              style={{ background: accentFor(h) }}
              onClick={() => changeHue(h)}
              aria-label={`Accent hue ${h}`}
            />
          ))}
        </div>
        <input
          type="range"
          min="0"
          max="359"
          value={Math.round(hue)}
          className="set-hue"
          onChange={(e) => changeHue(Number(e.target.value))}
          style={{ accentColor: accentFor(hue) }}
        />
        <div className="set-hotkey" style={{ marginTop: 6 }}>
          <kbd className="hk-combo" style={{ color: accentFor(hue) }}>
            hue {Math.round(hue)}°
          </kbd>
          <button onClick={resetHue}>Reset</button>
        </div>
      </section>

      <section className="set-section">
        <div className="set-title">Wake-up shortcut</div>
        <p className="set-note">Press this from anywhere to summon Ghost-Prime and jump straight to the input.</p>
        <div className="set-hotkey">
          <kbd className="hk-combo">{recording ? pending || 'Press keys…' : prettyAccel(hotkey)}</kbd>
          <button
            className={recording ? 'on' : ''}
            onClick={() => {
              setHkError('')
              setPending('')
              setRecording((r) => !r)
            }}
          >
            {recording ? 'Cancel' : 'Record'}
          </button>
          {!recording && hkDefault && hotkey !== hkDefault && <button onClick={resetHotkey}>Reset</button>}
        </div>
        {hkError && <p className="set-note set-warn">{hkError}</p>}
      </section>

      <PhonePairing />

      <section className="set-section">
        <div className="set-title">Site access</div>
        <div className="set-seg lg-seg">
          <button className={policy.mode !== 'strict' ? 'on' : ''} aria-pressed={policy.mode !== 'strict'} onClick={() => savePolicy({ ...policy, mode: 'open' })}>
            Open
          </button>
          <button className={policy.mode === 'strict' ? 'on' : ''} aria-pressed={policy.mode === 'strict'} onClick={() => savePolicy({ ...policy, mode: 'strict' })}>
            Strict
          </button>
        </div>
        <p className="set-note">
          {policy.mode === 'strict'
            ? 'Ghost may only act on allow-listed sites (and never blocked ones).'
            : 'Ghost may act anywhere except blocked sites.'}
        </p>
        {policy.mode === 'strict' && (
          <>
            <div className="set-sub">Allowed sites</div>
            {renderDomainList('allow', allowInput, setAllowInput)}
          </>
        )}
        <div className="set-sub">Blocked sites</div>
        {renderDomainList('block', blockInput, setBlockInput)}
      </section>

      <section className="set-section">
        <div className="set-title">Memory{memCount ? ` (${memCount})` : ''}</div>
        <p className="set-note">Everything Ghost has remembered about you across chats. Delete anything you don’t want kept.</p>
        {memList === null ? (
          <button className="set-btn" onClick={loadMemories}>
            Show what Ghost remembers
          </button>
        ) : memList.length === 0 ? (
          <p className="set-empty">Nothing remembered yet.</p>
        ) : (
          <div className="set-memlist">
            {memList.map((m) => (
              <div className="set-memrow" key={m.id}>
                <span className="set-memtype">{m.type}</span>
                <span className="set-memtext">{m.content}</span>
                <button className="set-memdel" onClick={() => deleteOneMemory(m.id)} aria-label="Delete this memory">
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="set-section set-danger">
        <div className="set-title">Reset</div>
        <p className="set-note">Permanent — these can’t be undone.</p>
        <div className="set-danger-row">
          <button
            className={`set-danger-btn${confirm === 'chats' ? ' armed' : ''}`}
            onClick={() => danger('chats', doClearChats)}
            title="Delete every saved chat and start fresh"
          >
            {confirm === 'chats' ? 'Click again to delete all chats' : 'Delete all chats'}
          </button>
          <button
            className={`set-danger-btn${confirm === 'memory' ? ' armed' : ''}`}
            onClick={() => danger('memory', doClearMemory)}
            title="Erase everything Ghost has remembered across sessions"
          >
            {confirm === 'memory'
              ? 'Click again to erase memory'
              : `Delete all memory${memCount ? ` (${memCount})` : ''}`}
          </button>
        </div>
      </section>
    </Sheet>
  )
}

// One browser task takes a few hundred thousand tokens: every step sends the whole conversation again.
const LIMITS = [1, 2, 5, 10, 20, 50].map((n) => n * 1_000_000)

// The user's own Azure: a deployment that answers (billed by Azure) and a voice (free up to a monthly amount), each with
// its own key. The main process tests what is typed before it saves it, and never sends a key back (agent/azure-settings.js).
function AzureSettings() {
  const [az, setAz] = useState(null)
  const [form, setForm] = useState({}) // what is in the fields: { address, key, deployment, region, voiceKey, voice }
  const [trust, setTrust] = useState({ host: '', ok: false }) // an address that isn't Microsoft's, and whether to use it anyway
  const [busy, setBusy] = useState('') // '' | 'chat' | 'voice'
  const [said, setSaid] = useState({}) // 'chat' / 'voice' -> { text, bad }: what came of the last click

  const saved = {
    chat: (a) => ({ address: a.address, deployment: a.deployment, key: '' }),
    voice: (a) => ({ region: a.voice.region, voice: a.voice.voice, voiceKey: '' })
  }
  useEffect(() => {
    window.ghost.azure
      ?.get()
      .then((a) => {
        setAz(a)
        setForm({ ...saved.chat(a), ...saved.voice(a) })
      })
      .catch(() => {})
  }, [])
  if (!az) return null

  const show = (part, a, text, bad = false) => {
    setAz(a)
    setSaid((s) => ({ ...s, [part]: { text, bad } }))
    if (!bad) setForm((f) => ({ ...f, ...saved[part](a) })) // what was typed stays when it has to be corrected
  }
  async function save(part, input) {
    if (busy) return
    setBusy(part)
    setSaid((s) => ({ ...s, [part]: { text: 'Testing…' } }))
    const a = await window.ghost.azure.set({ [part]: input }).catch(() => ({ ...az, error: "That couldn't be saved. Try again." }))
    setBusy('')
    if (part === 'chat' && (a.unknownHost || !a.error)) setTrust({ host: a.unknownHost || '', ok: false })
    if (a.error) show(part, a, a.error, true)
    else show(part, a, a.note ? `Saved. ${a.note}` : part === 'chat' ? 'It works. Type /brain azure in the chat to use it.' : 'It works. Azure is now the voice.')
  }
  async function remove(part) {
    if (busy) return
    const a = await window.ghost.azure.remove(part).catch(() => null)
    if (!a) return show(part, az, "That couldn't be removed. Try again.", true)
    show(part, a, (part === 'chat' ? a : a.voice).source ? 'Removed. The one in pc-app/.env counts again.' : 'Removed.')
  }

  async function limit(tokens) {
    const a = await window.ghost.azure.set({ limit: tokens }).catch(() => null)
    if (!a) return setSaid((s) => ({ ...s, limit: { text: "That couldn't be saved. Try again.", bad: true } }))
    setAz(a)
    setSaid((s) => ({ ...s, limit: { text: '' } }))
  }

  // Before anything is clicked: how things stand.
  const status = {
    chat: az.source && (az.problem ? { text: az.problem, bad: true } : { text: `Ready${az.source === 'env' ? ', from pc-app/.env' : ''}. Type /brain azure in the chat to use it.` }),
    voice:
      az.voice.source &&
      (az.voice.problem
        ? { text: az.voice.problem, bad: true }
        : { text: az.voice.inUse ? `Azure is the voice${az.voice.source === 'env' ? ', from pc-app/.env' : ''}.` : 'Found in pc-app/.env, but not in use. Save it to use it.' }),
    limit: {
      text: !az.used.limit
        ? 'Azure itself only warns you when a budget is used up. It goes on answering, and billing.'
        : az.used.tokens < az.used.limit
          ? 'Then Azure stops answering here until the next month, also in the middle of a task.'
          : `Reached: Azure doesn't answer here any more in ${az.used.month}, unless you raise it.`,
      bad: az.used.limit > 0 && az.used.tokens >= az.used.limit
    }
  }
  const line = (part) => {
    const { text, bad } = said[part]?.text ? said[part] : status[part] || {}
    return (
      <p className={`set-note ${bad ? 'set-warn' : ''}`} role="status">
        {text}
      </p>
    )
  }
  // A plain render function, like renderDomainList: a component made in here would lose focus on every keystroke.
  const field = (name, label, props) => (
    <>
      <p className="set-note">
        <label htmlFor={`az-${name}`}>{label}</label>
      </p>
      <div className="set-pair-row">
        <input
          id={`az-${name}`}
          className="set-pair-host"
          value={form[name] || ''}
          onChange={(e) => setForm((f) => ({ ...f, [name]: e.target.value }))}
          spellCheck={false}
          autoComplete="off"
          {...props}
        />
      </div>
    </>
  )
  // aria-disabled, because a button that is really disabled loses the keyboard's place.
  const buttons = (part, source) => (
    <div className="set-pair-row">
      <button type="submit" aria-disabled={!!busy}>
        Save and test
      </button>
      {source === 'settings' && (
        <button type="button" aria-disabled={!!busy} onClick={() => remove(part)}>
          Remove
        </button>
      )}
    </div>
  )
  const voices = az.voices.some((v) => v.id === form.voice) ? az.voices : [...az.voices, { id: form.voice, name: form.voice }]

  return (
    <section className="set-section">
      <div className="set-title">Azure</div>
      <p className="set-note">
        Let your own Azure OpenAI deployment answer. Azure bills you for it, so it is only used when you pick it (the model button in the message box), or when
        Claude is unavailable and there is no Gemini key.
      </p>
      <p className="set-note">
        The address and the key are in the Azure portal, on the resource's Keys and Endpoint page. The deployment is the model
        you added to the resource, by the name you gave it.
      </p>
      <form
        aria-label="Azure deployment"
        onSubmit={(e) => {
          e.preventDefault()
          save('chat', { address: form.address, key: form.key, deployment: form.deployment, trustHost: trust.ok ? trust.host : '' })
        }}
      >
        {field('address', 'Resource address or name', {
          placeholder: 'https://my-resource.openai.azure.com',
          onChange: (e) => {
            setForm((f) => ({ ...f, address: e.target.value }))
            setTrust({ host: '', ok: false })
          }
        })}
        {field('key', 'Key', { type: 'password', placeholder: az.hasKey ? 'saved, leave empty to keep it' : 'key 1 or 2, from Keys and Endpoint' })}
        {field('deployment', "Deployment's name", { placeholder: 'gpt-6-luna' })}
        {buttons('chat', az.source)}
      </form>
      {line('chat')}
      {trust.host && (
        <label className="set-row">
          <span className="set-note">Use {trust.host} anyway</span>
          <input type="checkbox" className="set-switch" checked={trust.ok} onChange={(e) => setTrust({ ...trust, ok: e.target.checked })} />
        </label>
      )}
      <p className="set-note">Saving sends one tiny test message (a fraction of a cent).</p>
      {(az.source || az.used.answers > 0) && (
        <>
          <div className="set-sub">Used in {az.used.month}</div>
          <p className="set-note">
            {az.used.answers.toLocaleString('en-GB')} {az.used.answers === 1 ? 'answer' : 'answers'}, {az.used.tokens.toLocaleString('en-GB')} tokens
            on this computer. A token is about three quarters of a word. Azure's price list says what a million of them cost
            for your model.
          </p>
          {az.used.limit > 0 && (
            <div
              className={`set-meter ${az.used.tokens >= az.used.limit ? 'full' : ''}`}
              role="meter"
              aria-label="Used of this month's limit"
              aria-valuemin={0}
              aria-valuemax={az.used.limit}
              aria-valuenow={Math.min(az.used.tokens, az.used.limit)}
            >
              <i style={{ width: `${Math.min(100, (100 * az.used.tokens) / az.used.limit)}%` }} />
            </div>
          )}
          <p className="set-note">
            <label htmlFor="az-limit">Stop for the month at</label>
          </p>
          <div className="set-pair-row">
            <select id="az-limit" className="set-pair-host" value={az.used.limit} onChange={(e) => limit(Number(e.target.value))}>
              {[...new Set([0, ...LIMITS, az.used.limit])].sort((a, b) => a - b).map((n) => (
                <option key={n} value={n}>
                  {n ? `${n.toLocaleString('en-GB')} tokens` : 'No limit'}
                </option>
              ))}
            </select>
          </div>
          {line('limit')}
        </>
      )}

      <div className="set-sub">Voice (free amount every month)</div>
      <p className="set-note">
        A Speech resource on Azure's free tier (F0) reads replies aloud and hears you: 500,000 characters and 5 hours a
        month. Its region and key are on its own Keys and Endpoint page. Azure listens in the language of the voice you pick.
        Kinyarwanda isn't one of them.
      </p>
      <form
        aria-label="Azure voice"
        onSubmit={(e) => {
          e.preventDefault()
          save('voice', { region: form.region, key: form.voiceKey, voice: form.voice })
        }}
      >
        {field('region', 'Region', { placeholder: 'southafricanorth' })}
        {field('voiceKey', "The Speech resource's key", { type: 'password', placeholder: az.voice.hasKey ? 'saved, leave empty to keep it' : 'not the key above' })}
        <p className="set-note">
          <label htmlFor="az-voice">Voice</label>
        </p>
        <div className="set-pair-row">
          <select id="az-voice" className="set-pair-host" value={form.voice} onChange={(e) => setForm((f) => ({ ...f, voice: e.target.value }))}>
            {voices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.language ? `${v.name}, ${v.language}` : v.name}
              </option>
            ))}
          </select>
        </div>
        {buttons('voice', az.voice.source)}
      </form>
      {line('voice')}
      {az.onlyFile && <p className="set-note">This computer has no keyring, so the keys are kept in a file that only your account can read.</p>}
    </section>
  )
}

// Pair the Android connector: point the phone's camera at the QR and it connects — no typing.
function PhonePairing() {
  const saved = (() => {
    try {
      return localStorage.getItem('ghost.phoneHost') || ''
    } catch {
      return ''
    }
  })()
  const [host, setHost] = useState(saved)
  const [info, setInfo] = useState(null)
  const [busy, setBusy] = useState(false)

  async function show(h = host) {
    setBusy(true)
    try {
      const r = await window.ghost.phone?.pairInfo(h.trim())
      setInfo(r || null)
      if (r?.host) {
        setHost(r.host)
        try {
          localStorage.setItem('ghost.phoneHost', r.host)
        } catch {}
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="set-section">
      <div className="set-title">Pair your phone</div>
      <p className="set-note">
        Scan with the phone's camera — the Ghost-Prime connector app opens and connects by itself. The phone and
        this computer must be on the same Wi-Fi.
      </p>
      <div className="set-pair-row">
        <input
          className="set-pair-host"
          value={host}
          onChange={(e) => setHost(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && show()}
          placeholder="This computer's Wi-Fi IP, e.g. 10.14.46.195"
          spellCheck={false}
        />
        <button onClick={() => show()} disabled={busy}>
          {info?.dataUrl ? 'Refresh' : 'Show QR'}
        </button>
      </div>
      {info?.problems?.map((p) => (
        <p className="set-note set-warn" key={p}>
          {p}
        </p>
      ))}
      {info?.dataUrl && (
        <>
          <img className="set-pair-qr" src={info.dataUrl} alt="Phone pairing QR code" />
          <p className="set-note">
            Also needed once:{' '}
            {window.ghost.platform?.isLinux
              ? `Chrome OS Settings → Developers → Linux → Port forwarding → add ${info.port}.`
              : `Windows Security → Firewall & network protection → Advanced settings → Inbound Rules → New Rule → Port: allow TCP ${info.port} on private networks.`}
          </p>
        </>
      )}
    </section>
  )
}
