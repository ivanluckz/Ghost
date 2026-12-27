# Ghost-Prime

Electron voice assistant that does the task for you: streaming chat, a live terminal, files with
undo, web search, a real browser (Playwright or the user's own Chrome through an extension), an
Android phone connector, reminders and timed actions, SQLite memory, voice in and out, Discord
relay. Built on a school Chromebook (Crostini Linux); being moved to a Windows laptop. Part of the Ghost monorepo (see the root `CLAUDE.md` and `ARCHITECTURE.md`). Old session notes are in
`../docs/history/`.

## The person

Me, Grade 9, Ntare Louisenlund School, Rwanda (GitHub `ivanluckz`; Types short and fast ("sup", "do that too").
Wants it done, then a plain report: what changed, what was verified, what was not. Free options
only unless he says otherwise. Presenting at the Rwanda Innovation Showcase on 29 October 2026.

## Hard rules

1. `.env` holds real keys and is gitignored. Never commit it, never print a value; name keys only.
2. **Avoid `npm run build`**: its `postbuild` hook (`scripts/push-after-build.mjs`) only commits and
   pushes when `GP_AUTOPUSH=1` is set, but a plain `npx electron-vite build` is the safe check. Check a build with `npx electron-vite build`.
3. Never start the Discord bot from a test or script: put `DISCORD_BOT_TOKEN=` in front.
   Discord stays locked to `DISCORD_ALLOWED_USER_IDS`.
4. Never kill by name pattern (`pkill -f electron`, `pgrep | xargs kill`): it has killed the
   Claude Code session itself. Find the PID (`ps -eo pid,args | grep '[e]lectron/dist'`), kill it.
5. Never open a browser for him (`GHOST_BROWSER_AUTOLAUNCH=0`). Browser work goes through his
   signed-in Chrome via the extension, or headless Playwright in tests.
6. The phone connector has never run on a real phone: do not say it works.
7. Commit on the current branch; push only when he says "push". Never rewrite history or force-push.
8. Confirm before sending any email or message on his behalf.
9. The bug-bounty lab (`~/Projects/bugbounty-lab`) binds 127.0.0.1 only; hacking skills only in
   authorized scope.

## Commands

```bash
npm install                         # Node 22.12 or newer, 24 is best; postinstall fetches Electron and builds node-pty (README "Installing")
npx electron-vite build             # build check (NOT npm run build)
npx electron .                      # run the built app (Linux: bin/ghost-prime, or add --ozone-platform=x11)
npm run dev                         # dev with HMR
npm run design                      # renderer + mock backend at http://127.0.0.1:5199/?skipIntro=1
npm run test:offline                # all offline suites (bash; Git Bash on Windows); `test:offline browser` filters
npm run smoke:db                    # DB suites run under Electron (also smoke:summary, smoke:persistence)
bash scripts/electron-db-smokes.sh  # all three, also without a screen
```

One suite: `node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-<name>.mjs`.
Loaders in `scripts/lib/`: `register-offline-stubs` stubs Electron, SQLite, Discord **and the
Claude SDK** (which then just answers "ok"); `register-electron-stub` stubs Electron only;
`register-sdk-stub` the SDK only; `register-live-stubs` keeps the real Claude SDK for live checks
(`scripts/live-*.mjs`, they spend real allowance). Browser suites need
`GHOST_BROWSER_HEADLESS=1 GHOST_BROWSER_CHANNEL= GHOST_BROWSER_BACKEND=playwright` (the runner sets them).
Baseline (23 Dec, Linux container with `../browser` installed): 62 suites, about 1,500 checks, all passing under
Node 22 (`terminal-win` skips itself outside Windows). On the Chromebook (12 Oct) `browser-download` and `browser-launch-error` failed for environment
reasons. A new suite goes into the `SUITES` list in `scripts/run-offline-tests.sh`. One that can't run on this
computer prints `SKIP: why` and ends with 0; it is then shown as skipped, not as passed.

Booting the real app for a check: `DISCORD_BOT_TOKEN= timeout 30 npx electron . --ozone-platform=x11`
(without that flag the app restarts itself in a Wayland session, and `timeout` and the log lose it;
`src/main/ozone.js` says why).

## Map

- `src/main/index.js`: app, window, IPC wiring, reminder/scheduled-action firing. `src/main/env.js`
  loads `.env` first; boolean switches go through `envBool()`.
- `src/main/agent/provider.js`: the three brains. Claude = Agent SDK with in-process MCP servers
  (`createSdkMcpServer`: browser, memory, files, reminders, phone, jarvis, system, screen, shell),
  system prompt (`buildSystemPrompt`, `nowSection`), router (`pickBrain`, `isComputerControl`),
  run queue (`withRunSlot`). Gemini = OpenAI-compatible endpoint. Azure = the user's own deployment with
  Gemini's loop and tools; it costs them money, so `auto` never picks it.
- `src/main/agent/internet.js` (a copy of `../shared/internet.js`, change it there): a task that loses the internet
  waits and goes on (`sendWhenOnline`, `waitForInternet`, `watchLine`). The brains send the window `offline`, `online` and `take_back` (letters to remove from a half-written
  answer). The test loaders turn waiting off; `smoke-internet` turns it on, with the real Claude CLI against a stand-in.
- `src/main/agent/azure-meter.js`: Azure's tokens per month and the user's monthly stop (`userData/azure-usage.json`).
- `src/main/agent/azure-settings.js`: the address, deployment, voice and keys (Settings → Azure first, then `.env`;
  `userData/azure.json`, encrypted). A key never leaves it but for a request. What Azure accepts and what its errors
  mean is in `agent/azure.js` and `voice/azure-speech.js`: copies, change them in `../shared/` and run
  `node ../scripts/check-shared.mjs --sync`. Tests: `smoke-azure`, `smoke-voice-azure` (a stand-in, never a real resource).
- `src/main/agent/plan-gate.js`: `READ_ONLY_TOOLS`, what PLAN mode may call.
- `src/main/tools/index.js`: Gemini's and Azure's `toolSpecs` + `executeTool`; the tool modules beside it
  (browser, browser-bridge, phone, pairing, reminders, terminal/shell-sessions, files/file-undo,
  web, screen, jarvis, site-policy, ext-config).
- `src/main/tools/browser-bridge.js`: token-gated HTTP bridge on port 8731 (`/ping`, `/poll`,
  `/result`, `/task` (tracked with `track: true`: follow with GET, `/task/stop`), `/chat`) that the extension and the phone app long-poll.
- `src/main/memory/db.js` + `migrations/*.sql`: SQLite. New columns are added in `db.js` with a
  `hasCol` guard so old databases upgrade.
- `src/main/voice/`, `src/main/discord/`, `src/main/proactive.js`, `src/main/hotkey.js`.
- `src/preload/index.js`: `window.ghost`, the only renderer↔main bridge (contextIsolation on).
- `src/renderer/`: React. `screens/Main.jsx`, `components/` (chat, `tools/ToolCard.jsx`, panels),
  `styles/*.css` per area with tokens on `:root` in `styles.css`, mapped onto the shared Ghost-Prime kit
  (`styles/kit/ghost-prime.css` = verbatim `design/ghost-prime.css`, same file as the browser's; `.gp`
  and Night/Day `theme-day` on `<html>`, set by `theme.js`). Liquid Glass is `styles/kit/liquid-glass.{css,js}`,
  a copy of `../shared/design/`: mark an element with `data-lg`, and read the rules at the top of both files
  (most trouble is an ancestor with opacity or a filter, which makes the glass blind; `smoke-window-ui` finds
  that); `GhostMark.jsx` (the mark), `RunBar.jsx`
  (working / you have control); `dev/mock-ghost.js` (with
  `dev/fake-shots.js`) backs `npm run design`.
- `../browser/`: the Ghost-Prime Browser (its own repo). It joins the bridge as the browser device
  "Ghost-Prime Browser" (`browser/electron/ghost-link.js`) and answers the extension's command set
  with the extension's own page code (copied by `npm run link:sync` there). It finds the bridge through
  `<appData>/Ghost-Prime Link/bridge.json`, written at startup by `writeBrowserLink()` in
  `tools/ext-config.js`. Changing an extension command means changing `ghost-link.js` too;
  `scripts/smoke-browser-link.mjs` checks both end to end (needs Xvfb; on Windows it opens a real
  window, so only with `GHOST_SMOKE_LINK_VISIBLE=1`). The browser's own "Let the Ghost-Prime PC app
  use this browser" setting is off by default, so auto-launch passes `--ghost-link`, which turns the
  link on for that run only (also when the browser is already open). It is the **default
  browser**: the bridge routes browser commands to it whenever it's connected unless he picked
  another device (`GHOST_DEFAULT_BROWSER=''` turns that off), and auto-launch opens it before
  Chrome (`findGhostBrowser()` in `browser.js`; `GHOST_PRIME_BROWSER_BIN=''` turns that off, and the
  offline runner sets it so tests never open it).
- `extension/`: MV3 Chrome extension. On the Chromebook Chrome loads a **deployed copy**
  (`GHOST_EXT_DEPLOY`, synced by the running app or `npm run ext:deploy`); edits need that sync and
  a reload at `chrome://extensions` or the old code keeps running.
- `phone-app/`: Kotlin phone app. Build with `./gradlew assembleDebug` and test with
  `./gradlew testDebugUnitTest` (both without a phone); bump `versionCode`/`versionName` in
  `app/build.gradle.kts` for each new APK.
- `assets/icons/` from `scripts/make-icons.mjs` (the red ghost, same as the browser, every size).

## Adding a tool

A tool exists twice: for Claude, and for Gemini and Azure. Add it to the matching MCP server in `provider.js` (and its name list,
e.g. `REMINDER_TOOL_NAMES`, plus a line in the system prompt if the model needs to know when to use
it), to `toolSpecs` and the `executeTool` switch in `tools/index.js`, to `READ_ONLY_TOOLS` in
`plan-gate.js` if it changes nothing, and a glyph in `ToolCard.jsx`. Claude tools are made through
`guardTool(sdkTool)` so nothing runs after Stop; anything that waits should also take
`activeClaudeSignal`. Write a `scripts/smoke-*.mjs` for it and add it to the offline runner.

## Style

- Plain JS (ESM), no TypeScript, no semicolons, 2-space indent, single quotes. Comments explain why
  in full sentences; match the density around you.
- Commit messages: short lowercase title `area: what changed`, then a plain-English body saying
  what was verified and what was not. Never add a `Co-Authored-By:` line,
  session link or any other AI attribution.
- Tool output and errors shown to him go through `friendly-error.js`: no stack traces in the chat.

## Platform notes

On Windows the terminals (PowerShell), files, programs, the network, opening things, Chrome and spoken replies have
their own way (`tools/windows.js`, `tools/shell-sessions.js`, `voice/index.js`). It has been tried with stand-ins for
Windows' programs, not on a real Windows. Still Linux-only: the microphone for push-to-talk (`arecord`; on Windows the
app says so) and `screen.js` (`xdotool`/`scrot`). Setting it up there: `../docs/history/pc-app-handoff-windows-2026-10-12.md` §5.
`GHOST_OZONE` and `GHOST_GPU` are Linux-only and already guarded. On Windows set
`GHOST_BRIDGE_EXT_HOST=127.0.0.1`, `GHOST_PHONE_HOST=<laptop Wi-Fi IP>`, and allow TCP 8731 in
the firewall for the phone.
