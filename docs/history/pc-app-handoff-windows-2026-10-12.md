> **Archived session notes.** Written for an earlier state of the project (the showcase kit, `android-connector/` and the `ghost-prime` branch no longer exist under those names). For current facts read the root `README.md`, `ARCHITECTURE.md` and `CLAUDE.md`.

# Ghost-Prime on Windows — handoff for a fresh Claude Code session

Written 12 Oct 2026 on the school Chromebook, at commit `2d0a7f7` on branch `ghost-prime`, for the
first session on the Windows laptop. Everything below is what the Chromebook sessions knew and the
new machine does not. Read it once, then work from the code and `showcase/FACTS.md`.

## 1. Who you are working with

- **Me**, Grade 9, Ntare Louisenlund School, Rwanda. GitHub `ivanluckz`.
- **Cost-sensitive: free options first.** Claude is used through a Pro subscription (the Claude Agent
  SDK with the Claude Code login, no API bill). Gemini is the free AI Studio tier and is used **only
  for speech** (voice in and out); the thinking is Claude (`GHOST_BRAIN_MODE=claude`). No paid
  services unless he says so.
- He types fast and short ("sup", "do that too", "rn"). He wants things done, then a plain report of
  what was done and what was not checked. He interrupts tool calls to redirect; follow the redirect.
- He is presenting Ghost-Prime at the **Rwanda Innovation Showcase on 29 October 2026** (moved
  from 29 Sep). Angle: accessibility and education.

## 2. What Ghost-Prime is (the 30-second version)

An Electron app (electron-vite, React renderer, main process in `src/main/`) that is a voice
assistant which does the task: chat that streams, a live terminal (node-pty), reversible file
tools with undo, web search and fetch, driving a real browser (Playwright, or the user's own Chrome
through a Chrome extension and a local HTTP bridge on port 8731), an Android phone connector,
reminders and timed actions, long-term memory in SQLite, voice in (Gemini or local Whisper) and
voice out (Gemini TTS, voice Kore; local Piper/espeak fallback), a Discord relay, PLAN / AUTO /
FULL AUTO modes (Shift+Tab), and a three.js holographic gem as the brand mark. Two "brains": Claude
via the Agent SDK with in-process MCP servers (`src/main/agent/provider.js`), and Gemini through an
OpenAI-compatible endpoint with `toolSpecs` / `executeTool` (`src/main/tools/index.js`).

Map: `src/main/index.js` (app, window, reminders wiring) · `src/main/agent/` (provider, router,
plan-gate) · `src/main/tools/` (browser, browser-bridge, phone, pairing, reminders, screen, jarvis,
terminal, files) · `src/main/voice/` · `src/main/memory/db.js` (+ `migrations/`) · `src/renderer/`
(React; `dev/mock-ghost.js` + `?replay=1` offline replay for demos) · `extension/` (MV3 Chrome
extension) · `android-connector/` (Kotlin app) · `showcase/` (FACTS.md, poster, slides, pitch
scripts, demo runbook, video) · `scripts/` (smoke tests, `run-offline-tests.sh`, live checks) ·
`assets/icons/` + `scripts/make-icons.py` (the gem icon in every size) · `Icons/` (the generated
gem pictures the icons were cut from).

## 2b. Update 26 Oct 2026 (Chromebook session; read this before §3)

All committed on `ghost-prime`, not pushed at the time of writing:
- **New red UI** from his Claude Design canvas "Ghost-Prime Desktop" (`18fdf69`…`7844b57`): honest
  token names (`--void --deck --accent --mint …`), default hue red (354, `/theme` still works), bundled
  Archivo, a full-width command bar, Mission control panel (LISTEN · THINK · ACT strip, Systems list),
  tool cards with READ-ONLY / RISKY tags taken from `plan-gate.js` / `confirm-gate.js`, a restyled
  "Are you sure?" dialog (Cancel focused, Esc cancels), and the `/model` picker. Checked only in the
  design preview (`npm run design`): 16 states, no page errors, replay passes. **Not yet booted in the
  real Electron window.** The showcase poster and slides still show the old cyan UI.
- **Windows port** (`0cdd603`, on top of the earlier `70065a8 7f8b770 679c679 bf5f621 ca9510a`):
  PowerShell terminals (fallback markers via `Write-Host`, `GHOST_WIN_SHELL=pwsh` for PowerShell 7),
  prompt tells both brains it is Windows/PowerShell, links open via `rundll32`, Chrome via `where`,
  voice gives a plain "not ready on Windows yet" message, `ghost-prime.cmd` launcher,
  `node scripts/run-offline-tests.mjs` runs the suites without bash. **None of it has run on Windows.**
  First on the laptop: `node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-terminal-win.mjs`
  then `node scripts/run-offline-tests.mjs`. Still Linux-only: voice capture/playback, volume
  (`pactl`), brightness, power, `screen.js`.
- **Phone**: he reports the connector worked on the real A05 (his word, 26 Oct). Phone app **v1.3**
  (`b7f91d0`, APK at `android-connector/app/build/outputs/apk/debug/app-debug.apk`): red look, a
  Connection tab, and a **Control laptop** tab (mirrored chat, send a task, quick chips, Android speech
  dictation, Confirm/Cancel for the laptop's "Are you sure?" cards via the new token-gated
  `GET/POST /confirm` on the bridge, `0189319`). v1.3 has not run on a device. Not done: tool steps in
  the phone chat (the mirror sends only messages) and a Stop button (the bridge has no stop route).

## 3. State on 12 Oct 2026

Done since the cloud session of 25–28 Sep (all on `ghost-prime`, pushed):
- **Poster** reworked (`showcase/poster/`): art in its own hero column, readable app screenshots
  inside "How it works" (shot by `showcase/poster/shots.mjs`), 29 Oct date, school name written
  "Ntare Louisenlund School". Export: `node showcase/poster/export.mjs all` (fails on overflow or
  overlapping text). The page is **full**: any new text must be paid for by removing other text.
- **Whole kit re-dated** to 29 Oct (slides, pitch card, DEMO.md, FACTS.md). Slides carry the real
  name. Slides are still the cyan theme; poster and video are red.
- **Demo video** (`showcase/video/ghost-prime-demo.mp4`, 96 s) re-voiced with Ghost's Gemini voice:
  `NARRATE_ENGINE=gemini node showcase/video/narrate.mjs` then `node showcase/video/revoice.mjs`
  (audio swap only; the raw footage is not in git) then `check.mjs`. Nobody has listened to it yet.
- **Icon**: the faceted gem (cyan/violet/magenta on a dark tile; red variant) replaced the green
  cartoon ghost everywhere: app window, launcher, extension, Android layers, `ghost-prime.ico`.
- **Timed actions**: `action_later` ("in 10 minutes open YouTube": saved, run as a new request when
  due; reported as missed if the app was closed) and `wait` (pause up to 5 min inside a task).
  Offline test 21/21, live test with real Claude 10/10, **not yet seen firing inside the app
  window**. Tool count is now 66 (Claude) / 61 (Gemini); the poster prints 64 "counted 25 Sep".
- **Browser backend** `auto`: the extension drives the signed-in Chrome when connected, otherwise
  Playwright drives Chrome itself. `GHOST_BROWSER_AUTOLAUNCH=0`: he never wants a browser opened
  for him.
- **Phone connector APK v1.2** built (versionCode 3, the cleartext fix compiled, gem icon). It has
  **never connected to the real Galaxy A05**: on the Chromebook, ChromeOS port forwarding into the
  Linux container is blocked by school policy, so the phone could never reach the bridge. **On
  Windows this problem disappears**: the bridge listens on the laptop itself; only a Windows
  Firewall rule for TCP 8731 is needed. This is the first thing worth trying on the new machine.
- A `build: v1.5.0` commit exists because `npm run build` ran once; see rule 2 below.

Still open (in rough priority):
1. Run the app on Windows at all (section 5).
2. Test the phone connector for real (pair by QR: `phone_pair`; `GHOST_PHONE_HOST` must be the
   laptop's Wi-Fi address).
3. Showcase prep: print `showcase/poster/poster-light.pdf` (A2) or `-a3.pdf`; rehearse
   `showcase/demo/DEMO.md`; recount the poster numbers the week before (64 tools / 523 checks / 3
   months were counted 25 Sep: `npm run test:offline` for the checks, the tool lists in
   `provider.js` and `tools/index.js` for the tools); a QR code to the demo video needs the video
   uploaded somewhere first (YouTube unlisted); decide whether the slides should turn red.
4. Rotate the API keys that were once committed (`.env.save`, `jarvis/config/api_keys.json` were
   in git history): Gemini, OpenRouter, Discord, Higgsfield. Not done yet.
5. The flat one-colour tray/toolbar icon (16 px) is not made; the gem is a picture, not a vector.
6. Gmail: emails sent through the Claude connector carry no signature (Gmail adds it only in its
   own compose window). He left that for later.
7. Done: the slides, slide notes and pitch card said "Claude's automatic safety check decides each
   action" in AUTO. That is false (only the poster, FACTS, DESIGN, DEMO and qa.md were fixed on
   28 Sep); fixed on 14 Oct along with the README (PDFs re-exported).

## 4. Hard rules (learned the hard way)

1. **Secrets.** `.env` is gitignored and holds real keys. Never commit it, never print values; name
   keys only. `.env` is **not in the repo**: copy it from the Chromebook by hand (section 5).
2. **Never run `npm run build`.** Its `postbuild` hook (`scripts/push-after-build.mjs`) auto-commits
   everything and pushes. Use `npx electron-vite build` to check a build.
3. **Never start the Discord bot in tests**: `DISCORD_BOT_TOKEN=` (empty) in front of any script.
4. **Never kill processes by name pattern** (`pkill -f electron`, `pgrep | xargs kill`): on the
   Chromebook it killed the Claude Code session itself twice. Find the PID and kill that PID.
5. **Showcase materials may only claim what `showcase/FACTS.md` marks as working**, with the check
   date. `showcase/DESIGN.md` holds the exact wording. Never claim the phone or extension work on
   a real device until they have.
6. Commit messages in the repo's style (short title, plain-English body, say what was verified and
   what was not). End commit messages with
   `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>` (or whatever the session's
   attribution rule says). Commit on `ghost-prime`; push only when he asks ("push").
7. Install with `npm install --legacy-peer-deps` (a peer conflict otherwise).
8. Report honestly: tests that failed, steps skipped, things not checked by eye or ear.

## 5. Getting it running on Windows

Prerequisites: Git, Node 22 (the Chromebook has v22.23.3), Google Chrome, Claude Code signed in to
the same Claude account, and for the native modules (better-sqlite3, node-pty) the Visual Studio
Build Tools with the "Desktop development with C++" workload plus Python 3 (node-gyp needs them when
`electron-rebuild` runs on `npm install`). If the school laptop forbids installing Build Tools,
try `npm install --legacy-peer-deps --ignore-scripts` first: both modules usually have prebuilt
binaries for the Electron version in `package.json` (Electron 33), and `npx electron-rebuild -f -o
better-sqlite3,node-pty` only when that fails.

Steps:
1. `git clone https://github.com/ivanluckz/Ghost-Prime.git` and `git checkout ghost-prime`.
2. Copy `.env` from the Chromebook (`~/Projects/Ghost-Prime/.env`), by USB or by pasting it. Its
   keys: `GHOST_BRAIN_MODE GHOST_PROVIDER GHOST_FALLBACK_PROVIDER OPENROUTER_API_KEY OPENROUTER_MODEL
   GEMINI_API_KEY GEMINI_MODEL GHOST_VOICE_PROVIDER GEMINI_TTS_VOICE GEMINI_TTS_MODEL GEMINI_STT_MODEL
   CLAUDE_AGENT_MODEL CLAUDE_AGENT_EFFORT CLAUDE_AGENT_THINKING GHOST_BROWSER_BACKEND
   GHOST_BROWSER_AUTOLAUNCH GHOST_BROWSER_ACTIVE_TAB GHOST_BRIDGE_PORT GHOST_BRIDGE_TOKEN
   GHOST_BRIDGE_HOST GHOST_BRIDGE_EXT_HOST GHOST_PHONE_HOST GHOST_EXT_AUTORELOAD GHOST_EXT_DEPLOY
   GHOST_GPU GHOST_OZONE HIGGSFIELD_API_KEY_ID HIGGSFIELD_API_KEY_SECRET DISCORD_BOT_TOKEN
   DISCORD_ALLOWED_USER_IDS DISCORD_CHANNEL_ID DISCORD_MODE`.
   Change for Windows: `GHOST_BRIDGE_EXT_HOST=127.0.0.1` (was `penguin.linux.test`, the Crostini
   container's name), `GHOST_PHONE_HOST=<the laptop's Wi-Fi IPv4>`, drop `GHOST_EXT_DEPLOY` (it
   pointed at a ChromeOS shared folder), ignore `GHOST_OZONE` and `GHOST_GPU` (Linux-only; the code
   guards them with `process.platform === 'linux'`).
3. `npm install --legacy-peer-deps`, then `npx playwright install chromium` (only needed for the
   Playwright browser path; the extension path needs nothing).
4. `npx electron-vite build`, then `npx electron .` to run. There is no Windows launcher yet:
   `bin/ghost-prime`, `bin/ghost-showcase` and `ghost-prime.sh` are bash. Make a `ghost-prime.cmd`
   (or a PowerShell script) that does the same: build if `out/` is missing, then `electron .`.
5. Load the extension: `chrome://extensions` → Developer mode → Load unpacked → the `extension/`
   folder. The app writes `extension/bridge-config.json` (host, port, token) at start
   (`src/main/tools/ext-config.js`); reload the extension after the app's first start.
6. Allow TCP 8731 inbound in Windows Firewall (private networks) so the phone can reach the bridge.
7. Verify: `npm run test:offline` is a bash script; on Windows run it from Git Bash, or run the
   suites one by one (`node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-<x>.mjs`).
   On the Chromebook it passed 35 suites / 539 checks with 2 browser-launch suites failing for
   environment reasons.

Known Linux-only code that will not work on Windows until ported (from `grep` on 12 Oct):
- `src/main/voice/index.js`: `arecord` (mic capture), `aplay` (playback), `espeak-ng` (local
  fallback voice), `sh -c`. Cheapest fix: move capture and playback into the renderer (MediaRecorder
  / Web Audio are cross-platform) and keep Gemini for the speech itself.
- `src/main/tools/terminal.js`, `shell-sessions.js`: spawn `bash`. Use `powershell.exe` (or
  `cmd.exe`) on `win32`; node-pty supports both through ConPTY.
- `src/main/tools/screen.js`: `xdotool`, `scrot`, `import`, `sh`. Off by default
  (`GHOST_SCREEN_TOOLS`), and the thing Windows is for: replace with a Windows backend (see the
  blueprint below).
- `src/main/tools/jarvis.js`: `xdg-open` → `shell.openExternal` / `start`.
- `src/main/tools/browser.js`: `sh -c command -v` to find Chrome → `where` or the known install
  paths. Chrome profile path defaults assume `~/.config/google-chrome`.
- `src/main/index.js`: the Ozone/X11 relaunch and the software-GL gem tiers are Linux-only and
  already guarded; on a real GPU the gem can run at full quality (`GHOST_GPU=high`).
- Scripts that write to `/mnt/chromeos/...` (`scripts/deploy-extension.mjs` with `GHOST_EXT_DEPLOY`)
  are Chromebook conveniences; not needed on Windows.

## 6. What Windows is for (the plan, in order)

This is the point of the laptop: the Chromebook's Linux container blocked whole-computer control,
real audio devices, inbound connections and the GPU. The design for the unblocked version lives in
the private blueprint repo **`github.com/ivanluckz/ghost-prime-unbound`** (`START-HERE.md`,
`ROADMAP.md`, `design/platform-backend.md`, `docs/windows.md`, `docs/local-ai.md`); clone it next
to this repo and read `START-HERE.md`. No code lives there, only the plan.

1. **Run the proven core on Windows** (section 5) and fix the Linux-only parts above as you hit them.
2. **Safety pop-up before dangerous actions.** Today AUTO mode acts with no "Are you sure?"
   (FACTS §5; the poster says so). Whole-computer control makes this the first feature, not a later
   one: deleting files, sending messages, payments and system settings must ask.
3. **Whole-desktop control**: a `PlatformBackend` (screenshot / click / type / key / window list)
   for Windows (nut.js or similar for input, desktop capture, Windows UI Automation for a
   numbered list of controls, the same trick the browser tools use). Port `screen.js` onto it.
4. **Voice like Jarvis**: wake word ("Hey Ghost"), offline STT (faster-whisper) and TTS (Piper),
   barge-in. Keep Gemini speech as the online option.
5. **Local brain** (Ollama) with the existing router, if the laptop has 16 GB; else Claude-only.
6. **Always-on**: start with Windows, tray icon, global hotkey (`hotkey.js` exists), notifications.
7. **Phone over USB** (adb) as a second transport next to Wi-Fi.
8. Bonus: real screen recording for the demo video, Office files, the bug-bounty lab on WSL.

Build order he agreed to: safety pop-up, then desktop control, then wake word.

## 7. Verification that exists

- `npm run test:offline` (35 suites). Individual suites: `scripts/smoke-*.mjs` with
  `--import ./scripts/lib/register-offline-stubs.mjs` (stubs electron, sqlite, discord **and the
  Claude SDK**, which then answers "ok"); `register-live-stubs.mjs` keeps the real Claude SDK for
  live checks (`scripts/live-timed-actions.mjs`).
- `npx electron-vite build` for a build check. `npm run design` serves the renderer with a mock
  backend at `http://127.0.0.1:5199/?skipIntro=1` (`&replay=1` for the scripted demo,
  `&showcase=1` for presenter mode); `scripts/design-capture.mjs` screenshots it.
- `showcase/demo/preflight.sh --live` and `showcase/demo/verify-replay.mjs` for the demo.
- Phone and extension have end-to-end tests against a fake phone and a headless browser
  (`scripts/fake-phone.mjs`, `smoke-extension-e2e`), never a real device.

## 8. Prompt for the new session

Paste this as the first message in Claude Code on the Windows laptop, from inside the cloned repo:

> Read HANDOFF-WINDOWS.md first; it is the handoff from the Chromebook sessions and says who I am,
> what Ghost-Prime is, the rules, and the plan for Windows. Then get Ghost-Prime running on this
> Windows laptop: check what is installed (Node, Git, Chrome, build tools), install what is missing
> with free tools only, tell me exactly where to put the .env file I will copy from the Chromebook
> (never ask me to paste its values into the chat), build with `npx electron-vite build` (never
> `npm run build`), start it, and tell me what works and what breaks. Fix the Linux-only parts the
> handoff lists as you hit them, commit each fix on the ghost-prime branch with a clear message, and
> do not push until I say push. When it runs, the first two things I want are: the phone connector
> actually connecting to my Galaxy A05 over Wi-Fi, and the "Are you sure?" pop-up before dangerous
> actions. Keep reports short and honest about what you could not verify.
