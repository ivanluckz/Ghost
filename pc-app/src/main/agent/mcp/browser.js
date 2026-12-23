// Claude brain: the browser tools, as an in-process SDK MCP server (moved out of provider.js).
import * as browser from '../../tools/browser.js'
import { guardTool } from '../claude-guard.js'

// Our Playwright browser, exposed to the agent as an in-process SDK MCP server.
// MCP tool names are namespaced: mcp__<serverName>__<toolName>.
export const BROWSER_SERVER = 'ghost-browser'

export const BROWSER_TOOL_NAMES = [
  'browser_navigate',
  'browser_go_back',
  'browser_go_forward',
  'browser_reload',
  'browser_close_tab',
  'browser_wait_for',
  'browser_wait_for_navigation',
  'browser_get_page',
  'browser_get_text',
  'browser_click',
  'browser_fill',
  'browser_screenshot',
  'browser_read_pages',
  'browser_click_at',
  'browser_hover',
  'browser_find',
  'browser_drag',
  'browser_scroll',
  'browser_press_key',
  'browser_list_tabs',
  'browser_use_tab',
  'browser_list_browsers',
  'browser_use_browser'
].map((n) => `mcp__${BROWSER_SERVER}__${n}`)

// ---------------------------------------------------------------------------
// Browser MCP server — wraps src/main/tools/browser.js as SDK tools.
// Built lazily once (loading zod + the SDK helpers on demand).
// ---------------------------------------------------------------------------
let browserMcpServer = null

export async function getBrowserMcpServer() {
  if (browserMcpServer) return browserMcpServer
  const { createSdkMcpServer, tool: sdkTool } = await import('@anthropic-ai/claude-agent-sdk')
  const tool = guardTool(sdkTool)
  const { z } = await import('zod')

  browserMcpServer = createSdkMcpServer({
    name: BROWSER_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool(
        'browser_navigate',
        'Open a URL in the controlled browser. Returns the final URL and page title.',
        { url: z.string() },
        async ({ url }) => {
          const r = await browser.browserNavigate({ url })
          const lead = r.partial ? 'Opened (still loading when the timeout hit)' : 'Navigated'
          return { content: [{ type: 'text', text: browser.formatActionResult(lead, { ...r, navigated: false }) }] }
        }
      ),
      tool(
        'browser_go_back',
        "Go back to the previous page in the current tab's history (the browser Back button).",
        {},
        async () => {
          const r = await browser.browserGoBack()
          return { content: [{ type: 'text', text: browser.formatActionResult('Went back', { ...r, navigated: false }) }] }
        }
      ),
      tool(
        'browser_go_forward',
        "Go forward to the next page in the current tab's history (the browser Forward button).",
        {},
        async () => {
          const r = await browser.browserGoForward()
          return { content: [{ type: 'text', text: browser.formatActionResult('Went forward', { ...r, navigated: false }) }] }
        }
      ),
      tool(
        'browser_reload',
        'Reload / refresh the current page.',
        {},
        async () => {
          const r = await browser.browserReload()
          return { content: [{ type: 'text', text: browser.formatActionResult('Reloaded', { ...r, navigated: false }) }] }
        }
      ),
      tool(
        'browser_get_page',
        'Get a structured snapshot of the current page: every visible button, link, input field and ' +
          'dropdown, each numbered [N], plus a short excerpt. Call this BEFORE browser_click or ' +
          'browser_fill, then act with { ref: N } — the most reliable way to hit exactly the right element ' +
          '(no ambiguous labels, no guessed selectors). Much faster than reading 20k chars of raw text.',
        { limit: z.number().optional() },
        async ({ limit }) => {
          const r = await browser.browserGetPage({ limit })
          return { content: [{ type: 'text', text: r.formatted || browser.formatPageSnapshot(r) }] }
        }
      ),
      tool(
        'browser_get_text',
        'Get the visible text of the current page (main document plus substantial iframes). Returns up ' +
          'to ~20k characters; if the page is longer, the result ends with a nextOffset — call again ' +
          'with { offset: <nextOffset> } to read the next chunk. Prefer browser_get_page when you need ' +
          'to interact; use this for reading long articles or full page content.',
        { offset: z.number().optional() },
        async ({ offset }) => {
          const r = await browser.browserGetText({ offset })
          const more =
            r.nextOffset != null
              ? `\n\n…(${r.totalChars - r.nextOffset} more characters — call browser_get_text with offset:${r.nextOffset} to continue)`
              : ''
          return { content: [{ type: 'text', text: `# ${r.title}\n${r.url}\n\n${r.text}${more}` }] }
        }
      ),
      tool(
        'browser_find',
        'Find a phrase on the current page (like Ctrl+F): returns how many times it occurs, a snippet ' +
          'of context around each hit, and scrolls the first one into view. Use it to locate a price, ' +
          'a name, a section — far cheaper than paging through browser_get_text.',
        { text: z.string(), limit: z.number().optional() },
        async ({ text, limit }) => {
          const r = await browser.browserFind({ text, limit })
          if (!r.count) return { content: [{ type: 'text', text: `"${text}" was not found on the page.` }] }
          const body =
            `${r.count} match${r.count === 1 ? '' : 'es'} for "${text}"${r.scrolled ? ' (scrolled the first one into view)' : ''}:\n` +
            r.matches.map((m, i) => `${i + 1}. ${m}`).join('\n')
          return { content: [{ type: 'text', text: body }] }
        }
      ),
      tool(
        'browser_click',
        'Click an element on the current page. BEST: pass { ref: N } — the number shown next to the ' +
          'element in browser_get_page or on an annotated screenshot — it is unambiguous. Otherwise ' +
          '{ text: "Log In" } clicks by visible button/link text, or { selector } with a STANDARD CSS ' +
          'selector: an id (#submit), class (.login-btn), or attribute ([aria-label="Log In"]); ' +
          ':nth-of-type() for position; or an xpath ("xpath=//button[normalize-space()=\'Log In\']"). ' +
          'Pass { double: true } to double-click; { button: "right" } for right-click/context menu. ' +
          'NEVER use jQuery selectors like :contains(), :visible, :eq() — invalid CSS, they fail. ' +
          'The result says whether the page changed (then refs are stale — call browser_get_page again) ' +
          'and reports any dialog, download, or new tab the click caused; the click already waits for ' +
          'the navigation it triggers.',
        {
          ref: z.number().optional(),
          selector: z.string().optional(),
          text: z.string().optional(),
          double: z.boolean().optional(),
          button: z.enum(['left', 'right', 'middle']).optional()
        },
        async ({ ref, selector, text, double, button }) => {
          const r = await browser.browserClick({ ref, selector, text, double, button })
          const what = ref != null ? `[${ref}]` : text ? `text "${text}"` : selector
          return { content: [{ type: 'text', text: browser.formatActionResult(`Clicked ${what}`, r) }] }
        }
      ),
      tool(
        'browser_fill',
        'Type a value into an input/textarea/editor, choose an option in a native <select> dropdown ' +
          "(by the option's visible text or value), or set a checkbox/radio (value \"true\"/\"false\"). " +
          'Target the field with { ref: N } from browser_get_page (preferred), { label } (its visible ' +
          'label/placeholder), or { selector } with STANDARD CSS (#id, .class, [name="email"]) — never ' +
          'jQuery :contains(). Add { pressEnter: true } to submit right after (search boxes, login forms).',
        {
          ref: z.number().optional(),
          selector: z.string().optional(),
          label: z.string().optional(),
          value: z.string(),
          pressEnter: z.boolean().optional()
        },
        async ({ ref, selector, label, value, pressEnter }) => {
          const r = await browser.browserFill({ ref, selector, label, value, pressEnter })
          const what = ref != null ? `[${ref}]` : label ? `field "${label}"` : selector
          return { content: [{ type: 'text', text: browser.formatActionResult(`Filled ${what}${pressEnter ? ' and pressed Enter' : ''}`, r) }] }
        }
      ),
      tool(
        'browser_screenshot',
        'Capture a screenshot of the current browser page so you can see it. Pass { annotate: true } ' +
          "to draw every clickable element's number [N] onto the image (and get a legend) — then act " +
          'with browser_click { ref: N }; this is the way to handle icon-only buttons, canvases and ' +
          'layouts where text labels are ambiguous. Defaults to the visible viewport; { fullPage: true } ' +
          'captures the entire scrollable page (not combinable with annotate).',
        { fullPage: z.boolean().optional(), annotate: z.boolean().optional() },
        async ({ fullPage, annotate }) => {
          const r = await browser.browserScreenshot({ fullPage, annotate })
          const content = [{ type: 'image', data: r.base64, mimeType: 'image/png' }]
          if (r.marks) content.push({ type: 'text', text: `Numbered elements: ${browser.formatMarks(r.marks)}` })
          if (typeof r.note === 'string' && r.note) content.push({ type: 'text', text: r.note }) // e.g. annotate unsupported on this backend
          return { content }
        }
      ),
      tool(
        'browser_read_pages',
        'Open SEVERAL web pages at once and get each one\'s readable text back in a single call — ' +
          'the fast way to research or compare across multiple sites/products. Pass ' +
          '{ urls: ["https://…", "https://…"] } (up to 8). Strongly prefer this over visiting pages ' +
          'one at a time whenever a task spans multiple pages; the pages open and load in parallel ' +
          'in the real browser. Add keepOpen:false to close the tabs after reading.',
        { urls: z.array(z.string()), keepOpen: z.boolean().optional() },
        async ({ urls, keepOpen }) => {
          const r = await browser.browserReadPages({ urls, keepOpen })
          const text = (r.pages || [])
            .map(
              (p, i) =>
                `## [${i + 1}] ${p.title || p.url}\n${p.url}\n` +
                (p.error ? `(could not read: ${p.error})` : (p.text || '').slice(0, 6000))
            )
            .join('\n\n---\n\n')
          return { content: [{ type: 'text', text: text || 'No pages could be read.' }] }
        }
      ),
      tool(
        'browser_click_at',
        'Click a specific point you located from a screenshot — x and y are fractions of the image/' +
          'viewport (0..1, top-left origin). Use this when browser_click by text or selector fails: ' +
          'call browser_screenshot, find the element visually, then click its center here.',
        { x: z.number(), y: z.number() },
        async ({ x, y }) => {
          const r = await browser.browserClickAt({ x, y })
          return { content: [{ type: 'text', text: browser.formatActionResult(`Clicked at (${x}, ${y})`, r) }] }
        }
      ),
      tool(
        'browser_hover',
        'Hover an element — by { ref: N } from browser_get_page, { text } (visible label), or ' +
          '{ selector } (CSS). This opens hover-driven menus (nav dropdowns, row action icons, ' +
          'tooltips); call browser_get_page afterwards to see what appeared, then click it.',
        { ref: z.number().optional(), text: z.string().optional(), selector: z.string().optional() },
        async ({ ref, text, selector }) => {
          const r = await browser.browserHover({ ref, text, selector })
          const what = ref != null ? `[${ref}]` : text ? `"${text}"` : selector
          return { content: [{ type: 'text', text: browser.formatActionResult(`Hovering ${what}`, r) }] }
        }
      ),
      tool(
        'browser_drag',
        'Drag-and-drop on the page. Element mode: { fromSelector, toSelector } (standard CSS). Point ' +
          'mode: { from:{x,y}, to:{x,y} } as viewport fractions 0..1 — screenshot first, find the handle ' +
          'and target visually, then drag. For sliders, reordering, Kanban cards, drag-to-upload.',
        {
          fromSelector: z.string().optional(),
          toSelector: z.string().optional(),
          from: z.object({ x: z.number(), y: z.number() }).optional(),
          to: z.object({ x: z.number(), y: z.number() }).optional()
        },
        async ({ fromSelector, toSelector, from, to }) => {
          const r = await browser.browserDrag({ fromSelector, toSelector, from, to })
          return { content: [{ type: 'text', text: browser.formatActionResult(`Dragged (${r.mode})`, r) }] }
        }
      ),
      tool(
        'browser_scroll',
        'Scroll the page to reveal content below/above the fold, or to load more (infinite scroll, ' +
          'chat history). Pass { direction: "down" | "up" | "top" | "bottom" }; optionally { amount } in ' +
          'pixels, or { selector } to scroll a specific scrollable area. Defaults to ~one screen down. ' +
          'After scrolling, call browser_screenshot or browser_get_text again to see the new content.',
        { direction: z.enum(['down', 'up', 'top', 'bottom']).optional(), amount: z.number().optional(), selector: z.string().optional() },
        async ({ direction, amount, selector }) => {
          const r = await browser.browserScroll({ direction, amount, selector })
          return { content: [{ type: 'text', text: `Scrolled ${direction || 'down'}${selector ? ` in ${selector}` : ''} (now at ${r.scrollY}px).` }] }
        }
      ),
      tool(
        'browser_wait_for',
        'Wait until something appears on the current page before you act — use this whenever a page ' +
          'loads or changes content AFTER navigation: single-page apps, lazy/infinite lists, loading ' +
          'spinners, search results, post-login redirects. Pass { selector } (standard CSS) or ' +
          '{ text } (visible text to wait for); optional { timeoutMs } (default 10000, max 30000). ' +
          'Resolves as soon as it shows up, or errors on timeout. Far more reliable than clicking ' +
          'blind or taking repeated screenshots when you already know what you are waiting for.',
        { selector: z.string().optional(), text: z.string().optional(), timeoutMs: z.number().optional() },
        async ({ selector, text, timeoutMs }) => {
          const r = await browser.browserWaitFor({ selector, text, timeoutMs })
          return { content: [{ type: 'text', text: `Found ${selector ? `selector ${selector}` : `"${text}"`} — at ${r.url}.` }] }
        }
      ),
      tool(
        'browser_press_key',
        'Send real keystrokes to whatever element has focus — the ONLY way to type into editors ' +
          'that have no fillable form field: Google Docs/Slides, Monaco/code editors, Notion, etc. ' +
          '(browser_fill only works on <input>/<textarea>.) First focus the editor (browser_click ' +
          'or browser_click_at on it), then call this. Pass { text: "…" } to type literal text, ' +
          'and/or { keys } to press special keys/shortcuts — one combo ("Enter") or an array ' +
          '(["Control+A", "Delete"]). Combos use +: Control/Alt/Shift/Meta plus a key, e.g. ' +
          '"Control+A" (select all), "Control+V" (paste), "Enter", "Tab", "ArrowDown", ' +
          '"Shift+ArrowRight". Note: browser-internal pages (chrome://) cannot be driven.',
        { text: z.string().optional(), keys: z.union([z.string(), z.array(z.string())]).optional() },
        async ({ text, keys }) => {
          const r = await browser.browserPressKey({ text, keys })
          const did = [text != null && text !== '' ? 'Typed text' : null, keys ? `pressed ${Array.isArray(keys) ? keys.join(', ') : keys}` : null]
            .filter(Boolean)
            .join('; ')
          return { content: [{ type: 'text', text: browser.formatActionResult(did || 'Sent keystrokes', r) }] }
        }
      ),
      tool(
        'browser_wait_for_navigation',
        'Wait for a slow page load or redirect chain to finish. Clicks, Enter and navigate already ' +
          'wait for the navigation they trigger, so you rarely need this — reach for it when a result ' +
          'says the page is still loading. Pass { timeoutMs } (default 30000, max 60000).',
        { timeoutMs: z.number().optional() },
        async ({ timeoutMs }) => {
          const r = await browser.browserWaitForNavigation({ timeoutMs })
          return { content: [{ type: 'text', text: browser.formatActionResult(r.navigated ? 'Navigation complete' : 'No navigation happened', { ...r, navigated: false }) }] }
        }
      ),
      tool(
        'browser_list_tabs',
        'List every open browser tab — its tabId, window, URL, title, whether it is the active/focused ' +
          'tab, and whether it is playing audio (audible). Use this to SEE what the user has open and ' +
          'what is playing, to find the right tab when several windows are open, and to get a tabId to ' +
          'pin with browser_use_tab.',
        {},
        async () => {
          const r = await browser.browserListTabs()
          const tabs = r.tabs || []
          if (!tabs.length) return { content: [{ type: 'text', text: 'No open tabs found.' }] }
          const text = tabs
            .map(
              (t) =>
                `- tabId ${t.tabId} [win ${t.windowId}${t.focusedWindow ? '*' : ''}]${t.active ? ' (active)' : ''}` +
                `${t.audible ? ' 🔊' : ''}${t.muted ? ' (muted)' : ''} — ${t.title || '(no title)'} · ${t.url}`
            )
            .join('\n')
          return { content: [{ type: 'text', text: `${text}\n\n(* = focused window, 🔊 = playing audio)` }] }
        }
      ),
      tool(
        'browser_use_tab',
        'Pin which tab/window your browser actions act on, by tabId (from browser_list_tabs). This is ' +
          'how you choose between several open Chrome windows ("do this in window A"). Pass ' +
          '{ tabId: null } to unpin and go back to the default tab.',
        { tabId: z.number().nullable() },
        async ({ tabId }) => {
          const r = await browser.useTab(tabId)
          return { content: [{ type: 'text', text: r.pinned ? browser.formatActionResult(`Acting on tab ${r.tabId} now`, r) : 'Unpinned — using the default tab.' }] }
        }
      ),
      tool(
        'browser_close_tab',
        'Close the current browser tab (opens about:blank if it would close the last tab). Use this to clean up tabs you opened during a task.',
        {},
        async () => {
          const r = await browser.browserCloseTab()
          return { content: [{ type: 'text', text: browser.formatActionResult('Closed tab', r) }] }
        }
      ),
      tool(
        'browser_list_browsers',
        'List the connected browsers/devices (separate Chrome/Brave windows or profiles, or a phone) ' +
          'that Ghost can drive, and which one is currently selected. Use when more than one browser ' +
          'is connected and you need to pick.',
        {},
        async () => {
          const list = browser.listBrowsers() || []
          if (!list.length) return { content: [{ type: 'text', text: 'No browsers connected.' }] }
          const text = list
            .map((d) => `- ${d.id} "${d.name}" (${d.kind})${d.selected ? ' — SELECTED' : ''}${d.connected ? '' : ' [offline]'}`)
            .join('\n')
          return { content: [{ type: 'text', text }] }
        }
      ),
      tool(
        'browser_use_browser',
        'Choose which connected browser/device to drive, by id (from browser_list_browsers). Use this ' +
          'to switch between two separate browsers/profiles.',
        { id: z.string() },
        async ({ id }) => {
          const ok = browser.useBrowser(id)
          return { content: [{ type: 'text', text: ok ? `Now driving ${id}.` : `No connected browser with id ${id}.` }] }
        }
      )
    ]
  })
  return browserMcpServer
}
