// Loads this extension into Playwright's Chromium and runs the side panel's own agent against a
// fake Gemini, a fake Claude and a stand-in Azure resource (no real API calls, nothing leaves this
// computer): a scripted task reads a page, types, clicks, gets an approval card for "Send message",
// and reads the result. Azure is set up through the real form, with what can go wrong there.
// Run from the Ghost-Prime Browser folder (it has Playwright): node ../extension/test/agent-check.mjs
import http from 'node:http'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fakeAzure, KEY } from '../../shared/test/fake-azure.mjs'
import { httpsFront } from './https-front.mjs'
const require = createRequire(new URL('../../browser/package.json', import.meta.url).pathname)
const { chromium } = require('playwright')
const EXT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
let pass = 0, fail = 0
const check = (n, ok, x = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + String(x).slice(0, 300) : ''}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const page = `<!doctype html><title>Form test</title><input id=name placeholder="Name"><button onclick="out.textContent='hello '+document.getElementById('name').value">Go</button>
<button onclick="out2.textContent='sent'">Send message</button><p id=out></p><p id=out2></p>`
// Buttons with the same words, a link with two lines, and one button that changes what it says.
const shop = `<!doctype html><title>Shop</title><p id=out></p><button onclick="out.textContent+='one;'">Add to cart</button><button onclick="out.textContent+='two;'">Add to cart</button>
<a href="#hub"><b>USB-C hub</b><br>shop.example</a><button onclick="if(this.textContent==='Next')this.textContent='Pay 5 EUR';else out.textContent+='paid;'">Next</button>`
// What a page can send, order and delete, behind more buttons than get_page lists. A word that isn't known is asked about by the page itself.
const WORDS = ['Remove', 'Empty trash', 'Cancel order', 'Löschen', 'Envoyer', 'Ohereza']
const act = (what) => `onclick="out.textContent+='${what};'"`
const risks = `<!doctype html><meta charset=utf-8><title>Risks</title><p id=out></p>${'<button>More</button>'.repeat(70)}
<form onsubmit="out.textContent+='sent;';return false"><input placeholder="Say something"><button>Send</button></form>
<div><textarea aria-label="Your status" onkeydown="if(event.key==='Enter'&&event.ctrlKey)out.textContent+='posted;'"></textarea><button ${act('posted')}>Post</button></div>
<input type=search placeholder="Find" onkeydown="if(event.key==='Enter')out.textContent+='searched;'">
<button ${act('ordered')}>Place your order</button>${WORDS.map((w) => `<button ${act(w)}>${w}</button>`).join('')}
<button onclick="if(confirm('Give up your seat?'))out.textContent+='gave up;'">Give up</button>`
const chat = `<!doctype html><title>Chat</title><p id=out></p><div contenteditable=true role=textbox aria-label="Message @mum" onkeydown="if(event.key==='Enter')out.textContent+='sent;'">.</div>`
const letter = '<!doctype html><title>Letter</title><textarea>two hours of work</textarea>'
// Scripted model: get_page → type + click Go → click "Send message" → get_text → answer.
const seen = { anthropic: [], gemini: [], refused: [] }
function script(turn, lastResult) {
  if (turn === 0) return [{ name: 'get_page', args: {} }]
  const ref = (label) => Number((lastResult.match(new RegExp(`\\[(\\d+)\\] [a-z()]+ "${label}`)) || [])[1])
  if (turn === 1) return [{ name: 'type', args: { ref: ref('Name'), text: 'Ivan' } }, { name: 'click', args: { ref: ref('Go') } }]
  if (turn === 2) return [{ name: 'click', args: { text: 'Send message' } }]
  if (turn === 3) return [{ name: 'get_text', args: {} }]
  return null
}
// Like the real Claude: its thinking is only good in the conversation it was thought in.
const seal = (j, i) => createHash('sha256').update(JSON.stringify([j.system, j.tools, j.messages.slice(0, i)])).digest('hex').slice(0, 16)
const looks = (j) => j.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result' && Array.isArray(b.content)).length
let grudge = false // refuse all thinking once, whatever it says: another account's key, for example
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', '*')
    if (req.method === 'OPTIONS') return res.end()
    const j = body ? JSON.parse(body) : {}
    if (req.url.startsWith('/v1/messages')) {
      seen.anthropic.push({ headers: req.headers, body: j })
      const refuse = (message) => { seen.refused.push(message); res.statusCode = 400; res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } })) }
      if (j.messages.some((m) => m.role === 'assistant' && !m.content.length)) return refuse('messages: all messages must have non-empty content')
      const thought = j.messages.flatMap((m, i) => (m.role === 'assistant' ? m.content.filter((b) => b.type === 'thinking').map((b) => b.signature === seal(j, i)) : []))
      if (thought.includes(false) || (grudge && thought.length)) { grudge = false; return refuse('messages.1.content.0: Invalid `signature` in `thinking` block: it is bound to a different conversation.') }
      const last = j.messages.at(-1)
      const asked = j.messages.findLast((m) => typeof m.content === 'string')
      const turn = j.messages.slice(j.messages.lastIndexOf(asked)).filter((m) => m.role === 'assistant').length
      const thinking = { type: 'thinking', thinking: '', signature: seal(j, j.messages.length) }
      if (/decline/.test(asked.content)) return res.end(JSON.stringify({ content: [], stop_reason: 'refusal' }))
      if (/look around/.test(asked.content)) {
        return res.end(JSON.stringify(turn < 7 ? { content: [thinking, { type: 'tool_use', id: `look${j.messages.length}`, name: 'screenshot', input: {} }], stop_reason: 'tool_use' } : { content: [thinking, { type: 'text', text: 'Looked around.' }], stop_reason: 'end_turn' }))
      }
      const lastResult = Array.isArray(last.content) ? last.content.map((c) => (typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(''))).join('\n') : ''
      const calls = script(turn, lastResult)
      if (!calls) return res.end(JSON.stringify({ content: [{ type: 'text', text: `Done: ${lastResult.includes('hello Ivan') && lastResult.includes('sent') ? 'form OK' : 'form missing'}` }], stop_reason: 'end_turn' }))
      return res.end(JSON.stringify({ content: [thinking, ...calls.map((c, i) => ({ type: 'tool_use', id: `tu${turn}_${i}`, name: c.name, input: c.args }))], stop_reason: 'tool_use' }))
    }
    const m = req.url.match(/^\/v1beta\/models\/([^:]+):generateContent/)
    if (m) {
      seen.gemini.push({ headers: req.headers, body: j, model: m[1] })
      const turn = j.contents.filter((c) => c.role === 'model').length
      const last = j.contents.at(-1)
      const lastResult = (last.parts || []).map((p) => p.functionResponse?.response?.result || p.functionResponse?.response?.error || '').join('\n')
      const calls = script(turn, lastResult)
      if (!calls) return res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: `Done: ${lastResult.includes('hello Ivan') && lastResult.includes('sent') ? 'form OK' : 'form missing'}` }] }, finishReason: 'STOP' }] }))
      return res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: calls.map((c, i) => ({ functionCall: { name: c.name, args: c.args }, ...(i === 0 ? { thoughtSignature: 'ts' + turn } : {}) })) } }] }))
    }
    if (req.url.startsWith('/v1beta/models')) return res.end(JSON.stringify({ models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }] }))
    const html = { '/form': page, '/shop': shop, '/risks': risks, '/chat': chat, '/letter': letter }[req.url]
    if (html) { res.setHeader('Content-Type', 'text/html'); return res.end(html) }
    if (req.url === '/never') return // a page that doesn't finish loading
    res.statusCode = 404; res.end('{}')
  })
}).listen(0, '127.0.0.1')
await new Promise((r) => server.once('listening', r))
const base = `http://127.0.0.1:${server.address().port}`

// Azure's model does the same task, but looks before it reads and once more at the end (three screenshots in all).
const az = await fakeAzure({
  script: (turn, last) => {
    const calls = script(turn, last)
    if (!calls) return `Done: ${last.includes('hello Ivan') && last.includes('sent') ? 'form OK' : 'form missing'}`
    const look = { name: 'screenshot', args: {} }
    return turn === 0 ? [look, ...calls] : turn === 3 ? [look, look, ...calls] : calls
  }
})
const front = await httpsFront(new URL(az.base).origin)
const HOSTS = ['my-res.openai.azure.com', 'gw.example', 'other.example'].map((h) => `MAP ${h} 127.0.0.1:${front.port}`)

const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-ext-'))
const ctx = await chromium.launchPersistentContext(prof, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-proxy-server', '--ignore-certificate-errors',
    `--host-resolver-rules=${[...HOSTS, 'MAP * ~NOTFOUND', 'EXCLUDE 127.0.0.1', 'EXCLUDE localhost'].join(' , ')}`]
})
try {
  let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 10000 })
  const id = sw.url().split('/')[2]
  const badge = await sw.evaluate(() => chrome.action.getBadgeText({}))
  check('standalone: no "not connected" badge', badge === '', JSON.stringify(badge))

  /** A page to work on and a side panel for it; with free: true the panel follows the tab the user looks at, as in Chrome. */
  async function open(path = '/form', { free = false } = {}) {
    const web = await ctx.newPage()
    await web.goto(base + path)
    const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u })).at(-1).id, base + path)
    const panel = await ctx.newPage()
    await panel.setViewportSize({ width: 360, height: 724 }) // the size Chrome opens the side panel with
    await panel.goto(`chrome-extension://${id}/sidepanel.html${free ? '' : `?tab=${tabId}`}`)
    await panel.waitForSelector('#box')
    if (free) await web.bringToFront()
    return { web, panel, close: async () => { await panel.close(); await web.close() } }
  }

  /** The task, start to end, with the checks every provider has to pass. */
  async function task(name, { web, panel }) {
    await panel.fill('#box', 'Fill my name in as Ivan, press Go, then send the message')
    await panel.click('#send')
    const cardSeen = await panel.waitForSelector('.gp-approve button:has-text("Approve")', { timeout: 15000 }).then(() => true, () => false)
    check(`${name}: risky click asks for approval`, cardSeen)
    if (cardSeen) await panel.click('.gp-approve button:has-text("Approve")')
    await panel.waitForSelector('.gp-msg-agent', { timeout: 20000 }).catch(() => {})
    const answer = await panel.locator('.gp-msg-agent').last().textContent().catch(() => '')
    const steps = await panel.locator('.gp-step').allTextContents()
    const unfinished = await panel.locator('.gp-step.is-fail, .gp-step.is-run').count()
    check(`${name}: task runs to the end in the real page`, /form OK/.test(answer), `${answer} | steps: ${steps.join(' / ')}`)
    check(`${name}: the page really changed`, (await web.textContent('#out')) === 'hello Ivan' && (await web.textContent('#out2')) === 'sent')
    check(`${name}: steps shown, all done`, steps.length >= 5 && unfinished === 0 && (await panel.locator('.gp-step.is-done').count()) === steps.length, steps.join(' / '))
  }

  // Whatever moves has the glass drawn again in every frame, so a panel that only stands open keeps still.
  const idle = await open()
  await sleep(1000)
  const moving = await idle.panel.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName || a.transitionProperty))
  check('at rest nothing in the panel moves', !moving.length, moving.join(' '))
  await idle.close()

  for (const provider of ['gemini', 'anthropic']) {
    await sw.evaluate(async ({ provider, base }) => chrome.storage.local.set({ brain: provider, [`${provider}Key`]: 'test-key', apiBase: base }), { provider, base })
    const at = await open()
    await task(provider, at)
    const reqs = seen[provider]
    if (provider === 'anthropic') {
      const h = reqs[0].headers
      check('anthropic: key + browser-access headers, model, tools', h['x-api-key'] === 'test-key' && h['anthropic-dangerous-direct-browser-access'] === 'true' && reqs[0].body.model === 'claude-opus-5-6' && reqs[0].body.cache_control?.type === 'ephemeral' && reqs[0].body.tools.length === 14)
      const r2 = reqs[2].body.messages
      check('anthropic: thinking blocks sent back unchanged, results in one user message', r2[1].content[0].type === 'thinking' && r2[1].content[0].signature && !seen.refused.length && r2[4].content.length === 2 && r2[4].content.every((c) => c.type === 'tool_result'))

      // The same chat goes on. A long look around may not edit what Claude thought about, and screenshots may not pile up.
      const say = async (text, answer) => {
        const n = await at.panel.locator('.gp-msg-agent').count()
        await at.panel.fill('#box', text)
        await at.panel.click('#send')
        return at.panel.waitForFunction(([n, answer]) => [...document.querySelectorAll('.gp-msg-agent')].slice(n).some((m) => m.textContent.includes(answer)), [n, answer], { timeout: 30000 }).then(() => true, () => false)
      }
      let from = reqs.length
      check('anthropic: seven screenshots in one task', await say('look around', 'Looked around.'), await at.panel.locator('.gp-note-err').allTextContents())
      const pictures = reqs.slice(from).map((r) => looks(r.body))
      check('anthropic: never more than four of them in a request', Math.max(...pictures) === 4 && pictures.at(-1) < 4, pictures.join(' '))
      check('anthropic: and nothing Claude thought about was edited', !seen.refused.length, seen.refused.join(' | '))
      grudge = true
      check('anthropic: thinking it no longer accepts is left out, once', await say('look around', 'Looked around.') && seen.refused.length === 1, seen.refused.join(' | '))
      check('anthropic: a refusal is told', await say('please decline', 'Claude declined this request.'))
      check('anthropic: and the chat goes on after it', await say('look around', 'Looked around.') && seen.refused.length === 1, seen.refused.join(' | '))
    } else {
      check('gemini: key header, model, tools', reqs[0].headers['x-goog-api-key'] === 'test-key' && reqs[0].model === 'gemini-3.8-flash' && reqs[0].body.tools[0].functionDeclarations.length === 14)
      check('gemini: thought signature sent back, function responses answered', reqs[1].body.contents[1].parts[0].thoughtSignature === 'ts0' && reqs[2].body.contents.at(-1).parts.length === 2)
    }
    await at.close()
  }

  // ---------- Helpers for the parts below ----------
  const put = (values) => sw.evaluate((v) => chrome.storage.local.set(v), values)
  const use = async (values) => { await put(values); await at.panel.reload() }
  const stored = () => sw.evaluate(() => chrome.storage.local.get({ brain: null, azureBase: '', azureKey: '', azureModel: '' }))
  const V1 = 'https://my-res.openai.azure.com/openai/v1'
  const shown = [] // everything the form and the chat said, and the page's console: the key must be in none of it
  let at, said, sent // the open panel, what it said last, and how many requests there had been before
  /** One part of the checks. When it breaks off, the parts after it still run. */
  const part = (name, run) => {
    front.instead = null
    return run().catch((e) => check(`${name}: runs to the end`, false, e.stack))
  }
  const see = (selector) => at.panel.locator(selector).isVisible()
  /** Is it on the screen from top to bottom, without scrolling and with nothing over it? */
  const inView = (selector) => at.panel.evaluate((sel) => {
    const el = document.querySelector(sel)
    const r = el.getBoundingClientRect()
    return r.height > 0 && [r.top + 2, r.bottom - 2].every((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y)))
  }, selector)
  async function form(b = 'azure') {
    if (!(await see('#settings'))) await at.panel.click('#gear')
    if (!(await see(`#brain [data-value="${b}"][aria-checked="true"]`))) await at.panel.click(`#brain [data-value="${b}"]`)
  }
  /** Fills in these fields of the Azure form and presses Save. → what the form says then */
  async function save(fields = {}) {
    await form()
    for (const [field, value] of Object.entries(fields)) await at.panel.fill(`#${field}`, value)
    await at.panel.click('#save')
    const said = await at.panel.waitForFunction(() => document.getElementById('saved').textContent.replace(/^Checking.*/, ''), null, { timeout: 15000 }).then((h) => h.jsonValue(), () => 'nothing')
    shown.push(said)
    return said
  }
  const closed = () => at.panel.waitForSelector('#settings', { state: 'hidden', timeout: 15000 })
  async function forget() {
    await at.panel.click('#forget')
    await at.panel.waitForFunction(() => document.getElementById('saved').textContent === 'Key removed')
  }
  /** Sends a message and waits for what ends the turn. → the text of that */
  async function say(text, meanwhile) {
    const ends = at.panel.locator('.gp-msg-agent, .gp-note-err, .gp-note-line')
    const n = await ends.count()
    await at.panel.fill('#box', text)
    await at.panel.click('#send')
    await meanwhile?.()
    await ends.nth(n).waitFor({ timeout: 15000 })
    shown.push(await at.panel.locator('body').innerText())
    return ends.nth(n).innerText()
  }
  const impatient = () => at.panel.evaluate(() => { const real = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = () => real(400) })
  const hurry = () => at.panel.evaluate(() => { // five minutes pass in three seconds
    const [now, start, later] = [Date.now, Date.now(), setTimeout]
    Date.now = () => start + (now() - start) * 100
    window.setTimeout = (f, ms, ...x) => later(f, ms / 100, ...x)
  })
  const never = () => true // for front.instead: no answer at all

  // ---------- Azure: the form ----------
  await part('azure form', async () => {
    at = await open()
    for (const [what, fields, expected] of [
      ['no address', {}, /^Enter your Azure resource's address/],
      ['plain http', { address: 'http://my-res.openai.azure.com' }, /must start with https/],
      ['the key in the address field', { address: '0123456789abcdef0123456789abcdef' }, /^That looks like a key\./],
      ['no key', { address: 'my-res' }, /^Paste the resource's key too/],
      ['no deployment', { key: '••••••••' }, /^Type the deployment's name/],
      ['a key copied as dots', { deployment: 'plain' }, /^That can't be the key: it has characters in it that no key has/],
      ['wrong key', { key: 'wrong-key' }, /^Azure didn't accept the key/],
      ['wrong deployment', { key: KEY, deployment: 'missing' }, /^Azure has no deployment called "missing"/],
      ['not a chat model', { deployment: 'embed' }, /^"embed" can't chat/],
      ['a model without tools', { deployment: 'notools' }, /^"notools" can't use Ghost-Prime's tools/],
      ['an address that sends requests on', { deployment: 'moved' }, /^That address sends requests on to another site/],
      ['a resource that does not exist', { address: 'no-such-res', deployment: 'plain' }, /^Couldn't reach no-such-res\.openai\.azure\.com/]
    ]) {
      said = await save(fields)
      check(`azure form: ${what}`, expected.test(said), said)
    }
    check('azure form: the names in the picker fit', await at.panel.evaluate(() => [...document.querySelectorAll('#brain span')].every((x) => x.scrollWidth <= x.clientWidth)))
    check('azure form: nothing of that was saved', JSON.stringify(await stored()) === JSON.stringify({ azureBase: '', azureKey: '', azureModel: '', brain: 'anthropic' }))
    check('azure form: the key never followed the redirect', az.leaked.length === 0)

    await at.panel.fill('#address', 'https://my-res.cognitiveservices.azure.com/openai/deployments/plain/chat/completions?api-version=2025-01-01-preview')
    check('azure form: a Target URI fills in the deployment', (await at.panel.inputValue('#deployment')) === 'plain')
    check('azure form: right values are saved', (await save()) === 'Saved')
    await closed()
    const now = await stored()
    check('azure form: address, deployment and brain are kept', now.brain === 'azure' && now.azureBase === V1 && now.azureModel === 'plain' && now.azureKey === KEY)
    check('azure form: the welcome screen is ready then', (await see('#chips')) && !(await see('#emptySettings')), await at.panel.textContent('#mode'))
    await form()
    check('azure form: the saved key is not put back into the form', (await at.panel.inputValue('#key')) === '' && /^Saved/.test(await at.panel.getAttribute('#key', 'placeholder')))
    const busy = await save({ deployment: 'full' })
    check('azure form: too busy to test: saved, and it says so', /^Saved\. .*reached its limit.*couldn't be tested/.test(busy) && (await stored()).azureModel === 'full', busy)
    await sleep(800)
    check('azure form: that note stays on the screen', (await see('#settings')) && (await at.panel.textContent('#saved')) === busy)

    // Another address never gets the saved key, and one that isn't Microsoft's gets nothing before the user agrees.
    sent = front.seen.length
    said = await save({ address: 'other-res' })
    check('azure form: another resource needs its own key', /^The address changed, so paste its key too/.test(said) && front.seen.length === sent, said)
    for (const address of ['gw.example', 'https://my-res.openai.azure.com.gw.example', 'https://my-res.openai.azure.com:8443']) {
      said = await save({ address, key: KEY, deployment: 'plain' })
      check(`azure form: ${address} is refused at first`, /isn't one of Microsoft's/.test(said) && front.seen.length === sent && (await see('#trustRow')), said)
    }
    check('azure form: message, switch and Save are on the screen together', (await inView('#saved')) && (await inView('#trustRow')) && (await inView('#save')))
    await at.panel.click('#trustRow')
    await at.panel.fill('#address', 'gw.example')
    check('azure form: the switch counts for one address only', !(await see('#trustRow')) && /isn't one of Microsoft's/.test(await save()) && front.seen.length === sent)
    await at.panel.click('#trustRow')
    said = await save()
    check('azure form: with the switch on it is used', said === 'Saved' && (await stored()).azureBase === 'https://gw.example/openai/v1' && front.seen.at(-1) === 'POST gw.example/openai/v1/chat/completions', said)
    await closed()
    check('azure form: and remembered', (await save({ deployment: 'luna' })) === 'Saved' && !(await see('#trustRow')))
    await closed()
    await save({ address: 'other.example' })
    await at.panel.click('#trustRow')
    said = await save()
    check('azure form: another gateway needs its own key too', /^The address changed, so paste its key too/.test(said) && !front.seen.some((x) => x.includes('other.example')), said)
    await form('app')
    check('azure form: the switch goes away with another AI', !(await see('#trustRow')))

    // Leaving while Azure is being asked: what comes back later changes nothing.
    for (const [what, leave] of [['Back', '#cancel'], ['another AI', '#brain [data-value="anthropic"]'], ['removing the key', '#forget']]) {
      const before = { ...(await stored()), ...(leave === '#forget' ? { azureKey: '' } : {}) }
      let answer = null
      front.instead = (q, r) => (answer = r)
      await form()
      await at.panel.fill('#address', 'my-res')
      await at.panel.fill('#key', KEY)
      await at.panel.click('#save')
      for (let i = 0; i < 200 && !answer; i++) await sleep(50)
      const checking = await at.panel.textContent('#saved')
      await at.panel.click(leave)
      answer.writeHead(200, { 'content-type': 'application/json' }).end('{"choices":[{"message":{"content":"OK"}}]}')
      await sleep(400)
      check(`azure form: ${what} during the check: nothing is saved after that`, checking === 'Checking with Azure…' && JSON.stringify(await stored()) === JSON.stringify(before) && !/^Saved/.test(await at.panel.textContent('#saved')), JSON.stringify(before) !== JSON.stringify(await stored()) ? 'something was saved' : '')
      front.instead = null
    }
    await impatient()
    front.instead = never
    said = await save({ address: 'my-res', key: KEY })
    check('azure form: no answer at all', /^Azure didn't answer in time/.test(said), said)
    front.instead = null
    // Someone may have limited the extension to certain sites in Chrome's menu: then Save has Chrome ask, and takes no for an answer.
    await at.panel.evaluate(() => { chrome.permissions.request = async (what) => { window.asked = what.origins.join(); return false } })
    sent = front.seen.length
    said = await save({ address: 'my-res', key: KEY })
    check('azure form: Chrome does not allow the address', /^Ghost-Prime can't reach my-res\.openai\.azure\.com unless Chrome lets it/.test(said) && (await at.panel.evaluate(() => window.asked)) === 'https://my-res.openai.azure.com/*' && front.seen.length === sent, said)
    await at.close()
  })

  // ---------- Azure: the task ----------
  // "plain" does everything on Chat Completions, "astra" takes tools on the Responses API only, "blind" refuses
  // pictures, and "nosight" is an "astra" that refuses them as well.
  const pictures = (r) => (r.body.messages || r.body.input).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => /image/.test(c.type)).map((c) => c.image_url.url || c.image_url)
  for (const [name, sees] of [['plain', true], ['astra', true], ['blind', false], ['nosight', false]]) {
    await part(`azure (${name})`, async () => {
      await put({ brain: 'azure', azureBase: V1, azureKey: KEY, azureModel: name })
      at = await open()
      const from = az.seen.length
      await task(`azure (${name})`, at)
      const reqs = az.seen.slice(from)
      const last = reqs.at(-1)
      const paths = reqs.map((r) => r.path).join(' ')
      check(`azure (${name}): api-key header alone, deployment as the model, all tools`, reqs.every((r) => r.key === KEY && !r.auth && r.body.model === name && r.body.tools.length === 14))
      if (name === 'plain') check('azure (plain): one request per turn', paths === Array(5).fill('/chat/completions').join(' '), paths)
      if (name === 'astra') check('azure (astra): refused once, then on the Responses API', paths === ['/chat/completions', ...Array(5).fill('/responses')].join(' '), paths)
      if (sees) check(`azure (${name}): the newest two of three screenshots go along`, pictures(last).length === 2 && pictures(last).every((u) => /^data:image\/png;base64,iVBOR/.test(u)))
      else check(`azure (${name}): goes on without pictures and tells the model why`, pictures(last).length === 0 && JSON.stringify(last.body).split("you can't see pictures").length === 4 && last.path === (name === 'blind' ? '/chat/completions' : '/responses'), paths)
      if (name === 'plain') {
        const roles = last.body.messages.map((m) => m.role).join()
        check('azure (plain): screenshots follow after all results', roles === 'system,user,assistant,tool,tool,user,assistant,tool,tool,assistant,tool,assistant,tool,tool,tool,user', roles)
      }
      if (name === 'astra') {
        check('azure (astra): its thinking goes back with the calls', last.body.input.filter((i) => i.type === 'reasoning').length === 4 && last.body.store === false)
        // Another resource can't read the thinking of this one, and says so.
        const old = last.body.input.filter((i) => i.type === 'reasoning').map((i) => JSON.stringify(i.encrypted_content))
        front.instead = (q, r, body) => old.some((x) => body.includes(x)) && r.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"code":"invalid_encrypted_content","message":"The encrypted content for item rs_1 could not be verified."}}')
        await save({ address: 'gw.example', key: KEY })
        await at.panel.click('#trustRow')
        said = await save()
        await closed()
        sent = front.seen.length
        const answer = said === 'Saved' ? await say('Is it done?') : said
        check('azure (astra): the chat goes on with another resource, screenshots included', /form OK/.test(answer) && front.seen.length === sent + 1 && front.seen.at(-1) === 'POST gw.example/openai/v1/responses' && pictures(az.last()).length === 2, `${answer} | ${front.seen.slice(sent).join(' ')}`)
      }
      await at.close()
    })
  }

  // ---------- Azure: what can go wrong in a chat ----------
  await part('azure chat', async () => {
    at = await open()
    at.panel.on('console', (m) => shown.push(m.text()))

    await use({ brain: 'azure', azureBase: V1, azureKey: KEY, azureModel: 'strict' })
    said = await say('hello')
    check('azure chat: a refusal by the content filter is shown as one', /^Azure's content filter blocked this \(jailbreak\)/.test(said), said)
    await use({ azureModel: 'cut' })
    said = await say('hello')
    check('azure chat: an answer the filter stopped says so', /Azure's content filter stopped this answer/.test(said), said)
    await use({ azureModel: 'plain', azureKey: 'old-key' })
    said = await say('hello')
    check('azure chat: a key that no longer works', /^Azure didn't accept the key/.test(said), said)
    await use({ azureKey: KEY })
    let gone = false, doing
    for (const [what, instead] of [
      ['in the middle of a request', (q, r) => r.on('close', () => { gone = true })],
      ['while it waits for a busy Azure', (q, r) => r.writeHead(429, { 'retry-after': '30' }).end('{}')]
    ]) {
      front.instead = instead
      sent = front.seen.length
      const t = Date.now()
      said = await say('hello', async () => {
        for (let i = 0; i < 200 && front.seen.length === sent; i++) await sleep(50)
        await sleep(200)
        doing = await at.panel.textContent('#runSub')
        await at.panel.click('#send') // it is the stop button now
      })
      check(`azure chat: Stop works ${what}`, /^Stopped by you/.test(said) && Date.now() - t < 15000, said)
    }
    check('azure chat: Stop also ends the request itself', gone)
    check('azure chat: says how long it waits, and for what', doing === "Waiting 30 s. Azure's limit for this minute is reached", doing)
    await impatient()
    front.instead = never
    said = await say('hello')
    check('azure chat: no answer at all', /^Azure didn't answer within 4 minutes/.test(said), said)
    await at.panel.reload() // patient again
    await hurry()
    front.instead = (q, r, body) => body.includes('"role":"tool"') && q.socket.destroy()
    said = await say('hello')
    check('azure chat: the connection drops halfway and does not come back', /^Couldn't reach my-res\.openai\.azure\.com/.test(said) && (await at.panel.locator('.gp-step.is-done').count()) === 2, said)
    front.instead = (q, r) => r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: '<think>secret plan</think>Hello', tool_calls: front.broken ? undefined : [{ id: 'c1', type: 'function', function: { name: 'navigate', arguments: '{"url":' } }] } }] }, front.broken = true))
    await at.panel.reload()
    said = await say('hello')
    check("azure chat: arguments that aren't JSON do nothing, and the task goes on", /Hello$/.test(said) && !/secret plan/.test(said) && (await at.panel.locator('.gp-step.is-fail').count()) === 1 && at.web.url() === `${base}/form`, said)
    front.instead = null
    await at.panel.reload()
    await task('azure, after all that', at)
    await at.close()
  })

  // ---------- The screen starts afresh: so does what is behind it ----------
  await part('a fresh start', async () => {
    await put({ brain: 'azure', azureBase: V1, azureKey: KEY, azureModel: 'plain', anthropicKey: 'claude-key' })
    at = await open()
    for (const [what, leave, again] of [
      ['another AI and back', async () => { await form('anthropic'); await at.panel.click('#save'); await closed() }, {}],
      ['the key removed and added again', async () => { await form(); await forget() }, { key: KEY }]
    ]) {
      front.instead = null
      await at.panel.fill('#box', 'my old plan')
      await at.panel.click('#send')
      await at.panel.waitForSelector('.gp-approve', { timeout: 15000 })
      await leave()
      let body
      front.instead = (q, r, b) => { body = b; return r.writeHead(200, { 'content-type': 'application/json' }).end('{"choices":[{"message":{"content":"Hi"}}]}') }
      await save(again)
      await closed()
      const ended = !(await see('#runbar'))
      await say('hello')
      const roles = JSON.parse(body).messages.map((m) => m.role).join()
      check(`azure: ${what}: the old task has ended and isn't sent again`, ended && roles === 'system,user' && body.includes('hello') && !body.includes('my old plan'), `ended: ${ended}, sent: ${roles}`)
    }
    await at.close()
  })

  // ---------- The rest of the form ----------
  await part('settings', async () => {
    await sw.evaluate(() => chrome.storage.sync.set({ host: 'no-app.invalid' })) // not the PC app that may be running on this computer
    await put({ brain: 'azure', azureBase: V1, azureKey: KEY, azureModel: 'plain' })
    at = await open()
    const words = 'Let the Ghost-Prime PC app control this browser'
    const appControl = () => sw.evaluate(async () => (await chrome.storage.local.get('appControl')).appControl)
    await form()
    await at.panel.getByText(words).click()
    check("settings: a click on the words turns the PC app's switch on and opens no other page", (await at.panel.getByLabel(words).isChecked()) && !ctx.pages().some((p) => p.url().endsWith('/options.html')))
    said = await save({ key: 'wrong-key' })
    check('settings: that switch is saved, whatever is wrong with Azure', /^Azure didn't accept the key/.test(said) && (await appControl()) === true, said)
    await at.panel.click('#cancel')
    await form()
    check('settings: they open at the top', await inView('#brain'))
    await at.panel.getByText(words).click()
    await save()
    check('settings: and the switch goes off again', (await appControl()) === false)
    await at.close()
  })

  // ---------- Removing the key, and the popup ----------
  await part('removing the key', async () => {
    await put({ brain: 'azure', azureBase: V1, azureKey: KEY, azureModel: 'plain' })
    at = await open()
    const popup = async () => {
      const p = await ctx.newPage()
      await p.goto(`chrome-extension://${id}/popup.html?tab=${await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u + '/form' })).at(-1).id, base)}`)
      await p.waitForFunction(() => document.getElementById('note').textContent)
      const text = await p.textContent('#note')
      await p.close()
      return text
    }
    let note = await popup()
    check('popup: ready with an Azure key', /^Open the side panel and ask/.test(note), note)
    await form()
    await forget()
    const now = await stored()
    check('azure form: Remove the saved key removes just that', now.azureKey === '' && now.azureBase === V1 && now.azureModel === 'plain' && !(await see('#forget')))
    await at.panel.click('#cancel')
    check('azure: the welcome screen asks for it again', (await at.panel.textContent('#emptyMsg')) === 'Open Settings and paste your Azure address, key and deployment to start.' && !(await see('#chips')))
    note = await popup()
    check('popup: says what is missing', note === 'Open the side panel and add your Azure address, key and deployment in Settings to start.', note)
    await at.close()
  })
  check('azure: the key is in no message, page text, console line or address', shown.length > 40 && !shown.concat(front.seen).some((x) => x.includes(KEY)))

  // ---------- Gemini and Claude: their form is as before, minus two old mistakes ----------
  await part('the other forms', async () => {
    await put({ brain: 'anthropic', anthropicKey: '' })
    at = await open()
    await form('anthropic')
    check('claude form: key and model, nothing of Azure', (await see('#keyRow')) && (await see('#modelRow')) && !(await see('#addressRow')) && !(await see('#deploymentRow')) && !(await see('#trustRow')) && !(await see('#forget')))
    await at.panel.fill('#key', 'claude-key')
    const [model] = await at.panel.selectOption('#model', { index: 2 })
    await at.panel.click('#save')
    await closed()
    const claude = await sw.evaluate(() => chrome.storage.local.get(['anthropicKey', 'anthropicModel']))
    check('claude form: saved', claude.anthropicKey === 'claude-key' && claude.anthropicModel === model, model)
    check('claude form: the first key also turns the welcome screen around', (await see('#chips')) && !(await see('#emptySettings')))
    const lengths = [] // of the conversation in each request
    await at.panel.route('**/v1/messages', (r) => { lengths.push(r.request().postDataJSON().messages.length); return r.fulfill({ json: { content: [{ type: 'text', text: 'Hi' }], stop_reason: 'end_turn' } }) })
    await say('hello')
    for (const key of ['', 'claude-key']) {
      await form('anthropic')
      await at.panel.fill('#key', key)
      await at.panel.click('#save')
      await closed()
    }
    await say('hello again')
    check('claude form: so does one after the old key was removed, and that starts a new chat', lengths.join() === '1,1', lengths)
    await at.panel.route('**/v1beta/models?*', async (r) => { await sleep(500); await r.fulfill({ json: { models: [{ name: 'models/gemini-9', supportedGenerationMethods: ['generateContent'] }] } }).catch(() => {}) })
    await form('gemini')
    await form('anthropic')
    await sleep(800)
    const options = await at.panel.locator('#model option').allTextContents()
    check("claude form: Gemini's model list can't arrive in it later", options.length > 1 && options.every((o) => o.startsWith('claude-')) && (await at.panel.inputValue('#key')) === 'claude-key', options.join())
    await form('gemini')
    check('gemini form: lists the models of its key', await at.panel.locator('#model option', { hasText: 'gemini-9' }).waitFor({ state: 'attached', timeout: 5000 }).then(() => true, () => false))
    await at.close()
  })

  // ---------- Who decides: the user ----------
  // Claude as each part needs it: its n-th answer is answers[n], a list of [tool, input] or a text, or a function of
  // what the tools said last that returns one (or null, when it has dealt with the request itself).
  let answers, got
  const claude = (...list) => { answers = list; got = [] }
  async function withClaude(path, how) {
    await put({ brain: 'anthropic', anthropicKey: 'claude-key', anthropicModel: 'claude-opus-5-6' })
    at = await open(path, how)
    await at.panel.route('**/v1/messages', async (r) => {
      const { messages } = r.request().postDataJSON()
      const next = answers[got.push(messages) - 1] ?? 'Done'
      const told = [messages.at(-1).content].flat().map((c) => c.content ?? c).join('\n')
      const say = typeof next === 'function' ? await next(told, r) : next
      if (say) await r.fulfill({ json: { content: typeof say === 'string' ? [{ type: 'text', text: say }] : say.map(([name, input], i) => ({ type: 'tool_use', id: `t${got.length}_${i}`, name, input })), stop_reason: 'end_turn' } }).catch(() => {})
    })
  }
  const out = () => at.web.textContent('#out')
  /** For say(): answers the cards that come up. asked: what they wanted. */
  let asked = []
  const answer = (button, times = 1) => async () => {
    asked = []
    for (let i = 0; i < times; i++) {
      const card = at.panel.locator('.gp-approve')
      await card.waitFor({ timeout: 15000 })
      asked.push((await card.locator('.gp-approve-item, .gp-approve-desc, dd').allInnerTexts()).join(' | '))
      await card.getByRole('button', { name: button }).dispatchEvent('click') // the panel may be behind another tab, where click() waits forever
    }
  }

  await part('numbers', async () => {
    await withClaude('/shop')
    const ref = (told, label) => Number(told.match(new RegExp(`.*\\[(\\d+)\\] \\w+ "${label}`, 's'))[1]) // the last one of that name
    let next
    claude([['get_page', {}]], (told) => {
      next = ref(told, 'Next')
      return [['click', { ref: ref(told, 'Add to cart') }], ['click', { ref: ref(told, 'USB-C hub') }], ['click', { ref: next }]]
    })
    await say('put the second one in my cart')
    check('click by number: that very button, not the first with its text', (await out()) === 'two;', await out())
    check('click by number: a link with two lines', at.web.url().endsWith('#hub'), await at.panel.locator('.gp-step.is-fail').allTextContents())
    claude([['get_page', {}]], [['click', { ref: next }]], [['click', { text: 'USB-C hub shop.example' }]])
    await at.web.evaluate(() => history.replaceState(null, '', '/shop'))
    await say('go on', answer('Deny'))
    check('click by number: asks about what the button says now', asked.join().startsWith('Click "Pay 5 EUR"') && (await out()) === 'two;', asked)
    check('click by text: a link with two lines', at.web.url().endsWith('#hub'))
    await at.close()
  })

  await part('approval', async () => {
    await withClaude('/risks')
    claude([['type', { label: 'Say something', text: 'hi', submit: true }], ['press_key', { keys: 'Return' }], ['type', { label: 'Your status', text: 'hi' }], ['press_key', { keys: 'Control+Enter' }],
      ['click', { text: 'your order' }], ...WORDS.map((text) => ['click', { text }]), ['click', { text: 'Give up' }], ['type', { label: 'Find', text: 'hi', submit: true }], ['press_key', { keys: 'Backspace' }]])
    const wanted = ['Press Enter (the page has a "Send" button)', 'Press Return (the page has a "Send" button)', 'Press Control+Enter (the page has a "Post" button)', 'Click "Place your order"',
      ...WORDS.map((w) => `Click "${w}"`), 'Say OK to a question from the page | The page asks: "Give up your seat?"'].map((w) => `${w} | 127.0.0.1`)
    await say('do it all', answer('Deny', wanted.length))
    check('approval: asked before everything that sends, orders or deletes', asked.join('\n') === wanted.join('\n'), asked.join('\n'))
    check('approval: nothing of it happens after Deny, and a search asks nothing', (await out()) === 'searched;', await out())
    claude([['type', { label: 'Say something', text: 'hi', submit: true }], ['click', { text: 'Give up' }]])
    await say('do it now', answer('Approve', 2))
    check('approval: after Approve it happens, once', (await out()) === 'searched;sent;gave up;', await out())
    await at.web.goto(`${base}/chat`)
    claude([['type', { label: 'Message @mum', text: 'hi', submit: true }]])
    await say('write to mum', answer('Deny'))
    check('approval: a message box without a button', asked.join().startsWith('Press Enter (in "Message @mum")') && (await out()) === '', asked)
    await at.close()
  })

  await part('the tab of the task', async () => {
    await withClaude('/risks', { free: true })
    const other = await ctx.newPage()
    await other.goto(`${base.replace('127.0.0.1', 'localhost')}/letter`)
    await at.web.bringToFront()
    let ordered
    claude(async () => {
      await other.bringToFront()
      await sleep(300)
      return [['click', { text: 'Place your order' }]]
    }, async () => {
      ordered = await out()
      await at.web.close()
      return [['navigate', { url: `${base}/form` }], ['type', { label: '', text: 'hi' }]]
    }, (told) => told)
    said = await say('order it', answer('Approve'))
    check("the task's tab: the card names its site, not the one the user looks at", asked.join() === 'Click "Place your order" | 127.0.0.1' && ordered === 'ordered;', asked)
    check("the task's tab: once it is closed, nothing is done in another one", other.url().endsWith('/letter') && (await other.inputValue('textarea')) === 'two hours of work' && said.split('was closed, so nothing was done').length === 3, said)
    check('the chip shows the tab the user looks at again', (await at.panel.textContent('#ctxLabel')) === 'localhost', await at.panel.textContent('#ctxLabel'))
    await other.close()
    await at.close()
  })

  await part('take over and stop', async () => {
    await withClaude('/shop')
    // Chrome stops the extension's worker after half a minute without work, and it forgets everything then.
    const stopWorker = async () => {
      const cdp = await ctx.newCDPSession(at.panel)
      const { targetInfos } = await cdp.send('Target.getTargets')
      await cdp.send('Target.closeTarget', { targetId: targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(id)).targetId })
    }
    /** Says it, takes over before Claude answers, and waits until its click would have come. */
    const takeOver = async (text) => {
      claude(async () => {
        await at.panel.click('#takeover')
        await stopWorker()
        await sleep(300)
        return [['click', { text: 'Add to cart' }]]
      })
      await say(text) // "You took over at …"
      await at.panel.waitForSelector('.gp-step.is-run', { timeout: 15000 })
      await sleep(1500)
      return `${await at.panel.textContent('#status')}: ${await out()}`
    }
    said = await takeOver('put it in my cart')
    await at.panel.click('#takeover')
    await at.panel.waitForSelector('.gp-msg-agent', { timeout: 15000 })
    check('take over: nothing is done until Resume, also when Chrome stopped the worker meanwhile', said === 'Paused · you have control: ' && (await out()) === 'one;', `${said} | ${await out()}`)
    await takeOver('and once more')
    await at.panel.click('#send') // it is the stop button now
    await sleep(500)
    check('take over: after Stop it is not done at all', (await out()) === 'one;' && !(await see('#runbar')), await out())

    let t
    claude([['navigate', { url: `${base}/never` }], ['click', { text: 'Add to cart' }]])
    said = await say('open the slow page', async () => {
      await at.panel.waitForSelector('.gp-step.is-run', { timeout: 15000 })
      await sleep(500)
      t = Date.now()
      await at.panel.click('#send')
    })
    t = Date.now() - t
    check('stop: at once, also while a page is loading', /^Stopped by you/.test(said) && t < 3000, `${said} after ${t} ms`)
    claude('You wanted me to open the slow page.')
    await say('what were you doing?')
    const [was, call, results, note, now] = got[0].slice(-5)
    check('stop: the AI still knows the conversation that is on the screen', was.content === 'open the slow page' && call.content.length === 2 && results.content.length === 2 && results.content.every((r) => r.is_error && /stopped/.test(r.content)) && /stopped me/.test(note.content[0].text) && now.content === 'what were you doing?', JSON.stringify(got[0].slice(-5)))
    sw = ctx.serviceWorkers().at(-1) || await ctx.waitForEvent('serviceworker', { timeout: 10000 })
    await at.close()
  })

  await part('the connection', async () => {
    await withClaude('/shop')
    const lost = (told, r) => { r.abort('internetdisconnected') }
    const roles = () => got.at(-1).map((m) => (typeof m.content === 'string' ? m.content : m.role)).join(' > ')
    claude([['get_page', {}]], lost, (told) => (told.includes('Add to cart') ? 'All there' : 'Nothing there'))
    said = await say('look at it', () => at.panel.getByText('Waiting 2 s. No connection').waitFor({ timeout: 15000 }))
    check('connection: a short break is waited for, and the task goes on', /All there$/.test(said), said)
    await hurry()
    claude([['get_page', {}]], ...Array(99).fill(lost))
    said = await say('again')
    check('connection: a long one ends the task', /^Couldn't reach Claude\. Check that you're online/.test(said) && got.length > 10, `${said} | ${got.length} requests`)
    claude('Hi')
    await say('go on')
    check('connection: and the AI still knows the conversation', roles() === 'look at it > assistant > user > assistant > again > assistant > user > assistant > go on', roles())
    claude((told, r) => r.fulfill({ status: 400, json: { error: { message: 'too long' } } }), 'Hi')
    await say('refuse this')
    await say('and now?')
    check('connection: what Claude refused is not sent again', roles().endsWith('go on > assistant > and now?'), roles())
    await at.close()
  })

  await part('answers', async () => {
    await withClaude('/form')
    const questions = { 'Which shipping option?': 'text', 'What is your opinion on pink?': 'text', 'What is your postcode?': 'text', 'What is your PIN?': 'password', 'Type the code from the SMS': 'password', 'Your password?': 'password' }
    claude(Object.keys(questions).map((question) => ['ask_user', { question }]), (told) => told)
    const types = []
    said = await say('ask me', async () => {
      for (const q of Object.keys(questions)) {
        const field = at.panel.locator('.gp-ask', { hasText: q }).locator('input')
        types.push(await field.getAttribute('type', { timeout: 15000 }))
        await field.fill(`re ${q}`)
        await field.press('Enter')
      }
    })
    check('answers: only a secret is hidden while it is typed', types.join() === Object.values(questions).join() && said.split('re ').length === 7, types.join())
    await at.close()
  })

  await part('gemini pictures', async () => {
    await put({ brain: 'gemini', geminiKey: 'test-key' })
    at = await open()
    const sent = []
    await at.panel.route('**/v1beta/models/*:generateContent', (r) => {
      sent.push(r.request().postDataJSON().contents.flatMap((c) => c.parts))
      const parts = sent.length < 6 ? [{ functionCall: { name: 'screenshot', args: {} } }] : [{ text: 'Looked around.' }]
      return r.fulfill({ json: { candidates: [{ content: { role: 'model', parts } }] } })
    })
    said = await say('look around')
    const pictures = sent.map((parts) => parts.filter((p) => p.inlineData).length)
    check('gemini: only the newest two screenshots go along', /Looked around/.test(said) && pictures.join() === '0,1,2,2,2,2' && sent.at(-1).filter((p) => /earlier screenshot/.test(p.text)).length === 3, pictures.join())
    await at.close()
  })

  await part('two windows', async () => {
    const now = () => sw.evaluate(() => chrome.storage.local.get(['brain', 'azureKey', 'appControl', 'geminiKey']))
    await put({ brain: 'azure', azureBase: V1, azureKey: KEY, azureModel: 'plain', appControl: true, geminiKey: '' })
    const second = at = await open()
    await form()
    const first = at = await open()
    await form()
    await forget()
    await at.panel.click('#appControl', { force: true })
    await save()
    at = second
    await at.panel.bringToFront()
    await sleep(500)
    said = await save()
    check('two windows: a key removed in one is not brought back by Save in the other', (await now()).azureKey === '' && /^Paste the resource's key too/.test(said), said)
    check('two windows: nor is the switch that lets the PC app in turned on again', (await now()).appControl === false)
    await form('gemini')
    at = first
    await at.panel.bringToFront()
    await form('gemini')
    await at.panel.fill('#key', 'new-key')
    await at.panel.click('#save')
    await closed()
    at = second
    await at.panel.bringToFront()
    await sleep(500)
    await at.panel.click('#save')
    await closed()
    check('two windows: a key saved in one is not removed by Save in the other', (await now()).geminiKey === 'new-key', (await now()).geminiKey)
    await first.close()
    await second.close()
  })
} catch (e) {
  check('no exception', false, e.stack)
} finally {
  await ctx.close().catch(() => {})
  server.close()
  front.close()
  az.close()
  fs.rmSync(prof, { recursive: true, force: true })
  console.log(`${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
}
