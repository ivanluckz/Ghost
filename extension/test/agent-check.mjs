// Loads this extension into Playwright's Chromium and runs the side panel's own agent against a
// fake Gemini and a fake Claude server (no real API calls): a scripted task reads a page, types,
// clicks, gets an approval card for "Send message", and reads the result.
// Run from the Ghost-Prime Browser folder (it has Playwright): node ../extension/test/agent-check.mjs
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(new URL('../../browser/package.json', import.meta.url).pathname)
const { chromium } = require('playwright')
const EXT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
let pass = 0, fail = 0
const check = (n, ok, x = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + String(x).slice(0, 300) : ''}`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const page = `<!doctype html><title>Form test</title><input id=name placeholder="Name"><button onclick="out.textContent='hello '+document.getElementById('name').value">Go</button>
<button onclick="out2.textContent='sent'">Send message</button><p id=out></p><p id=out2></p>`
// Scripted model: get_page → type + click Go → click "Send message" → get_text → answer.
const seen = { anthropic: [], gemini: [] }
function script(turn, lastResult) {
  if (turn === 0) return [{ name: 'get_page', args: {} }]
  const ref = (label) => Number((lastResult.match(new RegExp(`\\[(\\d+)\\] [a-z()]+ "${label}`)) || [])[1])
  if (turn === 1) return [{ name: 'type', args: { ref: ref('Name'), text: 'Ivan' } }, { name: 'click', args: { ref: ref('Go') } }]
  if (turn === 2) return [{ name: 'click', args: { text: 'Send message' } }]
  if (turn === 3) return [{ name: 'get_text', args: {} }]
  return null
}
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
      const turn = j.messages.filter((m) => m.role === 'assistant').length
      const last = j.messages.at(-1)
      const lastResult = Array.isArray(last.content) ? last.content.map((c) => (typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(''))).join('\n') : ''
      const calls = script(turn, lastResult)
      if (!calls) return res.end(JSON.stringify({ content: [{ type: 'text', text: `Done: ${lastResult.includes('hello Ivan') && lastResult.includes('sent') ? 'form OK' : 'form missing'}` }], stop_reason: 'end_turn' }))
      return res.end(JSON.stringify({ content: [{ type: 'thinking', thinking: '', signature: 'sig' + turn }, ...calls.map((c, i) => ({ type: 'tool_use', id: `tu${turn}_${i}`, name: c.name, input: c.args }))], stop_reason: 'tool_use' }))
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
    if (req.url === '/form') { res.setHeader('Content-Type', 'text/html'); return res.end(page) }
    res.statusCode = 404; res.end('{}')
  })
}).listen(0, '127.0.0.1')
await new Promise((r) => server.once('listening', r))
const base = `http://127.0.0.1:${server.address().port}`

const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-ext-'))
const ctx = await chromium.launchPersistentContext(prof, { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] })
try {
  let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 10000 })
  const id = sw.url().split('/')[2]
  const badge = await sw.evaluate(() => chrome.action.getBadgeText({}))
  check('standalone: no "not connected" badge', badge === '', JSON.stringify(badge))

  for (const provider of ['gemini', 'anthropic']) {
    const web = await ctx.newPage()
    await web.goto(`${base}/form`)
    const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u + '/form' })).at(-1).id, base)
    await sw.evaluate(async ({ provider, base }) => chrome.storage.local.set({ brain: provider, [`${provider}Key`]: 'test-key', apiBase: base }), { provider, base })
    const panel = await ctx.newPage()
    await panel.goto(`chrome-extension://${id}/sidepanel.html?tab=${tabId}`)
    await panel.waitForSelector('#box')
    await panel.fill('#box', 'Fill my name in as Ivan, press Go, then send the message')
    await panel.click('#send')
    const cardSeen = await panel.waitForSelector('.gp-approve button:has-text("Approve")', { timeout: 15000 }).then(() => true, () => false)
    check(`${provider}: risky click asks for approval`, cardSeen)
    if (cardSeen) await panel.click('.gp-approve button:has-text("Approve")')
    await panel.waitForSelector('.gp-msg-agent', { timeout: 20000 }).catch(() => {})
    const answer = await panel.locator('.gp-msg-agent').last().textContent().catch(() => '')
    const steps = await panel.locator('.gp-step').allTextContents()
    const unfinished = await panel.locator('.gp-step.is-fail, .gp-step.is-run').count()
    check(`${provider}: task runs to the end in the real page`, /form OK/.test(answer), `${answer} | steps: ${steps.join(' / ')}`)
    check(`${provider}: the page really changed`, (await web.textContent('#out')) === 'hello Ivan' && (await web.textContent('#out2')) === 'sent')
    check(`${provider}: steps shown, all done`, steps.length >= 5 && unfinished === 0 && (await panel.locator('.gp-step.is-done').count()) === steps.length, steps.join(' / '))
    const reqs = seen[provider]
    if (provider === 'anthropic') {
      const h = reqs[0].headers
      check('anthropic: key + browser-access headers, model, tools', h['x-api-key'] === 'test-key' && h['anthropic-dangerous-direct-browser-access'] === 'true' && reqs[0].body.model === 'claude-opus-5-5' && reqs[0].body.tools.length === 14)
      const r2 = reqs[2].body.messages
      check('anthropic: thinking blocks sent back unchanged, results in one user message', r2[1].content[0].type === 'thinking' && r2[1].content[0].signature === 'sig0' && r2[4].content.length === 2 && r2[4].content.every((c) => c.type === 'tool_result'))
    } else {
      check('gemini: key header, model, tools', reqs[0].headers['x-goog-api-key'] === 'test-key' && reqs[0].model === 'gemini-3.8-flash' && reqs[0].body.tools[0].functionDeclarations.length === 14)
      check('gemini: thought signature sent back, function responses answered', reqs[1].body.contents[1].parts[0].thoughtSignature === 'ts0' && reqs[2].body.contents.at(-1).parts.length === 2)
    }
    await panel.close(); await web.close()
  }
} catch (e) {
  check('no exception', false, e.stack)
} finally {
  await ctx.close().catch(() => {})
  server.close()
  fs.rmSync(prof, { recursive: true, force: true })
  console.log(`${pass} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
}
