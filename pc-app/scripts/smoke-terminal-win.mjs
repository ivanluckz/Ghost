// The live terminal on Windows (src/main/tools/shell-sessions.js with PowerShell through ConPTY). The
// bash suite (smoke-terminal.mjs) types bash commands, so Windows gets its own: output and exit code
// come back through the PowerShell OSC-133 integration, a failing native program reports its code,
// a failed cmdlet reports 1, cd and $env: variables persist, multi-line commands run as one, a bad
// line is refused before it is typed, and a timeout returns early.
// Run (Windows): node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-terminal-win.mjs
if (process.platform !== 'win32') {
  console.log('skipped: Windows only')
  process.exit(0)
}
const sh = await import('../src/main/tools/shell-sessions.js')

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}

try {
  const r1 = await sh.runForAgent({ command: 'Write-Output hello-ghost', timeoutMs: 20000 })
  check(r1.exitCode === 0 && /hello-ghost/.test(r1.output), 'output and exit 0 come back', JSON.stringify(r1))
  check(!/Write-Output/.test(r1.output), 'the typed command line is not part of the output', r1.output)
  const id = r1.sessionId

  const r2 = await sh.runForAgent({ id, command: 'cmd /c exit 3', timeoutMs: 15000 })
  check(r2.exitCode === 3, 'a native program reports its exit code (3)', JSON.stringify(r2))

  const r3 = await sh.runForAgent({ id, command: 'Get-Item C:\\no-such-thing-ghost', timeoutMs: 15000 })
  check(r3.exitCode === 1, 'a failed cmdlet reports exit 1', JSON.stringify(r3))

  const r4 = await sh.runForAgent({ id, command: 'Write-Output ok', timeoutMs: 15000 })
  check(r4.exitCode === 0, 'the next good command is back to 0 (no stale LASTEXITCODE)', JSON.stringify(r4))

  await sh.runForAgent({ id, command: 'Set-Location $env:TEMP; $env:GHOST_SMOKE_VAR = "kept"', timeoutMs: 15000 })
  const r5 = await sh.runForAgent({ id, command: '(Get-Location).Path; $env:GHOST_SMOKE_VAR', timeoutMs: 15000 })
  // TEMP can be in 8.3 short form (IVANLU~1) while PowerShell prints the long path, so match the tail.
  check(/\\Temp\s*$/im.test(r5.output) && /kept/.test(r5.output), 'cd and $env: variables persist', r5.output)

  const r6 = await sh.runForAgent({ id, command: '$x = 2\n$y = 3\nWrite-Output "sum=$($x + $y)"', timeoutMs: 15000 })
  check(/sum=5/.test(r6.output) && r6.exitCode === 0, 'a multi-line command runs as one', JSON.stringify(r6))

  let badErr = ''
  try {
    await sh.runForAgent({ id, command: 'Write-Output "unclosed', timeoutMs: 15000 })
  } catch (e) {
    badErr = e.message
  }
  check(/would reject/.test(badErr), 'an unclosed quote is refused before it is typed', badErr)

  const t0 = Date.now()
  const r7 = await sh.runForAgent({ id, command: 'Start-Sleep 4; Write-Output late', timeoutMs: 1000 })
  check(r7.timedOut === true && Date.now() - t0 < 3500, 'a command past its timeout returns early', JSON.stringify(r7))
} catch (e) {
  fail++
  console.log('✗ crashed:', e.stack || e.message)
} finally {
  sh.killAll()
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
