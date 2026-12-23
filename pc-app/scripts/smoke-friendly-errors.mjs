// What a user sees when a brain fails (desktop chat bubble, Discord reply): a plain sentence that
// says what happened and what to do, plus a SHORT technical detail — never a stack trace, a JSON
// dump or an IPC wrapper. The booth demo runs on a projector, so this text is public.
// Run: node scripts/smoke-friendly-errors.mjs
const { friendlyError } = await import('../src/main/agent/friendly-error.js')
const { azureProblem } = await import('../src/main/agent/azure.js')

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${extra}` : ''}`)
}
const err = (m, extra = {}) => Object.assign(new Error(m), extra)

const azure = (status, error) => {
  const { kind, text } = azureProblem(status, error, 'gpt-6-luna')
  return err(text, { kind, friendly: text, status })
}

const cases = [
  // [label, error, must match, must NOT match]
  ['offline (DNS)', err('getaddrinfo EAI_AGAIN api.anthropic.com'), /internet/i],
  ['offline (fetch failed)', new TypeError('fetch failed'), /internet/i],
  ['offline (OpenAI client)', err('Connection error.'), /internet/i],
  ['timeout', err('Request timed out.'), /too long|internet/i],
  ['Claude not logged in', err('Invalid API key · Please run /login (error_during_execution)'), /log in|sign(ed)? in/i],
  ['Claude CLI missing', err('spawn claude ENOENT'), /Claude Code/i],
  ['Claude CLI missing, as the SDK says it', err('Claude Code native binary not found at /home/sam/Ghost/node_modules/x/claude. Please ensure Claude Code is installed via native installer or specify a valid path with options.pathToClaudeCodeExecutable.'), /isn't installed|not installed/i, /pathToClaude/],
  ['usage limit', err('Claude AI usage limit reached|1790370000 (error_during_execution)'), /allowance|limit/i],
  ['5-hour limit, as Claude words it now', err("claude-agent error: rate_limit: You've hit your 5-hour limit · resets 5:42am (Africa/Kigali)"), /^Claude's usage allowance is used up.*\(Details: You've hit your 5-hour limit · resets 5:42am \(Africa\/Kigali\)\)$/],
  ['the week of one model', err("claude-agent error: rate_limit: You've reached your Fable limit for this week."), /^Claude's usage allowance is used up/],
  ['Claude login gone', err('claude-agent error: authentication_failed: Failed to authenticate. API Error: 401 OAuth token has expired.'), /^Claude is not signed in on this computer.*\(Details: Failed to authenticate/],
  ['Gemini quota 429', err('429 Resource has been exhausted (e.g. check quota).', { status: 429 }), /free|busy|limit/i],
  ['Gemini overloaded 503', err('503 The model is overloaded. Please try again later.', { status: 503 }), /busy|try again/i],
  ['missing Gemini key', err('GEMINI_API_KEY is not set for provider "gemini". Add it to .env.'), /Gemini/i],
  // Azure's errors are explained where they happen (agent/azure.js): shown as they are, not matched with the rules for Claude.
  ['Azure key (401)', azure(401, { code: '401', message: 'Access denied due to invalid subscription key or wrong API endpoint.' }), /^Azure didn't accept the key\..*same resource\.$/],
  ['Azure network rules (403)', azure(403, { code: '403', message: 'Access denied due to Virtual Network/Firewall rules.' }), /^Azure refused access\..*Firewall rules/],
  ['Azure deployment (404)', azure(404, { code: 'DeploymentNotFound', message: 'The API deployment for this resource does not exist.' }), /^Azure has no deployment called "gpt-6-luna"/],
  ['Azure limit (429)', azure(429, { code: '429', message: 'Requests have exceeded the token rate limit of your current pricing tier.' }), /^The Azure deployment reached its limit for this minute/],
  ['Azure quota (429)', azure(429, { code: 'insufficient_quota', message: 'Insufficient quota available.' }), /^This Azure account has no quota left/],
  ['Azure content filter', azure(400, { code: 'content_filter', message: 'The response was filtered.', innererror: { code: 'ResponsibleAIPolicyViolation', content_filter_result: { violence: { filtered: true } } } }), /^Azure's content filter blocked this \(violence\)/],
  ['unknown', err('something odd happened in the tool loop'), /went wrong/i]
]
for (const [label, e, want] of cases) {
  const out = friendlyError(e)
  check(typeof out === 'string' && want.test(out), `${label}: ${JSON.stringify(out)}`, String(out))
  if (/^Azure/.test(label)) check(!/Claude|Gemini|sign|log ?in/i.test(out), '…and Claude or Gemini are not blamed for it', out)
}

// Never leak internals.
const stacky = new Error('boom at the router')
stacky.message = 'boom at the router\n    at streamChat (/home/lol/Projects/Ghost-Prime/out/main/index.js:4521:11)\n    at async Object.<anonymous> (node:internal/foo:1:1)'
const s1 = friendlyError(stacky)
check(!/\bat \S+ \(|node:internal|\/home\/|out\/main/.test(s1), 'stack frames and file paths are stripped', s1)
// The same on Windows. The user's name is in most of these paths, and can have a space in it.
for (const [text, want] of [
  [String.raw`EPERM: operation not permitted, open 'C:\Users\Sam Lee\AppData\Roaming\Ghost-Prime\ghost.db'`, "EPERM: operation not permitted, open '…'"],
  [String.raw`EBUSY: resource busy or locked, copyfile 'C:\Users\Sam Lee\a.txt' -> '\\school\students\sam lee\a.txt'`, "EBUSY: resource busy or locked, copyfile '…' -> '…'"],
  [String.raw`git is not in C:\Windows\system32;C:\Users\Sam Lee\bin`, 'git is not in …;…'],
  [String.raw`400 {"message":"cannot parse C:\\Users\\Sam Lee\\notes.json"}`, '400 cannot parse …'],
  [String.raw`Two problems:\n- drive C: is full, see https://example.com`, String.raw`Two problems:\n- drive C: is full, see https://example.com`] // no path in it
]) check(friendlyError(err(text)) === `Something went wrong: ${want}`, `Windows paths: ${want}`, friendlyError(err(text)))
const gone = friendlyError(err(String.raw`Failed to spawn Claude Code process: spawn C:\Users\Sam Lee\Ghost\pc-app\node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe ENOENT`))
check(/^Claude Code is not installed/.test(gone) && !/Sam|Lee|\\/.test(gone), "a long Windows path doesn't hide what went wrong with Claude Code", gone)
const ipc = friendlyError("Error invoking remote method 'chat:send': Error: getaddrinfo ENOTFOUND generativelanguage.googleapis.com")
check(!/invoking remote method/i.test(ipc) && /internet/i.test(ipc), 'the Electron IPC wrapper is removed', ipc)
const json = friendlyError(err('400 {"error":{"code":400,"message":"Request contains an invalid argument.","status":"INVALID_ARGUMENT","details":[{"@type":"type.googleapis.com/google.rpc.BadRequest","fieldViolations":[{"field":"contents[3]"}]}]}}'))
check(!/fieldViolations|@type/.test(json) && json.length <= 320, 'a JSON error body is reduced to its message', json)
const long = friendlyError(err('x'.repeat(5000)))
check(long.length <= 320, `output is capped (${long.length} chars)`)
check(friendlyError(undefined).length > 0 && friendlyError(null).length > 0, 'null/undefined still give a sentence')
check(friendlyError('plain string error: disk full') .includes('disk full'), 'string errors keep their (short) detail')

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
