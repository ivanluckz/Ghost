// Cross-platform twin of scripts/run-offline-tests.sh for Windows without Git Bash. It reads the
// SUITES list out of the bash script, so a new suite is still added in one place only, and runs
// each the same way: offline stubs, headless bundled Chromium, a throwaway profile, 10 min cap.
//
//   node scripts/run-offline-tests.mjs            all suites
//   node scripts/run-offline-tests.mjs browser    only suites whose name contains "browser"
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ONLY = process.argv[2] || ''
const FLAGS = {
  E: ['--import', './scripts/lib/register-electron-stub.mjs'],
  S: ['--import', './scripts/lib/register-sdk-stub.mjs'],
  O: ['--import', './scripts/lib/register-offline-stubs.mjs']
}

// Rows look like   "name|$E|smoke-x.mjs"   inside SUITES=( … ).
const sh = readFileSync(join(ROOT, 'scripts', 'run-offline-tests.sh'), 'utf8')
const block = (/^SUITES=\(\n([\s\S]*?)^\)/m.exec(sh) || [])[1] || ''
const suites = [...block.matchAll(/^\s*"([^|"]+)\|(\$[ESO])?\|([^"]+)"/gm)].map(([, name, flag, file]) => ({
  name,
  flags: flag ? FLAGS[flag[1]] : [],
  file
}))
if (!suites.length) {
  console.error('Could not read the SUITES list from scripts/run-offline-tests.sh')
  process.exit(1)
}

const logs = mkdtempSync(join(tmpdir(), 'ghost-tests-'))
const env = { ...process.env, GHOST_BROWSER_HEADLESS: '1', GHOST_BROWSER_CHANNEL: '', GHOST_BROWSER_BACKEND: 'playwright', DISCORD_BOT_TOKEN: '' }
let ran = 0
let bad = 0
let checks = 0
for (const s of suites) {
  if (ONLY && !s.name.includes(ONLY)) continue
  const profile = mkdtempSync(join(logs, 'profile-'))
  const r = spawnSync(process.execPath, [...s.flags, join('scripts', s.file)], {
    cwd: ROOT,
    env: { ...env, GHOST_BROWSER_PROFILE: profile },
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: 64 * 1024 * 1024
  })
  const out = (r.stdout || '') + (r.stderr || '')
  writeFileSync(join(logs, `${s.name}.log`), out)
  // Suites report "N passed", "…: N checks passed", or one "✓ / ok / PASS" line per check.
  const counted = [...out.matchAll(/(?:^|: )(\d+) (?:checks )?passed/gm)].pop()?.[1]
  const n = counted != null ? Number(counted) : out.split(/\r?\n/).filter((l) => /^(✓|ok |PASS )/.test(l)).length
  ran++
  checks += n
  const code = r.status ?? (r.error ? r.error.code : r.signal)
  if (code === 0) {
    console.log(`  [ OK ] ${s.name.padEnd(18)} ${n} checks`)
  } else {
    bad++
    console.log(`  [FAIL] ${s.name.padEnd(18)} exit ${code} — last lines:`)
    const noise = /ExperimentalWarning|MODULE_TYPELESS|Reparsing|type": "module|trace-warnings|punycode|trace-deprecation/
    for (const l of out.split(/\r?\n/).filter((l) => l && !noise.test(l)).slice(-8)) console.log(`           ${l}`)
  }
}
console.log(`\n${ran} suites, ${checks} checks, ${bad} failed. Logs: ${logs}`)
process.exit(bad ? 1 : 0)
