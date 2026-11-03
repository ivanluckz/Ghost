// A short list of Gemini models to fall back on, for the one-shot calls (speech-to-text, speech,
// image reading). Idea from Mark-LV's core/gemini.py (FatihMakes, CC BY-NC 4.0; re-written here):
// on the free tier one model runs out of quota or has a bad hour, and without a fallback the
// feature is simply gone. The first model that answers wins; a model that failed for quota or an
// outage is skipped for a while so the next call doesn't pay for it again.
//
// Only "this model can't serve right now" moves down the ladder (quota, overload, server error,
// timeout, model not found). A bad key or a bad request fails at once: every model would say the same.

// Google's -latest aliases follow new releases, so the list does not go stale with model names.
export const TEXT_MODELS = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.5-flash-lite', 'gemini-flash-lite-latest']
// Speech: all free on AI Studio (Oct 2026). Flash-Lite TTS is Google's pick for read-aloud and fast
// replies; 2.5 Pro TTS was dropped because the free tier doesn't include it.
export const TTS_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts']

const COOLDOWN_MS = 5 * 60_000 // quota / overload: try again in a few minutes
const GONE_MS = 60 * 60_000 // model not found: probably retired, check again in an hour
const coolUntil = new Map() // model -> Date.now() before which it is skipped

// HTTP status of a failed call (set by the callers), or a timeout/network error.
function verdict(err) {
  const s = Number(err?.status)
  if (s === 404) return GONE_MS
  // OpenRouter answers a retired or misspelt model id with a 400, not a 404.
  if (s === 400 && /not a valid model|no endpoints found|model.{0,40}not (?:found|exist|available)/i.test(String(err?.message))) return GONE_MS
  if (s === 429 || s === 408 || s >= 500) return COOLDOWN_MS
  if (!s && /timeout|aborted|fetch failed|ECONNRESET|ETIMEDOUT|network/i.test(String(err?.name) + String(err?.message))) return COOLDOWN_MS
  return 0 // 400 / 401 / 403 and the like: not the model's fault
}

// The order to try: the configured model first, then the ladder, no repeats, cooled-down ones last
// (still tried if nothing else is left, so one bad minute can't switch a feature off entirely).
export function ladderFor(first, ladder) {
  const all = [...new Set([first, ...ladder].filter(Boolean))]
  const now = Date.now()
  return [...all.filter((m) => !(coolUntil.get(m) > now)), ...all.filter((m) => coolUntil.get(m) > now)]
}

// Run fn(model) down the ladder. Returns { result, model }; throws the last error if all fail.
// `signal` is the caller's Stop: an abort must end the run, not look like a timeout and try the
// next model.
export async function withModelLadder(first, ladder, fn, { signal } = {}) {
  let lastErr = null
  for (const model of ladderFor(first, ladder)) {
    try {
      const result = await fn(model)
      coolUntil.delete(model)
      return { result, model }
    } catch (err) {
      if (signal?.aborted) throw err
      const wait = verdict(err)
      if (!wait) throw err
      coolUntil.set(model, Date.now() + wait)
      console.warn(`[gemini] ${model} unavailable (${err?.status || err?.message}); trying the next model`)
      lastErr = err
    }
  }
  throw lastErr || new Error('No Gemini model available')
}

// Tests only.
export function resetLadder() {
  coolUntil.clear()
}
