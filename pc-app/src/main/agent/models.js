// What the model button in the message box can offer: whether Gemini and Azure are set up, and the Gemini models this
// key can use, from Google itself (asking costs nothing). Never a key. Claude's models are the login's and need no asking.
import { azureLook } from './azure-settings.js'
import { friendlyError } from './friendly-error.js'
import { TEXT_MODELS } from '../gemini-ladder.js'

const KEEP_MS = 10 * 60_000
let kept = { key: '', at: 0, models: [] }

// Google's list also has models that draw, speak or only listen: they can't work with tools.
const NO_USE = /embedding|tts|image|audio|live|robotics|aqa|learnlm|computer-use|omni|veo|lyria/i

/** Google's answer → [{ id, name }], the newest first. */
export function geminiModels(json) {
  const found = (json?.models || [])
    .filter((m) => /gemini/.test(m.name) && !NO_USE.test(m.name) && (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => ({ id: m.name.replace(/^models\//, ''), name: m.displayName || '' }))
    .sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))
  const twice = (n) => found.filter((m) => m.name === n).length > 1 // with a date and without: then only the id tells them apart
  return found.map((m) => ({ id: m.id, name: !m.name || twice(m.name) ? m.id : m.name }))
}

async function listGemini(key) {
  if (kept.key === key && Date.now() - kept.at < KEEP_MS) return { models: kept.models }
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(8000) })
    if (!r.ok) throw Object.assign(new Error(`Gemini answered ${r.status}`), { status: r.status })
    const models = geminiModels(await r.json())
    if (!models.length) throw new Error('Gemini named no models')
    kept = { key, at: Date.now(), models }
    return { models }
  } catch (e) {
    return { models: TEXT_MODELS.map((id) => ({ id, name: id })), error: friendlyError(e) } // the usual ones still work
  }
}

/** → { gemini: { ready, first, models, error? }, azure: { ready, deployment }, mode }. first: what answers when nothing is picked; mode: GHOST_BRAIN_MODE. */
export async function modelsLook() {
  const key = process.env.GEMINI_API_KEY || ''
  const [listed, az] = await Promise.all([key ? listGemini(key) : { models: [] }, azureLook()])
  return {
    gemini: { ready: !!key, first: process.env.GEMINI_MODEL || process.env.GHOST_MODEL || TEXT_MODELS[0], ...listed },
    azure: { ready: !az.problem, deployment: az.deployment },
    mode: String(process.env.GHOST_BRAIN_MODE || 'auto').toLowerCase()
  }
}
