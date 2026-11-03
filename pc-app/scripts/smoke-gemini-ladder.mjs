// Gemini model ladder (gemini-ladder.js): out of quota / down → the next model; a bad key stops at
// once; a model that just failed is tried last for a while. Also image_analyze end to end with a
// fake Google: the first model says 429, the second answers.
// Run: node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-gemini-ladder.mjs
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const { withModelLadder, ladderFor, resetLadder, TEXT_MODELS } = await import('../src/main/gemini-ladder.js')

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}
const httpErr = (status) => Object.assign(new Error(`HTTP ${status}`), { status })
console.warn = () => {} // the ladder logs each skip; keep the test output readable

let tried = []
const r1 = await withModelLadder('a', ['b', 'c'], async (m) => {
  tried.push(m)
  if (m === 'a') throw httpErr(429)
  return `answer from ${m}`
})
check(r1.result === 'answer from b' && tried.join() === 'a,b', 'quota on the first model → the second answers', tried.join())
check(ladderFor('a', ['b', 'c']).join() === 'b,c,a', 'the model that just ran out is tried last for a while')

resetLadder()
tried = []
let err = null
try {
  await withModelLadder('a', ['b'], async (m) => {
    tried.push(m)
    throw httpErr(403)
  })
} catch (e) {
  err = e
}
check(err?.status === 403 && tried.join() === 'a', 'a bad key (403) stops at once: every model would say the same', tried.join())

resetLadder()
tried = []
err = null
try {
  await withModelLadder('a', ['b'], async (m) => {
    tried.push(m)
    throw m === 'a' ? httpErr(404) : Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
  })
} catch (e) {
  err = e
}
check(tried.join() === 'a,b' && err?.name === 'TimeoutError', 'retired model (404) and a timeout both move on; the last error comes back', tried.join())
check(ladderFor('gemini-2.5-flash', TEXT_MODELS)[0] === 'gemini-2.5-flash' && new Set(ladderFor('x', TEXT_MODELS)).size === TEXT_MODELS.length + 1, 'configured model first, no repeats')

// OpenRouter says 400 "not a valid model ID" for a retired model: that moves on; any other 400 doesn't.
resetLadder()
tried = []
const gone = await withModelLadder('old', ['new'], async (m) => {
  tried.push(m)
  if (m === 'old') throw Object.assign(new Error('400 old is not a valid model ID'), { status: 400 })
  return m
})
check(gone.model === 'new' && tried.join() === 'old,new', "OpenRouter's 400 for an unknown model id moves to the next model", tried.join())

// Stop: an aborted call ends the ladder (an abort reads like a timeout, which would move on).
resetLadder()
tried = []
err = null
const stop = new AbortController()
try {
  await withModelLadder('a', ['b'], async (m) => {
    tried.push(m)
    stop.abort()
    throw Object.assign(new Error('Request was aborted.'), { name: 'AbortError' })
  }, { signal: stop.signal })
} catch (e) {
  err = e
}
check(err?.name === 'AbortError' && tried.join() === 'a', 'Stop ends the ladder at once', tried.join())

// image_analyze through a fake Google endpoint
resetLadder()
process.env.GEMINI_API_KEY = 'test-key'
delete process.env.GEMINI_VISION_MODEL
delete process.env.GEMINI_MODEL
const img = join(mkdtempSync(join(tmpdir(), 'ghost-ladder-')), 'x.png')
writeFileSync(img, Buffer.from('89504e470d0a1a0a', 'hex'))
const seen = []
globalThis.fetch = async (url, opts) => {
  const model = String(url).match(/models\/([^:]+):/)?.[1]
  seen.push({ model, keyInUrl: /key=/.test(String(url)), keyHeader: opts?.headers?.['x-goog-api-key'] })
  if (model === TEXT_MODELS[0]) return new Response('{"error":{"code":429,"message":"quota"}}', { status: 429 })
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: `a cat (${model})` }] } }] }), { status: 200 })
}
const { imageAnalyze } = await import('../src/main/tools/extras.js')
const out = await imageAnalyze({ path: img })
check(/a cat/.test(out.description || '') && seen.length === 2 && seen[1].model === TEXT_MODELS[1], 'image_analyze: 429 on the first model, the next one describes the image', JSON.stringify({ out, seen }))
check(seen.every((s) => !s.keyInUrl && s.keyHeader === 'test-key'), 'the API key travels in a header, not in the URL')
globalThis.fetch = async () => new Response('{"error":{"code":400}}', { status: 400 })
const bad = await imageAnalyze({ path: img })
check(/400/.test(bad.error || ''), 'a bad request is reported, not retried down the ladder', JSON.stringify(bad))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
