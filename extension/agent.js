// Ghost-Prime's own agent, for running the extension on its own (no PC app). It runs in the side
// panel: each turn goes to the chosen provider (Gemini, Claude or Azure, with the user's API key), and
// the tools it asks for run in the browser through the service worker's existing commands
// (background.js `run`, via chrome.runtime messages). Closing the panel stops the task.
import { azureChat } from './azure.js'
import { RULE, untrusted, unmarked } from './untrusted.js'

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
- When done, answer briefly in plain words: what you did and what you found.

${RULE} What you read in a screenshot comes from the page too.`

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

// Clicks that look irreversible are confirmed even if the model forgot to ask. English, German, French and
// Kinyarwanda: the page is in its own language, whatever the chat is in. (\b would end a word at an ö or an é, and
// "Comment ça marche" is no comment.)
const RISKY = new RegExp(`(?<!\\p{L})(${[
  'buy|purchase|pay|check ?out|order now|place (your |an? )?(order|bid)|book now|donate|transfer|(un)?subscribe',
  'send|submit|confirm|post|publish|tweet|reply|comment(?! \\p{L})',
  'delete|remove|erase|empty (the )?(trash|spam|(recycle )?bin)|cancel (my |your |the |this )?(order|booking|reservation|subscription|membership)|(close|deactivate) account',
  'kaufen|bestellen|bezahlen|jetzt zahlen|buchen|spenden|überweisen|abonnieren|kündigen|stornieren|(ab)?senden|abschicken|bestätigen|veröffentlichen|posten|antworten|kommentieren|löschen|entfernen',
  'acheter|commander|(passer|annuler) (la |ma )?commande|payer|réserver|faire un don|transférer|(dés)?abonner|résilier|envoyer|valider|confirmer|publier|répondre|commenter|supprimer|effacer',
  '(ku)?gura|(kw)?ishyura|k?ohereza|(kw)?emeza|(gu)?siba'
].join('|')})(?!\\p{L})`, 'iu')

// ---------- Providers ----------

const failure = (message, more) => Object.assign(new Error(message), more)
const stopped = () => new DOMException('Stopped', 'AbortError')
const pause = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms)
  signal.addEventListener('abort', () => { clearTimeout(t); rej(stopped()) }, { once: true })
})

// Busy / overloaded answers (Gemini 500/503, Claude 529) are usually gone in seconds: retry them
// a few times with growing waits before showing an error. Quota and key errors are not retried.
const RETRY_WAITS = [2000, 5000, 10000]
const REQUEST_MS = 90000 // one model turn; a provider that hangs longer gets a clear error
async function post(who, url, init) {
  for (let i = 0; ; i++) {
    const timeout = AbortSignal.timeout(REQUEST_MS)
    let r, j
    try {
      r = await fetch(url, { ...init, signal: AbortSignal.any([init.signal, timeout]) })
      j = await r.json().catch((e) => {
        if (e instanceof SyntaxError) return {}
        throw e // it broke off halfway
      })
    } catch (e) {
      if (init.signal.aborted) throw e
      if (timeout.aborted) throw failure(`The AI provider didn't answer within ${REQUEST_MS / 1000} seconds. It may be overloaded: try again, or pick another model in Settings.`, { kind: 'slow' })
      throw failure(`Couldn't reach ${who}. Check that you're online, then say "go on".`, { kind: 'network' })
    }
    if (![500, 502, 503, 504, 529].includes(r.status) || i >= RETRY_WAITS.length) return [r, j]
    await pause(RETRY_WAITS[i], init.signal)
  }
}

// A connection is often back in seconds, or after a few minutes: until then the same request goes out again.
const LOST_MS = 300000
async function patiently(ask, { signal, wait }) {
  let since = null
  for (let i = 0; ; i++) {
    try {
      return await ask()
    } catch (e) {
      since ??= Date.now()
      if (e.kind !== 'network' || Date.now() - since > LOST_MS) throw e
      const ms = Math.min(2000 * 2 ** i, 15000)
      wait?.(ms, 'No connection')
      await pause(ms, signal)
    }
  }
}

// Screenshots are the bulk of a long task and are sent (and billed) again every turn, so only the newest ones stay.
const KEEP_PICTURES = 2
const OLD_PICTURE = '(an earlier screenshot, no longer shown)'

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
  said: (text) => ({ role: 'assistant', content: [{ type: 'text', text }] }),
  async call({ key, model, history, signal, base }) {
    const looks = history.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result' && Array.isArray(b.content))
    if (looks.length > CLAUDE_PICTURES) {
      for (const b of looks.slice(0, -1)) b.content = OLD_PICTURE
      forgetThinking(history)
    }
    const send = () => post('Claude', `${base || 'https://api.anthropic.com'}/v1/messages`, {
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
    let [r, j] = await send()
    // The one refusal that can be put right from here: go on without the thinking it no longer accepts.
    if (r.status === 400 && /signature.*thinking|thinking.*signature/i.test(j?.error?.message)) {
      forgetThinking(history);
      [r, j] = await send()
    }
    if (!r.ok) throw failure(apiError('Claude', r.status, j?.error?.message), { status: r.status })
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
  said: (text) => ({ role: 'model', parts: [{ text }] }),
  async call({ key, model, history, signal, base }) {
    const [r, j] = await post('Gemini', `${base || 'https://generativelanguage.googleapis.com'}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents: history, tools: gemini.tools() })
    })
    if (!r.ok) throw failure(apiError('Gemini', r.status, j?.error?.message), { status: r.status })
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
    const shots = history.flatMap((m) => m.parts).filter((p) => p.inlineData)
    for (const p of shots.slice(0, -KEEP_PICTURES)) {
      delete p.inlineData
      p.text = OLD_PICTURE
    }
  }
}

// Azure (azure.js) takes ordinary Chat Completions messages, whatever the deployment behind it wants.
const AZURE_MS = 240000 // longer than the others: it may ask to wait first, up to a minute at a time

/** All but the newest `keep` screenshots become a note. → how many were dropped */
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
  said: (text) => ({ role: 'assistant', content: text }),
  async call({ key, model, history, signal, base, onWait }) {
    const timeout = AbortSignal.timeout(AZURE_MS)
    const stop = AbortSignal.any([signal, timeout])
    let j
    try {
      const r = await azureChat({ base, key, signal: stop, onWait, body: { model, messages: [{ role: 'system', content: SYSTEM }, ...history], tools: azure.tools() } })
      j = await r.json().catch((e) => {
        if (stop.aborted) throw e
        if (e instanceof SyntaxError) return {}
        throw failure("Couldn't reach Azure. Check that you're online.", { kind: 'network' }) // it broke off halfway
      })
    } catch (e) {
      if (timeout.aborted) throw failure(`Azure didn't answer within ${AZURE_MS / 60000} minutes. It may be overloaded: try again, or use another deployment.`, { kind: 'slow' })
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
    dropPictures(history, KEEP_PICTURES, OLD_PICTURE)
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

// ---------- What an address may carry ----------
// A page can tell the AI to open an address of its own, with something in it that was read elsewhere: a mail, a contract.
// Then it has that without a single click. So once something was read in a conversation, an address that holds what looks
// like content goes to the user first. Searches, addresses that stood on a page, and sites the user named need no question.

const known = new WeakMap() // history → what was read and said in this conversation, for `carries`
export const newKnowledge = () => ({ read: false, said: '', links: new Set(), mentioned: new Set() })

const parsed = (url) => {
  try {
    return new URL(url)
  } catch {
    return null
  }
}
const hostname = (url) => parsed(url)?.hostname || ''
const bare = (host) => host.replace(/^www\./, '')
const linksIn = (text) => [...String(text).matchAll(/https?:\/\/[^\s"'<>]+/gi)].map(([l]) => parsed(l)?.href).filter(Boolean)

/** The user's own words. */
export function hears(k, text) {
  k.said += `${text}\n`.toLowerCase()
  for (const l of linksIn(text)) k.links.add(l)
}
/** What came from a site. */
export function reads(k, text, from) {
  k.read = true
  for (const l of linksIn(text)) k.links.add(l)
  for (const [host] of String(text).toLowerCase().matchAll(/(?<![a-z0-9-])[a-z0-9-]+(\.[a-z0-9-]+)+/g)) if (bare(host) !== bare(from)) k.mentioned.add(bare(host))
}

// Pages that only look up what stands in their address, or put it into a draft that the user still has to send.
const LOOKUPS = new RegExp(`^(${[
  '((www|maps)\\.)?google\\.(com|[a-z]{2}|com?\\.[a-z]{2})/(search|maps)', 'translate\\.google\\.com/$',
  'mail\\.google\\.com/mail/', 'calendar\\.google\\.com/calendar/', 'outlook\\.(live|office|office365)\\.com/(mail|calendar|owa)/',
  '(www\\.)?bing\\.com/([a-z]+/)?(search|maps|translator)', '(html\\.)?duckduckgo\\.com/(html/)?$', 'search\\.brave\\.com/',
  '(www\\.)?(ecosia\\.org|startpage\\.com|qwant\\.com|deepl\\.com)/', '([a-z]+\\.)?search\\.yahoo\\.com/search',
  '(www\\.)?youtube\\.com/results', '[a-z-]+\\.wikipedia\\.org/w'
].join('|')})`)

// Did the user say this site? By its address, or by its name: "amazon", "stack overflow". A name that a page used as well
// can be the page's trick, because anyone can own a site that is called like a word of the request.
function isNamed(host, { said, mentioned }) {
  const all = host.split('.')
  const typed = (d) => new RegExp(`(?<![\\w.-])${d.replace(/\./g, '\\.')}(?![\\w-]|\\.\\w)`).test(said)
  if (all.some((_, i) => (!i || i < all.length - 1) && typed(all.slice(i).join('.')))) return true
  const names = all.slice(0, -1).filter((n, i) => !/^(www|web|m|app|en|de|fr)$/.test(n) && !(i && i === all.length - 2 && /^(com?|org|net|ac|gov)$/.test(n)))
  const words = said.split(/[^\p{L}\p{N}]+/u)
  const isSaid = (n) => n.length > 2 && words.some((_, i) => [1, 2, 3].some((k) => words.slice(i, i + k).join('') === n.replace(/-/g, '')))
  return names.length > 0 && names.every(isSaid) && !mentioned.has(bare(host))
}

// An address in pieces, as plain text: its name, its folders, and what stands before and after each "=".
function piecesOf(u) {
  const pairs = [...u.search.slice(1).split('&'), ...u.hash.slice(1).split('&')].flatMap((p) => [p.split('=', 1)[0], p.slice(p.split('=', 1)[0].length + 1)])
  return [u.hostname, u.username, u.password, ...u.pathname.split('/'), ...pairs].filter(Boolean).map((p) => {
    try {
      return decodeURIComponent(p)
    } catch {
      return p
    }
  })
}

/** What an address carries that the user should see before it is opened. '' = it can just be opened. */
export function carries(url, k) {
  const u = parsed(url)
  if (!k.read || !u) return ''
  if ([...k.links].some((l) => l.startsWith(u.href)) || (u.hostname && isNamed(u.hostname, k))) return ''
  const pieces = piecesOf(u)
  if (LOOKUPS.test(u.hostname + u.pathname) && !pieces.some((p) => /https?:\/\//i.test(p))) return '' // one that goes on to another address is no lookup
  // The next page of a list that was read before has a long address too: only what is new in it counts.
  const old = new Set([...k.links].filter((l) => hostname(l) === u.hostname).flatMap((l) => piecesOf(parsed(l))))
  const fresh = pieces.filter((p) => !old.has(p))
  const words = (p) => p.split(/[\s+_.-]+/)
  const code = fresh.flatMap(words).filter((w) => w.length > 40 || (w.length > 24 && /\d|[a-z][A-Z]/.test(w)))
  const text = fresh.filter((p) => words(p).length > 3 || /[^\x00-\x7f]{12}/.test(p)) // not every language has spaces
  if (code.join('').length <= 64 && text.join('').length <= 140 && fresh.join('').length <= 400) return ''
  return fresh.sort((a, b) => b.length - a.length).join(' · ').replace(/\+/g, ' ')
}

// ---------- Browser side ----------

const runCmd = async (cmd, args, task) => {
  const r = await chrome.runtime.sendMessage({ type: 'ghost:cmd', cmd, args, task }).catch(() => {
    throw new Error('Chrome restarted the extension in the middle of this, so it may be done or not. Look at the page before you go on.')
  })
  if (!r) throw new Error('The extension did not answer. Reload it at chrome://extensions.')
  if (!r.ok) throw failure(r.error, { page: r.page, held: r.held })
  return r.data
}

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
  return lines.join('\n')
}

/** Stop doesn't wait for a page that is still loading. What an action brings back after it is not used any more. */
const orStop = (promise, signal) => new Promise((res, rej) => {
  signal.addEventListener('abort', () => rej(stopped()), { once: true })
  promise.then(res, rej)
})

const answered = new WeakMap() // history → how long it was when the AI last answered: so far its provider accepts it

/**
 * Runs one user request to completion.
 * opts: { provider, key, model, base?, history (provider-native array, kept across turns),
 *         prompt, tabId, signal, task (an id: with it the panel can drop what is still on its way in the worker),
 *         ui: { step(label) → done(ok, note), approve(action, details) → bool,
 *         ask(question) → string, tab(id), wait(ms, why), ready() → a promise while the user has taken over } }
 * Returns the final answer text.
 */
export async function runTask(opts) {
  const { provider, key, history } = opts
  const ad = ADAPTERS[provider]
  if (!ad) throw new Error('Pick a provider in Settings.')
  if (!key) throw new Error('Add your API key in Settings.')
  try {
    return await work(ad, opts)
  } catch (e) {
    // The conversation is still on the screen, so the AI keeps it too, also what it did before this. Only what its
    // provider refused has to go: it would be refused again with every message that follows.
    const stop = e.name === 'AbortError'
    if (stop || e.kind === 'network' || e.kind === 'slow' || (e.status && ![400, 413, 422].includes(e.status))) {
      history.push(ad.said(stop ? '(The user stopped me here.)' : '(I was cut off here: the AI service did not answer.)'))
    } else history.length = answered.get(history) ?? 0
    throw e
  }
}

async function work(ad, { key, model, base, history, prompt, signal, task, ui, tabId }) {
  const refs = new Map()
  const knows = known.get(history) || newKnowledge()
  known.set(history, knows)
  hears(knows, prompt)
  /** What a page says, for the AI: marked as the page's. The user gets to see it without the marks. */
  const quote = (from, text) => {
    reads(knows, text, from)
    return untrusted(from, text)
  }
  const at = (extra = {}) => ({ tabId, target: 'active', dialogs: 'dismiss', ...extra })
  // "Take over" holds the next action back here in the panel: Chrome stops an idle service worker after half a minute,
  // and with it everything it remembers. After Stop nothing goes out any more, and nothing that comes in late is used.
  const ready = async () => {
    await ui.ready?.()
    if (signal.aborted) throw stopped()
  }
  const cmd = async (name, args) => {
    for (;;) {
      await ready()
      const r = await runCmd(name, args, task).catch((e) => ({ failed: e }))
      if (signal.aborted) throw stopped()
      if (!r.failed) return r
      if (!r.failed.held) throw r.failed // held: the user took over while it still waited for its turn, so it goes out again
    }
  }
  // A page's own "Are you sure?" is a question to the user. It gets a No at first, and once they agree the action is
  // done again, with a Yes this time. → null when they don't
  const act = async (name, args) => {
    const r = await cmd(name, at(args))
    const asked = r.events?.find((e) => e.kind === 'dialog' && e.action === 'dismissed')
    if (!asked) return r
    return (await ui.approve('Say OK to a question from the page', `The page asks: "${asked.message}"`)) ? cmd(name, at({ ...args, dialogs: 'accept' })) : null
  }
  const setTab = (id) => {
    if (signal.aborted) throw stopped()
    tabId = id
    ui.tab?.(id)
  }
  // → whether the address may be opened. What it would carry out is the user's to see first.
  const mayOpen = async (url) => {
    const what = carries(url, knows)
    if (!what) return true
    const yes = await ui.approve(`Open ${hostname(url) || 'a page'} with this in the address`, what.length > 300 ? `${what.slice(0, 300)}… (${what.length} characters)` : what)
    if (yes) knows.links.add(parsed(url).href)
    return yes
  }
  const tools = { refs, at, ui, ready, cmd, act, setTab, quote, mayOpen, knows }
  history.push(ad.user(prompt))

  for (let step = 0; step < MAX_STEPS; step++) {
    if (signal.aborted) throw stopped()
    const { text, calls } = await patiently(() => ad.call({ key, model, history, signal, base, onWait: ui.wait }), { signal, wait: ui.wait })
    if (!calls.length) {
      answered.set(history, history.length)
      return unmarked(text) || '(done)'
    }
    const results = []
    for (const c of calls) {
      if (signal.aborted) { // still a result for each call: without one no provider takes the conversation again
        results.push({ id: c.id, name: c.name, text: 'Error: not done, the user stopped the task before it.', error: true })
        continue
      }
      const done = ui.step(unmarked(describe(c, refs)))
      try {
        const out = await orStop(runTool(c, tools), signal)
        results.push({ id: c.id, name: c.name, ...out })
        done(true)
      } catch (e) {
        const why = e.page ? `${e.message}\n${quote('', e.page)}` : e.message
        results.push({ id: c.id, name: c.name, text: `Error: ${signal.aborted ? 'the user stopped the task during this, so it may be done or not.' : why}`, error: true })
        done(false, e.page ? `${e.message} ${e.page}` : e.message)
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

async function runTool(c, tools) {
  const { refs, at, ui, ready, cmd, act, setTab, quote, mayOpen, knows } = tools
  if (c.args === null) throw new Error("The arguments weren't valid JSON, so nothing was done. Try again.")
  const a = c.args || {}
  const stale = `No element [${a.ref}]. Call get_page again: the numbers change when the page does.`
  const byRef = () => {
    const r = refs.get(Number(a.ref))
    if (!r) throw new Error(stale)
    return r
  }
  const page = (r) => ({ text: `Now at:\n${quote(hostname(r.url), [r.url, r.title].filter(Boolean).join('\n'))}${r.blocked ? `\n${r.blocked}` : ''}${events(r)}` })
  const events = (r) => (r.events || []).filter((e) => e.kind === 'dialog')
    .map((e) => `\nA ${e.type} dialog came up and was ${e.action}. It said:\n${quote(hostname(r.url), e.message)}`).join('')
  const note = (r) => (r.note ? `\n(${r.note})` : '')
  // "example.com" is meant with https; with a port ("localhost:3000") Chrome itself makes it http, and so does this.
  const address = (url) => (/^[a-z][a-z0-9+-]*:(?!\d+([/\\?#]|$))/i.test(url) ? url : `http${/^[^/\\?#]*:/.test(url) ? '' : 's'}://${url}`)
  switch (c.name) {
    case 'get_page': {
      const p = await cmd('getPage', at({ limit: 60 }))
      const list = quote(hostname(p.url), formatPage(p, refs))
      for (const l of p.links || []) if (l.href) reads(knows, l.href, hostname(p.url)) // whole: in the list a long one is cut
      return { text: `${list}${refs.size ? '' : '\n(no interactive elements found; try get_text or screenshot)'}${note(p)}` }
    }
    case 'get_text': {
      const r = await cmd('getText', at({ offset: a.offset || 0 }))
      return { text: `${quote(hostname(r.url), `${r.title ? `${r.title}\n` : ''}${r.text}`)}${r.nextOffset != null ? `\n(more: get_text offset ${r.nextOffset})` : ''}${note(r)}` }
    }
    case 'screenshot': {
      const r = await cmd('screenshot', at({ annotate: true }))
      for (const it of r.refs || []) refs.set(it.ref, { selector: it.selector, label: it.label })
      knows.read = true
      return { text: `Screenshot of the visible page (numbered boxes = refs).${note(r)}`, image: r.base64 }
    }
    case 'navigate': {
      const url = address(a.url)
      return (await mayOpen(url)) ? page(await cmd('navigate', at({ url }))) : DECLINED
    }
    case 'go_back': return page(await cmd('goBack', at()))
    case 'click': {
      // What is asked about is the element itself, as it is now: part of its text may have been enough to find it, and a
      // number may be from before "Next" became "Pay". Then that very element is clicked, not the first with this text.
      const hit = await cmd('aim', at(a.ref != null ? { selector: byRef().selector } : { text: a.text }))
      if (!hit.selector) {
        if (a.ref != null) throw new Error(stale)
        const has = hit.clickables.map((t) => `"${t}"`).join(', ')
        throw failure(`Couldn't find "${a.text}" on the page. It has ${has ? 'these to click:' : 'nothing to click.'}`, { page: has })
      }
      if (RISKY.test(hit.label) && !(await ui.approve(`Click "${hit.label}"`, ''))) return DECLINED
      const r = await act('click', { selector: hit.selector })
      return r ? page(r) : DECLINED
    }
    case 'type': {
      const target = a.ref != null ? { selector: byRef().selector } : { label: a.label }
      const r = await act('fill', { ...target, value: a.text })
      if (!r) return DECLINED
      if (!a.submit) return { text: `Typed.${events(r)}` }
      const enter = await pressKeys('Enter', tools)
      return enter ? { text: `Typed. Pressed Enter.${events(r)}${events(enter)}` } : { text: `Typed, but not sent. ${DECLINED.text}` }
    }
    case 'press_key': {
      const r = await pressKeys(a.keys, tools)
      return r ? { text: `Pressed ${a.keys}.${events(r)}` } : DECLINED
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
      return { text: quote('the open tabs', r.tabs.map((t) => `${t.active ? '*' : ' '} [${t.tabId}] ${t.title} — ${t.url}`).join('\n')) }
    }
    case 'switch_tab': {
      if (a.url) {
        const url = address(a.url)
        if (!(await mayOpen(url))) return DECLINED
        const r = await cmd('openTab', { url })
        setTab(r.tabId)
        return { text: `Opened a new tab [${r.tabId}] and working there now.${r.blocked ? `\n${r.blocked}` : ''}` }
      }
      await ready()
      await chrome.tabs.update(Number(a.tabId), { active: true })
      setTab(Number(a.tabId))
      return { text: `Working in tab [${a.tabId}] now.` }
    }
    case 'request_approval':
      return (await ui.approve(unmarked(a.action), unmarked(a.details))) ? { text: 'Approved. Do exactly this action now.' } : DECLINED
    case 'ask_user': {
      const answer = await ui.ask(unmarked(a.question))
      hears(knows, answer)
      return { text: `The user answered: ${answer}` }
    }
    default:
      throw new Error(`Unknown tool ${c.name}`)
  }
}

/** Enter that would send, buy or delete something is confirmed like the click it stands for. → null when declined */
async function pressKeys(keys, { at, ui, cmd, act }) {
  if (/(?<![a-z])(enter|return|space)(?![a-z])/i.test(keys)) {
    const hit = await cmd('aim', at({ keys: String(keys), risky: RISKY.source }))
    if (hit.label && !(await ui.approve(`Press ${keys} (${hit.field ? `in "${hit.label}"` : `the page has a "${hit.label}" button`})`, ''))) return null
  }
  return act('pressKey', { keys })
}
