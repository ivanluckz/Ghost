// How much the user's own Azure deployment answered this month, in tokens, and the stop they can set for it. It is the
// one brain that costs money for every answer, and Azure doesn't hold back by itself: its budgets only send a warning.
// Tokens and not money, because the price depends on the model, the region and the contract. Kept as JSON beside
// azure.json; what was used stays when the deployment is changed or removed.
import * as electron from 'electron' // a namespace, as in azure-settings.js
import fs from 'node:fs'
import { join } from 'node:path'

const file = () => join(electron.app.getPath('userData'), 'azure-usage.json')
const monthOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const count = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0)

// Read once, then kept here: the stop still works when the disk is full and nothing can be written.
let state = null
function load() {
  if (state) return state
  let saved = {}
  try {
    saved = JSON.parse(fs.readFileSync(file(), 'utf8')) ?? {}
  } catch {}
  return (state = { limit: count(saved.limit), months: { ...saved.months } })
}

function save() {
  try {
    const next = `${file()}.new`
    fs.writeFileSync(next, JSON.stringify(state))
    fs.renameSync(next, file())
  } catch (e) {
    console.warn('[azure] the usage could not be saved:', e?.code || e?.message)
  }
}

// → { month: 'December', answers, tokens, limit }; limit 0 = none.
export function azureUsed(now = new Date()) {
  const { limit, months } = load()
  const m = months[monthOf(now)]
  return { month: now.toLocaleDateString('en-GB', { month: 'long' }), answers: count(m?.answers), tokens: count(m?.read) + count(m?.written), limit }
}

// usage: what the answer itself says. Some gateways leave it out, and a request without an answer has none (answered is
// left out then, too); about four characters make a token.
export function countAzure(usage, asked, answered, now = new Date()) {
  const { months } = load()
  // About four characters make a token, and a picture, which travels as a long line of letters, is about a thousand.
  const guess = (x) => Math.ceil(JSON.stringify(x ?? '').replace(/data:image[^"]+/g, 'x'.repeat(4000)).length / 4)
  const m = (months[monthOf(now)] ??= {})
  m.answers = count(m.answers) + (answered ? 1 : 0)
  m.read = count(m.read) + (count(usage?.prompt_tokens) || guess(asked))
  m.written = count(m.written) + (count(usage?.completion_tokens) || guess(answered))
  for (const old of Object.keys(months).sort().slice(0, -12)) delete months[old]
  save()
}

export function setAzureLimit(tokens) {
  load().limit = count(Number(tokens))
  save()
}

/** Why Azure isn't asked any more this month, as a sentence for the user, or ''. */
export function azureStop() {
  const { month, tokens, limit } = azureUsed()
  if (!limit || tokens < limit) return ''
  return `Azure stops at ${limit.toLocaleString('en-GB')} tokens a month, as you set it, and ${month} is there. Raise it in Settings → Azure, or pick another brain: /brain auto.`
}

// Tests only.
export function forgetMeter() {
  state = null
}
