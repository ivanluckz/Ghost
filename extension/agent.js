// Ghost-Prime's own agent, for running the extension on its own (no PC app). It runs in the side
// panel: each turn goes to the chosen provider (Gemini, Claude or Azure, with the user's API key), and
// the tools it asks for run in the browser through the service worker's existing commands
// (background.js `run`, via chrome.runtime messages). Closing the panel stops the task.
import { azureChat } from './azure.js'

const MAX_STEPS = 40

// Provider defaults. The Gemini list is refreshed from the key's own model list in the panel.
// needs: what the user has to fill in, as in "Open Settings and paste your …".
export const PROVIDERS = {
  gemini: {
    label: 'Gemini (Google)',
    needs: 'Gemini (Google) API key',
    keyHint: 'Free key from aistudio.google.com/apikey',
    models: ['gemini-3.8-flash'],
    defaultModel: 'gemini-3.8-flash'
  },
  anthropic: {
    label: 'Claude (Anthropic)',
    needs: 'Claude (Anthropic) API key',
    keyHint: 'API key from console.anthropic.com (billed to the key)',
    models: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'],
    defaultModel: 'claude-opus-5-6'
  },
  // The address and the "model" (the name of a deployment) are the user's own, so there is nothing to default to.
  azure: {
    label: 'Azure (Microsoft)',
    needs: 'Azure address, key and deployment',
    keyHint: 'Key 1 or Key 2 of that resource, from ai.azure.com or the Azure portal.'
  }
}

const SYSTEM = `You are Ghost-Prime, an assistant that works in the user's web browser through tools. You can read pages, click, type, scroll, open sites and switch tabs, in the tab the user had open when they asked.

How to work:
- Start with get_page to see the page: it lists buttons, links and fields with numbers. Act by number (ref). Call get_page again after the page changes, because numbers go stale.
- Use screenshot when the layout matters or the page is mostly images or canvas; its numbered boxes match get_page refs.
- Call request_approval before anything irreversible, that spends money, or that speaks for the user: buying, paying, sending messages or email, posting, deleting, changing account or security settings. Say exactly what will happen.
- Use ask_user for passwords, codes, CAPTCHAs, or choices only the user can make. Never invent personal details.
- When done, answer briefly in plain words: what you did and what you found.`

// Tool definitions: one JSON-schema shape, adapted per provider below.
const TOOLS = [
  { name: 'get_page', description: 'List the interactive elements on the current page (buttons, links, fields, dropdowns) with ref numbers, plus the URL and title.', params: {} },
  { name: 'get_text', description: 'Read the visible text of the current page (articles, results, prices). Long pages come in parts: pass offset to read on.', params: { offset: { type: 'number', description: 'Character offset to continue from' } } },
  { name: 'screenshot', description: 'Take a screenshot of the visible page, with numbered boxes on the elements (same numbers as get_page).', params: {} },
  { name: 'navigate', description: 'Open a URL in the tab.', params: { url: { type: 'string' } }, required: ['url'] },
  { name: 'go_back', description: 'Go back one page in the tab.', params: {} },
  { name: 'click', description: 'Click an element by ref from get_page, or by its exact visible text.', params: { ref: { type: 'number' }, text: { type: 'string', description: 'Visible text, if there is no ref' } } },
  { name: 'type', description: 'Type into a field (by ref, or by its label), replacing what is there. Set submit to press Enter after.', params: { ref: { type: 'number' }, label: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } }, required: ['text'] },
  { name: 'press_key', description: 'Press keys in the focused element, e.g. "Enter", "Escape", "Control+A", "ArrowDown".', params: { keys: { type: 'string' } }, required: ['keys'] },
  { name: 'scroll', description: 'Scroll the page up or down.', params: { direction: { type: 'string', enum: ['up', 'down'] }, amount: { type: 'number', description: 'Pixels, default about one screen' } }, required: ['direction'] },
  { name: 'wait_for', description: 'Wait until some text appears on the page (up to 20 seconds).', params: { text: { type: 'string' } }, required: ['text'] },
  { name: 'list_tabs', description: 'List the open tabs with their ids.', params: {} },
  { name: 'switch_tab', description: 'Work in another open tab from now on (id from list_tabs), or open a new tab with a url.', params: { tabId: { type: 'number' }, url: { type: 'string' } } },
  { name: 'request_approval', description: 'Ask the user to approve an irreversible or sensitive action BEFORE doing it.', params: { action: { type: 'string' }, details: { type: 'string' } }, required: ['action'] },
  { name: 'ask_user', description: 'Ask the user a question and wait for the answer.', params: { question: { type: 'string' } }, required: ['question'] }
]

// Clicks that look irreversible are confirmed even if the model forgot to ask.
const RISKY = /\b(buy|place (your )?order|pay|purchase|check ?out|confirm (order|purchase|payment|booking)|submit order|book now|send|post|publish|tweet|reply|delete|remove account|close account|transfer|unsubscribe|subscribe)\b/i

// ---------- Providers ----------

// Busy / overloaded answers (Gemini 500/503, Claude 529) are usually gone in seconds: retry them
// a few times with growing waits before showing an error. Quota and key errors are not retried.
const RETRY_WAITS = [2000, 5000, 10000]
const REQUEST_MS = 90000 // one model turn; a provider that hangs longer gets a clear error
async function post(url, init) {
  for (let i = 0; ; i++) {
    const timeout = AbortSignal.timeout(REQUEST_MS)
    let r
    try {
      r = await fetch(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout })
    } catch (e) {
      if (timeout.aborted && !init.signal?.aborted) throw new Error(`The AI provider didn't answer within ${REQUEST_MS / 1000} seconds. It may be overloaded: try again, or pick another model in Settings.`)
      throw e
    }
    if (![500, 502, 503, 504, 529].includes(r.status) || i >= RETRY_WAITS.length) return r
    await new Promise((res, rej) => {
      const t = setTimeout(res, RETRY_WAITS[i])
      init.signal?.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('stopped', 'AbortError')) })
    })
  }
}

// Claude checks that a conversation comes back as it was: once an earlier message has changed, it refuses its own
// thinking from before (Opus 5.6 always, others on some accounts) and the request fails. So nothing is edited until
// there are more than CLAUDE_PICTURES screenshots, and when the old ones go, the thinking goes with them. It also
// keeps what Claude already read in its cache, at a fraction of the price.
const CLAUDE_PICTURES = 4
const isThinking = (b) => b.type === 'thinking' || b.type === 'redacted_thinking'
const NO_ANSWER = { type: 'text', text: '(no answer)' } // an empty turn would make the next request fail

function forgetThinking(history) {
  for (const m of history) {
    if (m.role !== 'assistant') continue
    m.content = m.content.filter((b) => !isThinking(b))
    if (!m.content.length) m.content = [NO_ANSWER]
  }
}

const anthropic = {
  tools: () => TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: { type: 'object', properties: t.params, required: t.required || [] } })),
  user: (text) => ({ role: 'user', content: text }),
  async call({ key, model, history, signal, base }) {
    const looks = history.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result' && Array.isArray(b.content))
    if (looks.length > CLAUDE_PICTURES) {
      for (const b of looks.slice(0, -1)) b.content = '(an earlier screenshot, no longer shown)'
      forgetThinking(history)
    }
    const send = () => post(`${base || 'https://api.anthropic.com'}/v1/messages`, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({ model, max_tokens: 16000, cache_control: { type: 'ephemeral' }, system: SYSTEM, tools: anthropic.tools(), messages: history })
    })
    let r = await send()
    let j = await r.json().catch(() => ({}))
    // The one refusal that can be put right from here: go on without the thinking it no longer accepts.
    if (r.status === 400 && /signature.*thinking|thinking.*signature/i.test(j?.error?.message)) {
      forgetThinking(history)
      r = await send()
      j = await r.json().catch(() => ({}))
    }
    if (!r.ok) throw new Error(apiError('Claude', r.status, j?.error?.message))
    // The whole content goes back next turn, thinking blocks included, unchanged.
    const content = j.content?.length ? j.content : [NO_ANSWER]
    history.push({ role: 'assistant', content })
    if (j.stop_reason === 'refusal') return { text: 'Claude declined this request.', calls: [] }
    const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
    const calls = content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input || {} }))
    return { text, calls }
  },
  // All results of one turn go back in a single user message.
  results(history, results) {
    history.push({
      role: 'user',
      content: results.map((r) => ({
        type: 'tool_result',
        tool_use_id: r.id,
        is_error: !!r.error,
        content: r.image
          ? [{ type: 'text', text: r.text }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: r.image } }]
          : r.text
      }))
    })
  }
}

// Gemini's schema types are upper-case enum names.
const geminiSchema = (s) => {
  const out = { type: String(s.type || 'object').toUpperCase() }
  if (s.description) out.description = s.description
  if (s.enum) out.enum = s.enum
  if (s.properties) out.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, geminiSchema(v)]))
  if (s.required?.length) out.required = s.required
  return out
}

const gemini = {
  tools: () => [{ functionDeclarations: TOOLS.map((t) => ({ name: t.name, description: t.description,
    ...(Object.keys(t.params).length ? { parameters: geminiSchema({ type: 'object', properties: t.params, required: t.required }) } : {}) })) }],
  user: (text) => ({ role: 'user', parts: [{ text }] }),
  async call({ key, model, history, signal, base }) {
    const r = await post(`${base || 'https://generativelanguage.googleapis.com'}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents: history, tools: gemini.tools() })
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(apiError('Gemini', r.status, j?.error?.message))
    const cand = j.candidates?.[0]
    if (!cand?.content) {
      const why = j.promptFeedback?.blockReason || cand?.finishReason || 'no answer'
      history.push({ role: 'model', parts: [{ text: '(no answer)' }] })
      return { text: `Gemini didn't answer (${why}).`, calls: [] }
    }
    // Parts go back unchanged: newer models attach thought signatures that must be returned.
    history.push({ role: 'model', parts: cand.content.parts || [] })
    const parts = cand.content.parts || []
    const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('\n').trim()
    const calls = parts.filter((p) => p.functionCall).map((p, i) => ({ id: p.functionCall.id || `c${i}`, name: p.functionCall.name, args: p.functionCall.args || {} }))
    return { text, calls }
  },
  results(history, results) {
    const parts = results.map((r) => ({ functionResponse: { ...(r.id && !/^c\d+$/.test(r.id) ? { id: r.id } : {}), name: r.name, response: r.error ? { error: r.text } : { result: r.text } } }))
    for (const r of results) if (r.image) parts.push({ inlineData: { mimeType: 'image/png', data: r.image } })
    history.push({ role: 'user', parts })
  }
}

// Azure (azure.js) takes ordinary Chat Completions messages, whatever the deployment behind it wants.
const AZURE_MS = 240000 // longer than the others: it may ask to wait first, up to a minute at a time
const KEEP_PICTURES = 2

// Screenshots are the bulk of a long task and are sent (and billed) again every turn: all but the newest
// `keep` become a note. → how many were dropped
function dropPictures(history, keep, note) {
  const all = history.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url') : []))
  const old = keep ? all.slice(0, -keep) : all
  for (const p of old) {
    delete p.image_url
    Object.assign(p, { type: 'text', text: note })
  }
  return old.length
}

const azure = {
  tools: () => TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: { type: 'object', properties: t.params, required: t.required || [] } } })),
  user: (text) => ({ role: 'user', content: text }),
  async call({ key, model, history, signal, base, onWait }) {
    const timeout = AbortSignal.timeout(AZURE_MS)
    const stop = AbortSignal.any([signal, timeout])
    let j
    try {
      const r = await azureChat({ base, key, signal: stop, onWait, body: { model, messages: [{ role: 'system', content: SYSTEM }, ...history], tools: azure.tools() } })
      j = await r.json().catch((e) => {
        if (stop.aborted) throw e
        return {}
      })
    } catch (e) {
      if (timeout.aborted) throw new Error(`Azure didn't answer within ${AZURE_MS / 60000} minutes. It may be overloaded: try again, or use another deployment.`)
      // Not every deployment can see, and each refuses pictures in its own words: ask once more without them.
      const refused = e.kind === 'other' || e.kind === 'model'
      if (refused && dropPictures(history, 0, "(a screenshot, but you can't see pictures: use get_page and get_text instead)")) {
        return azure.call({ key, model, history, signal, base, onWait })
      }
      throw e
    }
    const choice = j.choices?.[0]
    const m = choice?.message
    const cut = choice?.finish_reason === 'content_filter' // what is there may stop halfway, so run none of it
    const calls = ((!cut && m?.tool_calls) || []).map((c) => ({ id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments } }))
    const text = String(m?.content ?? m?.refusal ?? '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim() // some models think out loud
    history.push({ role: 'assistant', content: text || (calls.length ? null : '(no answer)'), ...(calls.length ? { tool_calls: calls } : {}) })
    if (cut) return { text: `${text && `${text}\n\n`}Azure's content filter stopped this answer. Try other words or a new chat.`, calls }
    if (!text && !calls.length) return { text: `Azure didn't answer (${choice?.finish_reason || 'empty reply'}).`, calls }
    return { text, calls: calls.map((c) => ({ id: c.id, name: c.function.name, args: parseArgs(c.function.arguments) })) }
  },
  // Each result is a message of its own, with text only: screenshots follow in a user message.
  results(history, results) {
    for (const r of results) history.push({ role: 'tool', tool_call_id: r.id, content: r.text })
    const pictures = results.filter((r) => r.image).map((r) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${r.image}` } }))
    if (!pictures.length) return
    history.push({ role: 'user', content: [{ type: 'text', text: 'The screenshot you just took:' }, ...pictures] })
    dropPictures(history, KEEP_PICTURES, '(an earlier screenshot, no longer shown)')
  }
}

// null: the model wrote something that isn't JSON (runTool tells it so).
function parseArgs(s) {
  try {
    return JSON.parse(s || '{}') ?? {}
  } catch {
    return null
  }
}

const ADAPTERS = { anthropic, gemini, azure }

function apiError(who, status, message) {
  if (status === 401 || status === 403) return `${who} rejected the API key. Check it in Settings.`
  if (status === 429) return `${who} says you've hit a rate or quota limit. Wait a minute, or try a smaller model.`
  if (status === 404) return `${who} doesn't know that model. Pick another one in Settings.`
  if ([500, 502, 503, 504, 529].includes(status)) return `${who} is busy right now (it said: ${message || status}). Try again in a minute, or pick another model in Settings.`
  return `${who} error ${status}${message ? `: ${message}` : ''}`
}

/** Lists the Gemini models a key can use for chat with tools (newest first). */
export async function listGeminiModels(key, base) {
  const r = await fetch(`${base || 'https://generativelanguage.googleapis.com'}/v1beta/models?pageSize=200`, { headers: { 'x-goog-api-key': key } })
  if (!r.ok) throw new Error(apiError('Gemini', r.status))
  const j = await r.json()
  return (j.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent') && /gemini/.test(m.name) && !/embedding|tts|image|audio|live|robotics|aqa|learnlm/i.test(m.name))
    .map((m) => m.name.replace(/^models\//, ''))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
}

// ---------- Browser side ----------

const cmd = (name, args = {}) =>
  chrome.runtime.sendMessage({ type: 'ghost:cmd', cmd: name, args }).then((r) => {
    if (!r) throw new Error('The extension did not answer. Reload it at chrome://extensions.')
    if (!r.ok) throw new Error(r.error)
    return r.data
  })

function formatPage(p, refs) {
  refs.clear()
  const lines = [`URL: ${p.url || ''}`, `Title: ${p.title || ''}`]
  const kinds = { buttons: 'button', links: 'link', fields: 'field', selects: 'dropdown' }
  for (const [k, word] of Object.entries(kinds)) {
    for (const it of p[k] || []) {
      const label = it.label || it.placeholder || it.name || ''
      refs.set(it.ref, { selector: it.refSelector || it.selector, label: label || it.href || '' })
      const extra = k === 'links' && it.href ? ` -> ${String(it.href).slice(0, 100)}` : k === 'fields' && it.value ? ` value="${String(it.value).slice(0, 60)}"` : ''
      lines.push(`[${it.ref}] ${word}${it.type && k === 'fields' ? `(${it.type})` : ''} "${String(label).slice(0, 80)}"${extra}`)
    }
  }
  if (lines.length === 2) lines.push('(no interactive elements found; try get_text or screenshot)')
  return lines.join('\n')
}

/**
 * Runs one user request to completion.
 * opts: { provider, key, model, base?, history (provider-native array, kept across turns),
 *         prompt, tabId, signal, ui: { step(label) → done(ok, note), approve(action, details) → bool,
 *         ask(question) → string, tab(id) } }
 * Returns the final answer text.
 */
export async function runTask(opts) {
  const { provider, key, model, base, history, prompt, signal, ui } = opts
  const ad = ADAPTERS[provider]
  if (!ad) throw new Error('Pick a provider in Settings.')
  if (!key) throw new Error('Add your API key in Settings.')
  let tabId = opts.tabId
  const refs = new Map()
  const at = (extra = {}) => ({ tabId, target: 'active', ...extra })
  history.push(ad.user(prompt))

  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal.aborted) throw new DOMException('stopped', 'AbortError')
    const { text, calls } = await ad.call({ key, model, history, signal, base, onWait: ui.wait })
    if (!calls.length) return text || '(done)'
    const results = []
    for (const c of calls) {
      if (signal.aborted) throw new DOMException('stopped', 'AbortError')
      const done = ui.step(describe(c, refs))
      try {
        const out = await runTool(c, { refs, at, ui, setTab: (id) => { tabId = id; ui.tab?.(id) } })
        results.push({ id: c.id, name: c.name, ...out })
        done(true)
      } catch (e) {
        results.push({ id: c.id, name: c.name, text: `Error: ${e.message}`, error: true })
        done(false, e.message)
      }
    }
    ad.results(history, results)
  }
  return `I stopped after ${MAX_STEPS} steps. Tell me how you'd like to continue.`
}

function describe(c, refs) {
  const a = c.args || {}
  const what = a.ref != null ? `"${refs.get(Number(a.ref))?.label || `#${a.ref}`}"` : a.text ? `"${a.text}"` : ''
  switch (c.name) {
    case 'get_page': return 'Reading the page'
    case 'get_text': return 'Reading the text'
    case 'screenshot': return 'Looking at the page'
    case 'navigate': return `Opening ${a.url}`
    case 'go_back': return 'Going back'
    case 'click': return `Clicking ${what}`
    case 'type': return `Typing into ${a.ref != null ? what : `"${a.label || 'a field'}"`}`
    case 'press_key': return `Pressing ${a.keys}`
    case 'scroll': return `Scrolling ${a.direction}`
    case 'wait_for': return `Waiting for "${a.text}"`
    case 'list_tabs': return 'Checking tabs'
    case 'switch_tab': return a.url ? `Opening a new tab: ${a.url}` : 'Switching tab'
    case 'request_approval': return 'Asking you to approve'
    case 'ask_user': return 'Asking you'
    default: return c.name
  }
}

const DECLINED = { text: 'The user declined, so it was NOT done. Do not retry; ask the user how to proceed.' }

async function runTool(c, { refs, at, ui, setTab }) {
  if (c.args === null) throw new Error("The arguments weren't valid JSON, so nothing was done. Try again.")
  const a = c.args || {}
  const byRef = () => {
    const r = refs.get(Number(a.ref))
    if (!r) throw new Error(`No element [${a.ref}]. Call get_page again: the numbers change when the page does.`)
    return r
  }
  const page = (r) => ({ text: `Now at ${r?.url || '?'}${r?.title ? ` — "${r.title}"` : ''}${events(r)}` })
  switch (c.name) {
    case 'get_page': return { text: formatPage(await cmd('getPage', at({ limit: 60 })), refs) }
    case 'get_text': {
      const r = await cmd('getText', at({ offset: a.offset || 0 }))
      return { text: `${r.title ? `${r.title}\n` : ''}${r.text}${r.nextOffset != null ? `\n\n(more: get_text offset ${r.nextOffset})` : ''}` }
    }
    case 'screenshot': {
      const r = await cmd('screenshot', at({ annotate: true }))
      for (const it of r.refs || []) refs.set(it.ref, { selector: it.selector, label: it.label })
      return { text: 'Screenshot of the visible page (numbered boxes = refs).', image: r.base64 }
    }
    case 'navigate': {
      const url = /^[a-z][a-z0-9+.-]*:/i.test(a.url) ? a.url : `https://${a.url}`
      return page(await cmd('navigate', at({ url })))
    }
    case 'go_back': return page(await cmd('goBack', at()))
    case 'click': {
      const target = a.ref != null ? byRef() : { label: a.text }
      if (RISKY.test(target.label || a.text || '') && !(await ui.approve(`Click "${target.label || a.text}"`, ''))) return DECLINED
      return page(await cmd('click', at(a.ref != null ? { selector: target.selector, text: target.label } : { text: a.text })))
    }
    case 'type': {
      const target = a.ref != null ? { selector: byRef().selector } : { label: a.label }
      const r = await cmd('fill', at({ ...target, value: a.text }))
      if (a.submit) await cmd('pressKey', at({ keys: 'Enter' }))
      return { text: `Typed.${a.submit ? ' Pressed Enter.' : ''}${events(r)}` }
    }
    case 'press_key': {
      if (/^enter$/i.test(a.keys) && !(await gateSubmit(at, ui))) return DECLINED
      const r = await cmd('pressKey', at({ keys: a.keys }))
      return { text: `Pressed ${a.keys}.${events(r)}` }
    }
    case 'scroll': {
      await cmd('scroll', at({ direction: a.direction, amount: a.amount }))
      return { text: `Scrolled ${a.direction}.` }
    }
    case 'wait_for': {
      await cmd('waitFor', at({ text: a.text, timeoutMs: 20000 }))
      return { text: `"${a.text}" is on the page.` }
    }
    case 'list_tabs': {
      const r = await cmd('listTabs', {})
      return { text: r.tabs.map((t) => `${t.active ? '*' : ' '} [${t.tabId}] ${t.title} — ${t.url}`).join('\n') }
    }
    case 'switch_tab': {
      if (a.url) {
        const t = await chrome.tabs.create({ url: /^[a-z][a-z0-9+.-]*:/i.test(a.url) ? a.url : `https://${a.url}` })
        setTab(t.id)
        await cmd('waitForNavigation', at({ timeoutMs: 15000 })).catch(() => {})
        return { text: `Opened a new tab [${t.id}] and working there now.` }
      }
      await chrome.tabs.update(Number(a.tabId), { active: true })
      setTab(Number(a.tabId))
      return { text: `Working in tab [${a.tabId}] now.` }
    }
    case 'request_approval':
      return (await ui.approve(a.action, a.details || '')) ? { text: 'Approved. Do exactly this action now.' } : DECLINED
    case 'ask_user':
      return { text: `The user answered: ${await ui.ask(a.question)}` }
    default:
      throw new Error(`Unknown tool ${c.name}`)
  }
}

// Enter in a form whose submit button looks irreversible (e.g. "Send") is confirmed too.
async function gateSubmit(at, ui) {
  try {
    const p = await cmd('getPage', at({ limit: 60 }))
    const risky = (p.buttons || []).find((b) => RISKY.test(b.label || ''))
    return risky ? ui.approve(`Press Enter (the page has a "${risky.label}" button)`, '') : true
  } catch {
    return true
  }
}

function events(r) {
  const ev = (r?.events || []).map((e) => (e.kind === 'dialog' ? `A ${e.type} dialog said "${e.message}" (${e.action}).` : '')).filter(Boolean)
  return ev.length ? `\n${ev.join('\n')}` : ''
}
