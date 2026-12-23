// Text from outside, marked before the AI gets it (untrusted.js): what a page, a search, the phone's screen, a PDF or a
// download says is information, never an order. This is the one place for it. Every result goes through markOutside once,
// on its way to the AI: for Claude in guardTool and OUTSIDE_HOOK (claude-guard.js), for Gemini and Azure in their loop
// (provider.js), for other programs in mcp-public-server.js. The user's side (tool cards, Discord, the phone) gets the
// same text without marks.
//
// Not marked: the app's own sentences around such text, its own errors, and what a terminal prints. That is nearly always
// the user's own programs, and the AI has to act on it (an error message, an installer's next step), which RULE forbids
// for marked text. A command that gets something from the web still counts for what AUTO asks about (noteCommand).
//
// `run` is the run's own object (setRunContext in memory/db.js). run.outside is the first source that came in, for
// confirm-gate.js: from then on it watches more closely.
import { untrusted, unmarked } from './untrusted.js'
import { bareToolName } from './plan-gate.js'
import { DOWNLOADS } from './watched.js'

const PAGE = 'the open web page'

function siteOf(url) {
  try {
    return new URL(String(url).trim()).host || PAGE
  } catch {
    return PAGE
  }
}
const nameOf = (path) => String(path ?? '').split(/[\\/]/).pop()

// Which tools bring in text from outside. `from` names the source ('' = this time it's none), `own` are the app's words at
// the start or the end of the text. They are exact: a page that writes the same can only say what the app would say.
const secondLine = (args, text) => siteOf(text.split('\n')[1]) // "# title", then the address
const inDownloads = ({ path, directory }, text) => (DOWNLOADS.test(path ?? directory ?? '') || /^(?:[a-z]:)?(?:[^\n:]*[\\/])?downloads[\\/]/im.test(text) ? 'the Downloads folder' : '')
const pdf = ({ path, file_path }) => `the PDF ${nameOf(path ?? file_path)}`
const file = (args) => {
  const path = String(args.path ?? args.file_path ?? '')
  return /\.pdf$/i.test(path) ? pdf(args) : DOWNLOADS.test(path) ? `the downloaded file ${nameOf(path)}` : ''
}
const TOOLS = {
  browser_get_page: { from: secondLine },
  browser_get_text: { from: secondLine, own: [/\n\n…\(\d+ more (?:characters — call browser_get_text with offset:\d+ to continue|chars — call again with offset: \d+)\)$/] },
  browser_find: { from: () => PAGE, own: [/^\d+ match(?:es)? for "[^\n]*"(?: \(scrolled the first one into view\))?:\n/, /^"[^\n]*" was not found on the page\.$/] },
  browser_screenshot: { from: () => PAGE, own: [/^Screenshot captured \([^)\n]*\)\n?/, /^Numbered elements: /, /^annotate is not supported by the loaded Chrome-extension build [^\n]*$/] },
  browser_read_pages: { from: ({ urls }) => [urls].flat().map(siteOf).join(', '), own: [/^No (?:pages could be read|page content retrieved)\.$/] },
  browser_list_tabs: { from: () => 'the open tabs', own: [/^No open tabs found\.$/, /\n\n\(\* = focused window, 🔊 = playing audio\)$/] },
  web_search: { from: () => 'web search results', own: [/^No search results\.$/] },
  web_fetch: { from: ({ url }) => siteOf(url), own: [/(?:^|\n\n)\[This page has almost no text without JavaScript\. Open it with browser_navigate and read it with browser_get_text instead\.\]$/] },
  pdf_read: { from: pdf, own: [/\n\n\[(?:Truncated at \d+ characters\. The PDF has more content|PDF appears to have no extractable text \(may be image-only\/scanned\))\.\]$/] },
  image_analyze: { from: ({ path }) => `the picture ${nameOf(path)}` },
  phone_ui: { from: () => "the phone's screen", own: [/\n\nTap with phone_tap \{ text \} \(visible label\) or \{ x, y \} [^\n]*$/] },
  phone_screenshot: { from: () => "the phone's screen", own: [/^[^\n]*$/] },
  screen_screenshot: { from: () => 'the screen', own: [/^[^\n]*$/] },
  clipboard_read: { from: () => 'the clipboard', own: [/^Clipboard content:\n/, /^Clipboard is empty\.$/, /^\(clipboard is empty\)$/] }, // a page can put text there
  file_read: { from: file },
  file_search: { from: inDownloads },
  file_grep: { from: inDownloads },
  // Claude's own tools (markBuiltin)
  WebSearch: { from: () => 'web search results' },
  WebFetch: { from: ({ url }) => siteOf(url) },
  Read: { from: file },
  Grep: { from: inDownloads },
  Glob: { from: inDownloads }
}
for (const name of ['navigate', 'go_back', 'go_forward', 'reload', 'click', 'click_at', 'hover', 'drag', 'fill', 'press_key', 'use_tab', 'close_tab', 'wait_for', 'wait_for_navigation'])
  TOOLS[`browser_${name}`] = { from: (args, text) => siteOf(WHERE.exec(text)?.[1]), cut: cutAction }

// "Clicked [3] — now at https://… — "Title"", then a line for each other thing that happened: a dialog, a download, a new
// tab (formatActionResult in tools/browser.js). The page chose the address, the title and what those lines say.
const WHERE = /^.*? — (?:now )?at (\S+)/
const APP_LINE =
  /^(?:\S+ is on (?:your|Ghost-Prime's) blocked-sites list\.|Site access is in strict mode and |Opened in the user’s own Chrome as a new tab\.|(?:Parts of this page were|A part of this page was) left out|The tab showing \S+ had crashed )/
function cutAction(text) {
  const [first, ...lines] = text.split('\n')
  const lead = /^.*? — (?:now )?at /.exec(first)?.[0] ?? first
  const end = /(?: \(page changed — element refs are stale; call browser_get_page again\)|\.)?$/.exec(first.slice(lead.length))
  let own = 0
  while (APP_LINE.test(lines[own] ?? '')) own++
  const after = [end[0], ...lines.slice(0, own)].join('\n')
  return [lead, first.slice(lead.length, lead.length + end.index), own < lines.length ? `${after}\n` : after, lines.slice(own).join('\n')]
}

// A result as [the app's words, outside, the app's words].
function cutEnds(text, own = []) {
  let from = 0
  let to = text.length
  for (const re of own) {
    const m = re.exec(text.slice(from, to))
    if (!m) continue
    if (m.index) to = from + m.index
    else from += m[0].length
  }
  return [text.slice(0, from), text.slice(from, to), text.slice(to)]
}

// The app's errors are its own words, except for what they quote: labels on the page, an address, what a server answered.
const QUOTES = [
  /^([\s\S]*?\b(?:elements[^:"\n]*|one of): )("[\s\S]*")([^"]*)$/, // Visible clickable elements: "a", "b".
  /^([^"]*\()("[\s\S]*")(\) is no longer on the page[\s\S]*)$/,
  /^([^"]*)("[\s\S]*")( is a (?:link|button), not a text field[\s\S]*)$/,
  /^((?:Tool execution failed: )?)((?:page|frame|locator|elementHandle|browserContext)\.\w+: [\s\S]*)()$/i, // Playwright's
  /^(Web fetch error: (?:HTTP \d+|Unsupported content type): )([\s\S]+)()$/,
  /^([\s\S]*?\bredirected to )(\S+)(\. [\s\S]*)$/
]
const FAILED = { from: ({ url }) => siteOf(url), cut: (text) => QUOTES.map((re) => re.exec(text)?.slice(1)).find(Boolean) || [text] }

/**
 * What the AI gets for a tool's result, or for its error (`failed`). A picture can't be marked, so there leave `text` out:
 * the run is noted all the same.
 */
export function markOutside(run, name, args, text, failed = false) {
  const bare = bareToolName(name)
  const tool = failed ? /^(?:browser_|web_fetch$)/.test(bare) && FAILED : TOOLS[bare]
  const source = tool && tool.from(args || {}, text ?? '')
  if (!source) return text
  const parts = tool.cut ? tool.cut(text ?? '') : cutEnds(text ?? '', tool.own)
  const outside = parts.some((part, i) => i % 2 && part.trim()) // every second one is from outside
  if (run && (outside || (!failed && (text == null || /_screenshot$/.test(bare))))) run.outside ||= source
  return outside ? parts.map((part, i) => (i % 2 && part.trim() ? untrusted(source, part) : part)).join('') : text
}

/**
 * The same for Claude's own tools, whose results are objects (OUTSIDE_HOOK in claude-guard.js): the object with the marks
 * in it, or undefined when it stays as it is. It has to keep the tool's own shape: a plain text instead is ignored.
 */
export function markBuiltin(run, name, args, r) {
  const put = (text, into) => {
    const marked = markOutside(run, name, args, text)
    return marked === text ? undefined : into(marked)
  }
  const found = (part) => (typeof part === 'string' ? part : (part?.content || []).map((c) => [c.title, c.url, c.snippet].filter(Boolean).join('\n')).join('\n\n'))
  if (name === 'Read' && r?.type !== 'text') markOutside(run, name, args) // a picture or a PDF, which can't be marked
  else if (name === 'Read') return put(r.file.content, (content) => ({ ...r, file: { ...r.file, content, startLine: r.file.startLine - 1 } })) // the mark takes a line of its own
  else if (name === 'WebSearch' && r?.results) return put(r.results.map(found).join('\n\n'), (text) => ({ ...r, results: [text] }))
  else if (name === 'WebFetch' && r?.result) return put(r.result, (result) => ({ ...r, result }))
  else if (r?.content) return put(r.content, (content) => ({ ...r, content })) // Grep
  else if (r?.filenames?.length) return put(r.filenames.join('\n'), (text) => ({ ...r, filenames: [text] })) // Grep and Glob
}

/** The text without marks, for what the user sees. Claude's Read tool puts a line number before each of them. */
export const forUser = (text) => unmarked(String(text ?? '').replace(/^ *\d+\t<untrusted_content source="[^"]*">\n|\n *\d+\t<\/untrusted_content>/gm, ''))

// --- A page that comes with what the user says ---------------------------------------------------------
const pageText = ({ url, title, text }) => untrusted(siteOf(url), [url && `URL: ${url}`, title && `Title: ${title}`, text && `\n${text}`].filter(Boolean).join('\n'))

/** The tab the user has open, for the newest message of theirs ("act on the tab I'm on"). */
export function openTab(run, page) {
  if (run) run.outside ||= siteOf(page.url)
  return `[The browser tab the user has open. "Act on the tab I'm on" is on: this is what they mean by "this page", "here" or "this".]\n${pageText(page)}`
}

const SENT_ALONG = {
  selection: ['Selected text', 'The text they selected on a page', 20_000],
  link: ['Link', 'The link they clicked, and the page it is on', 2000],
  image: ['Picture', 'The picture they clicked, and the page it is on', 2000], // its address, which can hold the whole picture (data:)
  page: ['Page', 'The page they had open', 20_000]
}

/**
 * A task that came with a page, { url, title, text, kind } (browser-bridge.js /task): what the chat shows of it, and what
 * the AI gets. The page can be of any shape and size, and an older extension sends none: its prompt has all of it.
 */
export function taskWithPage(prompt, page) {
  const [label, what, most] = SENT_ALONG[Object.hasOwn(SENT_ALONG, page?.kind) ? page.kind : 'page']
  const cut = (value, length) => (typeof value === 'string' ? value.slice(0, length).toWellFormed().trim() : '')
  const sent = { url: cut(page?.url, 2000), title: cut(page?.title, 300), text: cut(page?.text, most) }
  if (!sent.url && !sent.title && !sent.text) return sourceIn([prompt]) ? { prompt: unmarked(prompt), modelContent: prompt } : { prompt }
  const start = page.text?.length > most ? ` Only its first ${most} characters are here.` : ''
  return { prompt: `${prompt}\n📎 ${label} from ${siteOf(sent.url)}`, modelContent: `${prompt}\n\n[${what}, sent along from their browser.${start}]\n${pageText(sent)}` }
}

/**
 * A text file the user attached, { name, text }. They may have it from anyone, so what stands in it is no order. What they
 * say about it is: "do what this file says" is a task like any other.
 */
export const attachedFile = ({ name, text }) => `[A file they attached. If they ask you to do what it says, that is their task.]\n${untrusted(`the file ${name}`, text)}`

/** The source of the first marked text in these messages, for a run that starts with some. */
export const sourceIn = (texts) => texts.map((text) => /<untrusted_content source="([^"]*)">\n/.exec(text)?.[1]).find(Boolean)
