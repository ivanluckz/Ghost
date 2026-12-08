#!/usr/bin/env node
// Keeps the things that are copied between the apps in step.
//   node scripts/check-shared.mjs          check only (CI); exits 1 on any difference
//   node scripts/check-shared.mjs --sync   copy shared/design/* over every copy, then check
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sync = process.argv.includes('--sync')
let bad = 0

// 1. The design kit and boards: every file in an app's design folder that also exists in
// shared/design/ must be identical to it. (An app may hold only some of the boards.)
const sharedDir = join(root, 'shared/design')
const sharedFiles = readdirSync(sharedDir).filter((f) => statSync(join(sharedDir, f)).isFile())
const DESIGN_DIRS = ['browser/design', 'extension/design', 'pc-app/design', 'phone-app/design']
// The kit CSS also lives beside the code that loads it.
const EXTRA = { 'ghost-prime.css': ['extension', 'pc-app/src/renderer/styles/kit'] }
const targets = []
for (const d of DESIGN_DIRS) for (const f of sharedFiles) if (existsSync(join(root, d, f))) targets.push([d, f])
for (const [f, dirs] of Object.entries(EXTRA)) for (const d of dirs) targets.push([d, f])
for (const [d, file] of targets) {
  const src = readFileSync(join(sharedDir, file))
  const p = join(root, d, file)
  if (!existsSync(p)) { console.log(`missing  ${d}/${file}`); bad++; continue }
  if (readFileSync(p).equals(src)) continue
  if (sync) { writeFileSync(p, src); console.log(`synced   ${d}/${file}`) }
  else { console.log(`DIFFERS  ${d}/${file}  (run: node scripts/check-shared.mjs --sync)`); bad++ }
}
// browser/ui/ghost-prime.css is the kit plus the browser's own additions: it must still begin with the kit.
{
  const kit = readFileSync(join(root, 'shared/design/ghost-prime.css'), 'utf8').trimEnd()
  const ui = readFileSync(join(root, 'browser/ui/ghost-prime.css'), 'utf8')
  const head = kit.split('\n').slice(0, 800).join('\n')
  if (!ui.includes(head)) { console.log('browser/ui/ghost-prime.css no longer contains the shared kit'); bad++ }
}

// 2. Model ids: every id used by an app must be in shared/models.json.
const known = new Set(JSON.parse(readFileSync(join(root, 'shared/models.json'), 'utf8')).models)
const USERS = ['extension/agent.js', 'phone-app/app/src/main/java/com/ghostprime/connector/AiClient.kt',
  'pc-app/src/renderer/screens/Main.jsx', 'pc-app/src/renderer/components/chat/ChatInput.jsx',
  'pc-app/src/main/agent/provider.js', 'browser/src/runner.js']
for (const f of USERS) {
  const ids = new Set(readFileSync(join(root, f), 'utf8').match(/claude-(?:fable|opus|sonnet|haiku)-[0-9]+(?:-[0-9]+)?/g) || [])
  for (const id of ids) if (!known.has(id)) { console.log(`unknown model ${id} in ${f} (add it to shared/models.json or remove it)`); bad++ }
}

// 3. Copied code: the Discord bot's lock (which app runs the bot) must be the same in both apps, below each
// file's own header comment.
{
  const body = (f) => readFileSync(join(root, f), 'utf8').split('\n').slice(6).join('\n')
  if (body('browser/electron/discord-owner.js') !== body('pc-app/src/main/discord/owner.js')) {
    console.log('browser/electron/discord-owner.js and pc-app/src/main/discord/owner.js differ (keep the two in step)'); bad++
  }
}

console.log(bad ? `${bad} problem(s)` : 'shared files are in step')
process.exit(bad ? 1 : 0)
