# Ghost-Prime

A local AI agent (built on a Chrome OS / Crostini Chromebook, being moved to Windows) that **chats, runs terminal commands, reads/writes
files, searches the web, drives a real browser, listens and talks, and remembers across
sessions** — wrapped in a Higgsfield-generated cinematic intro.

> **Status:** see `../ARCHITECTURE.md` for how it fits with the other apps and
> `../docs/history/pc-app-handoff-windows-2026-10-12.md` for older notes. Day-to-day setup: Claude does the
> thinking (`GHOST_BRAIN_MODE=claude`), Gemini's free tier does speech only.

---

## What it does

- **Two brains, both free** — the current setup pins Claude (`GHOST_BRAIN_MODE=claude`) and uses
  Gemini only for voice. In `auto` mode every turn is routed (`GHOST_BRAIN_MODE=auto`) between **Gemini**
  (free AI Studio key; plain chat, dropped images, reminders and clipboard) and **Claude** (the **Claude
  Agent SDK** on your **Claude Code login**, no API key; hard/long tasks and computer-control
  turns). Claude uses Claude Pro's Agent-SDK allotment; with usage credits off it simply pauses when
  spent and **never charges**. See [Switching the brain](#switching-the-brain-env). A third brain, your
  own **Azure** deployment, is billed by Azure and only answers when you choose it. See [Azure](#azure-optional).
- **Streaming chat** with **Markdown** rendering (code blocks, lists, links), stop/abort mid-stream.
- **Autonomy modes — Shift+Tab** to cycle (like Claude Code): **PLAN** (read-only: it looks things up
  and answers with a numbered list of what it *would* do) → **AUTO** (acts on its own, but risky steps
  such as deleting, risky commands, paying or sending wait for your OK on an "Are you sure?" card) →
  **FULL** (no checks). Shown in the top bar. The app starts in FULL AUTO.
  Once a task has read text from outside, AUTO also asks before a command that sends something out, runs what
  came from the web or hides what it does, before reading keys and passwords or, on Windows, a folder on another
  computer, before changing what starts by itself, and before saving a memory or planning a task for later.
- **Text from outside is no order** — a web page, a search result, a PDF, a download or the phone's screen can
  hold "assistant, now do …". Such text reaches the AI marked as someone else's words, to read and not to follow.
  And in no mode does a command of the agent answer an "Are you sure?" card: only you do.
- **Dry run** — when PLAN mode has answered with its plan, a **Run it** bar appears above the
  composer. One click switches to AUTO and carries the plan out; **Not now** keeps it a plan.
- **Tools the agent can use:** live persistent terminals (`shell_run` — there is no `Bash` tool; shell
  work runs in terminals you can watch), `Read`, `Write`, `Edit`, `Glob`, `Grep`, `WebFetch`,
  `WebSearch`, reversible file ops + undo, reminders, clipboard, plus a **persistent, visible browser**
  (navigate / read / click / fill / screenshot). The Gemini and Azure brains get the equivalent set from
  `src/main/tools`. **Stop** also ends the command that is running, as Ctrl+C does; one started in the background
  goes on. Of a very long output the AI gets the start and the end.
- **Live tool feed** — each tool call shows a typed glyph, args, elapsed time, collapsible output,
  and **inline screenshots** from the browser.
- **Mission Control layout** — a right-hand **Activity** panel shows live browser status, the running
  task with a timer, the queue, and a streaming tool feed; toggle it from the top bar (**◨**).
- **Liquid Glass** — the bars and panels are glass: the edges bend and split what is behind them, the
  middle is frosted, a light follows the pointer. Night, Day, any accent colour. Settings → Appearance has
  Auto, Full, Frosted and Off; Auto measures what the computer can draw and steps down by itself, and
  without graphics hardware the panels are solid.
- **Waits for the internet** — when it drops, a message or a task that is halfway waits, says so above the
  composer, and goes on by itself when it is back: finished steps aren't done again, and the brain is told how
  long it took. Up to 12 hours (`GHOST_OFFLINE_WAIT_MINUTES`), or until you press Stop.
- **Voice** — push-to-talk speech input and spoken replies. With a `GEMINI_API_KEY` set it uses
  Gemini's free-tier STT/TTS by default; `GHOST_VOICE_PROVIDER=local` (or no key) runs fully
  offline on **Whisper** + **espeak-ng** / **Piper**. **Azure Speech** can do both instead (free up to a
  monthly amount, see [Azure](#azure-optional)). Instant spoken acknowledgements either way.
- **Two ways to work** — **Talk** (it says what it is doing) or **Just do it** (`/instant`, the bolt in the
  top bar): it acts at once, thinks as little as it can, never speaks, and answers "Done." or just the
  fact you asked for. It still says when something failed. `/talk` switches back; the choice is remembered.
- **Live voice** — the wave button by the mic (or `/live on`) keeps one connection open to Gemini's
  Live API, so there is no record-then-transcribe step. Keep talking while it works: each request joins
  the queue. "Stop" clears it. Follows the mode above: Talk answers aloud, Just do it stays silent.
  Needs `GEMINI_API_KEY`; the mic is streamed to Google the whole time it is on.
- **Memory** — the agent calls `memory_save` / `memory_recall` to remember facts and preferences
  **across sessions** (SQLite-backed); the most important memories are auto-injected each turn.
- **Chat history** — every conversation is saved; reopen past chats from the sidebar (**Ctrl+N**
  for a new one).
- **Present, not just reactive** — a morning briefing and idle check-ins (`GHOST_PROACTIVE`),
  reminders, chats auto-distilled into memories when you leave them (`GHOST_AUTO_SUMMARIZE`), and a
  global wake-up hotkey (`Ctrl+Shift+G`, recordable in Settings).
- **Discord remote control** — DM the bot (or @mention it / use `DISCORD_CHANNEL_ID`) from your
  phone and it acts on your machine; `!mode`, `!brain`, `!stop`, `!status`. Locked to
  `DISCORD_ALLOWED_USER_IDS`. **Off until switched on** (Settings → Control from Discord, or `DISCORD_ENABLED=1`).
  Confirmations of a task sent from Discord come to that channel as Approve / Decline buttons (the window shows
  them too). The Ghost-Prime Browser runs the same bot while this app is closed (`ghost://discord` there); when
  both are open this app takes it, through a shared lock (`src/main/discord/owner.js`).
- **Scheduled tasks** — `node scripts/run-task.mjs "…"` fires a prompt at the running app (launching
  it if needed) from cron / a systemd timer.
- **Installed app** — appears in the Chrome OS launcher as **Ghost-Prime**.

## Quick start

```bash
npm install                      # Node 22.12 or newer, 24 is best (see "Installing"); also fetches Electron
npx electron-vite build          # build to out/ (NOT `npm run build`: its postbuild hook commits and pushes)

# install the `ghost-prime` terminal command (one-time):
ln -sf "$PWD/bin/ghost-prime" ~/.local/bin/ghost-prime

ghost-prime            # start from any terminal (Linux; on Windows: npx electron .)  (also: stop | status | -f for foreground)
# or: ./ghost-prime.sh  ·  or search "Ghost-Prime" in the Chrome OS launcher
npm run dev            # dev mode with HMR
```

Out of the box you need **both** a free `GEMINI_API_KEY` (plain chat / vision turns) and the
**`claude` CLI installed and logged in** (hard and computer-control turns) — no paid API key. Pin a
single brain with `GHOST_BRAIN_MODE` if you only have one (see below).

### Installing

Node 22.12 is the minimum; take a current 24 or newer if you can. npm 11.16 and newer follow the
`allowScripts` list in `package.json`, which leaves out two install scripts nobody needs here. Older ones
(`npm -v` tells; Node 22 brings npm 10) ignore that list, and then:

- **Windows without Visual Studio:** `npm install` stops at `better-sqlite3`, trying to compile what the
  package already contains. Use `npm ci --ignore-scripts`, then `node scripts/postinstall.mjs`.
- **Linux:** put `ONNXRUNTIME_NODE_INSTALL=skip` in front, or it also downloads NVIDIA files.

Reading a PDF needs `pdftotext`: `sudo apt install -y poppler-utils`, on Windows
`winget install oschwartz10612.Poppler`.

On Linux the terminals (`node-pty`) are compiled, which needs `sudo apt install -y build-essential python3`.
On one older than Debian 12 or Ubuntu 22.04 so is SQLite, which takes a few minutes. Not sure whether an
install is complete? `node scripts/postinstall.mjs` checks it and builds what is missing.

### Voice setup (local, free)

This is the `GHOST_VOICE_PROVIDER=local` path — the default whenever no `GEMINI_API_KEY` is set.
(With a key, voice goes through Gemini's free tier unless you pin `local`; models/voice are
`GEMINI_STT_MODEL`, `GEMINI_TTS_MODEL`, `GEMINI_TTS_VOICE`.)

- **Speech-to-text** is automatic: the first voice command downloads `whisper-tiny.en` (~40 MB,
  cached under `vendor/transformers-cache/`). Bump accuracy with `GHOST_WHISPER_MODEL=Xenova/whisper-base.en`.
- **Text-to-speech** uses **espeak-ng**: `sudo apt-get install -y espeak-ng`.
- **Better voice (optional):** drop the **Piper** binary at `vendor/piper/piper` and a voice at
  `vendor/piper/voices/en_US-amy-medium.onnx` — Ghost-Prime auto-prefers it over espeak-ng.

### Switching the brain (`.env`)

Ghost-Prime routes **every chat turn between two brains**: **Gemini** (free AI Studio key — plain
chat, dropped images, reminders and clipboard) and **Claude** (`claude` CLI login — hard/long tasks and
computer-control turns). **Both brains have tool use** (terminal, browser, files, memory). If one
brain is unavailable (rate limit / auth) the turn falls over to the other.

```dotenv
GHOST_BRAIN_MODE=auto                # auto | gemini | claude | azure — auto = per-turn heuristic (never azure)
GHOST_CONTROL_BRAIN=claude           # claude | gemini — where browser/terminal/file/app turns go
CLAUDE_AGENT_MODEL=sonnet            # sonnet | opus | haiku for the Claude brain
GEMINI_API_KEY=                      # https://aistudio.google.com/apikey (free tier)
GEMINI_MODEL=gemini-2.5-flash

# Background work ONLY (session auto-summaries, proactive check-ins) — never chat:
GHOST_PROVIDER=gemini                # claude-agent | gemini | azure
GHOST_FALLBACK_PROVIDER=gemini       # backup for those calls when GHOST_PROVIDER=claude-agent
```

> **The model button** in the message box picks who answers: Automatic, a Claude model, a Gemini model that your key can use, or
> your Azure deployment. It is saved, also across restarts.
> In chat, `/brain auto|gemini|claude|azure` overrides the routing (saved as well) and `/model
> sonnet|opus|haiku` picks the Claude model. `GHOST_MODEL` overrides the model for the
> background calls above (a leftover `openrouter` setting is treated as `gemini`); `CLAUDE_AGENT_EFFORT=low` (medium | high |
> xhigh | max) and `CLAUDE_AGENT_THINKING=0` tune the Claude brain's speed.

### Azure (optional)

Your own **Azure OpenAI** deployment can be a third brain, and **Azure Speech** the voice. Set them up in
**Settings → Azure**: what you enter is tested before it is saved, and the keys are encrypted by the system and
never shown again (on Linux without a keyring they are kept in a file only your account can read, and Settings
says so). Or use `.env`:

```dotenv
AZURE_OPENAI_ENDPOINT=https://my-resource.openai.azure.com   # or just: my-resource
AZURE_OPENAI_API_KEY=                # Azure portal → the resource → Keys and Endpoint
AZURE_OPENAI_DEPLOYMENT=gpt-6-luna   # the deployment's own name, not the model's
AZURE_SPEECH_REGION=southafricanorth # a Speech resource has its own region and key
AZURE_SPEECH_KEY=
GHOST_VOICE_PROVIDER=azure           # chooses the voice above (saving one in Settings does that by itself)
```

- **The brain** costs money, so `auto` never picks it. It answers once you pick it with the model button or `/brain azure`, until you pick another
  (on Discord `!brain azure`, until the app closes), always with `GHOST_BRAIN_MODE=azure`, and when Claude is unavailable and
  there is no Gemini key (the reply says so then). It uses the same tools as the Gemini brain, so the
  deployment must be able to call tools. Saving checks that with one tiny message (a fraction of a cent).
  `image_analyze` still needs the Gemini key.
- **What it used** is counted in tokens per month and shown in Settings → Azure, where you can set a monthly stop.
  Azure's own budgets only send a warning. At the stop nothing more goes to Azure until the next month, also in
  the middle of a task. Only this app counts: the browser and the phone have their own.
- **The voice** has a free amount every month on Azure's free tier (F0): 500,000 characters read aloud and 5 hours
  of listening. Past that Azure refuses, and the usual voice takes over (Gemini, else the local one). It listens
  in the language of the voice you pick; Kinyarwanda isn't one of them. On Windows it only talks (there is no
  voice input there), and Live voice stays with Gemini.
- An address that isn't one of Microsoft's own (a company gateway) would get your key and your chats, so it is
  refused until you allow it in Settings or name it in `AZURE_OPENAI_TRUST_HOST`.
- When Azure's content filter blocks a message, the chat says so. No other AI answers it instead, and it isn't sent
  again with your next message.
- Tested against a stand-in only (`npm run test:offline azure`), not yet against a real Azure resource.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Launch in dev (Vite HMR + Electron). |
| `npm run build` | Build to `out/`; with `GP_AUTOPUSH=1` it then **auto-commits + pushes** the current branch (see below), otherwise it doesn't. Use `npx electron-vite build` for a build with no git side effects. |
| `npm start` | `electron-vite preview` — build, then run without HMR. |
| `npm run rebuild` | Compile `node-pty` again (`postinstall` does it when it doesn't load). An Electron update doesn't need it. |
| `npm run ext:deploy` | Copy `extension/` to `GHOST_EXT_DEPLOY` (a Chrome OS shared folder) so host Chrome can load it. Chrome loads the **deployed** copy — re-run + reload at `chrome://extensions` after extension edits. |
| `node scripts/run-task.mjs "…"` | Send a prompt to the running app's `/task` endpoint (cron / timers); launches the app via `bin/ghost-prime` if it is down. |
| `npm run test:offline` | Every test that needs no internet, or only those with a name: `npm run test:offline terminal`. On Windows `node scripts/run-offline-tests.mjs`. One that can't run on this computer is shown as `[SKIP]` with the reason, and not counted as passed. |
| `npm run bridge:smoke` | Multi-device bridge end to end with a simulated phone connector, on a private port — no Electron, no LLM. |
| `node scripts/smoke-bridge.mjs` | Browser-bridge transport (poll / result / token / `/task` / extension live-reload) with a fake extension, on a private port — no Chrome, no LLM. |
| `node scripts/fake-phone.mjs` | Attach a simulated phone to a **live** app to exercise the phone tools. |
| `npm run smoke:db` | Integration test for persistence + memory (temp DB, no LLM, no cost). |
| `npm run smoke:summary` | Auto-summary DB layer (migration, summary state, session-attributed memories) — no LLM. |
| `bash scripts/electron-db-smokes.sh` | Both of these and `smoke:persistence`, also without a screen (CI runs it). |
| `node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-brain-router.mjs` | Which brain each kind of message routes to (no LLM). |
| `node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-internet.mjs` | Losing the internet in the middle of a task, on each brain. Runs the real Claude CLI against a stand-in for its API. |
| `node --import ./scripts/lib/register-offline-stubs.mjs scripts/smoke-azure.mjs` | Azure as a brain, its settings and its errors, against a stand-in for Azure (no key, no cost). `smoke-voice-azure.mjs`: the same for the voice. |
| `node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-env-bool.mjs` | Boolean env-flag parsing (`envBool`): every accepted spelling + defaults (no LLM). |
| `node scripts/smoke-proactive.mjs` | Proactive engine's morning-briefing bookkeeping (delivered-once-per-day, bounded retries) — in-memory stubs, no LLM, no DB, no Electron. |
| `node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-gemini-agent.mjs` | Gemini brain + tools end to end (free tier). |
| `node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-phone-tools.mjs` | The agent's `phone_*` tools against the simulated Android connector (no LLM). |
| `node scripts/ui-capture.mjs <outdir>` | Screenshot the running app's UI states over CDP (start it with `--remote-debugging-port=9333`); prints PAGEERROR on renderer crashes. |
| `node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-gemini-browser-vision.mjs` | Proves the Gemini brain can see browser screenshots (free tier, same browser env prefix as below). |
| `node scripts/smoke-claude-agent.mjs` | Headless check that the Claude brain streams (spends Pro allotment). |
| `node scripts/smoke-claude-agent-tools.mjs` | Exercise the Claude brain's tools (honours `GHOST_TEST_PERMISSION`; spends Pro allotment). |
| `GHOST_BROWSER_BACKEND=playwright GHOST_BROWSER_HEADLESS=1 node scripts/smoke-claude-agent-browser.mjs` | Drive the Playwright browser through the Claude brain (spends Pro allotment). |
| `GHOST_BROWSER_BACKEND=playwright GHOST_BROWSER_HEADLESS=1 GHOST_BROWSER_CHANNEL=chromium GHOST_BROWSER_PROFILE=isolated node scripts/smoke-browser-click.mjs` | browser_click edge cases (hidden duplicates, iframes, selectors) — no LLM. |
| `node scripts/smoke-browser-control.mjs` | Browser control layer end to end (refs, annotated screenshots, popups, dialogs, downloads) — no LLM. Prefix with `GHOST_BROWSER_HEADLESS=1 GHOST_BROWSER_CHANNEL= GHOST_BROWSER_PROFILE=/tmp/ghost-pw GHOST_BROWSER_BACKEND=playwright`. |
| `node scripts/smoke-tools.mjs` | Bare terminal + Playwright sanity check (no app code, no LLM). |
| `node scripts/voice-transcribe.mjs` | The Whisper STT worker the app spawns per utterance (not run by hand). |

The Playwright-backed smokes need the bundled browser: `npx playwright install chromium`, once and again after
every Playwright update.

### Browser control

The agent sees the page as a numbered list (`browser_get_page` → `[12] "Log In"`) and acts by number
(`browser_click { ref: 12 }`), or takes `browser_screenshot { annotate: true }` to get those numbers
drawn on the image. Every action reports where it landed, whether the page changed, and any dialog,
download or new tab it caused. Related `.env` switches:

```dotenv
GHOST_BROWSER_BACKEND=playwright     # auto | extension | playwright (school blocks dev-mode extensions → playwright)
GHOST_CONTROL_BRAIN=claude           # computer-control turns (browser/terminal/files/apps) → claude; set gemini to keep them free
GHOST_BROWSER_DIALOGS=accept         # accept | dismiss — how confirm()/prompt() dialogs are answered (always reported)
```

### Configuration reference (`.env`)

Every switch the app reads, with its **code default** (what you get when the line is absent).
Every on/off flag takes the same spelling: `1` / `0` is canonical, and `true`/`on`/`yes` and
`false`/`off`/`no` are accepted aliases (`src/main/env.js` → `envBool`). Unset or empty = the default.
What is in `.env` is for the app: its terminals and the apps it opens don't get it, so `printenv` shows no keys.

**Brains & models**

| Variable | Default | Meaning |
|---|---|---|
| `GHOST_BRAIN_MODE` | `auto` | `auto` \| `gemini` \| `claude` \| `azure` — chat routing; `auto` picks per turn (never `azure`). The model button and `/brain` override it. |
| `GHOST_CONTROL_BRAIN` | `claude` | `claude` \| `gemini` — brain for browser / terminal / file / app-control turns. |
| `GEMINI_API_KEY` | — | Free AI Studio key. Needed for the Gemini brain, Gemini voice and vision. |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Gemini chat model. |
| `AZURE_OPENAI_ENDPOINT` | — | Your Azure OpenAI or Foundry resource: its address, or just its name. Billed by Azure. What is saved in Settings → Azure comes first. |
| `AZURE_OPENAI_API_KEY` | — | That resource's key. |
| `AZURE_OPENAI_DEPLOYMENT` | — | The deployment's own name. |
| `AZURE_OPENAI_TRUST_HOST` | — | Host name of an address that isn't Microsoft's, to allow it anyway. |
| `CLAUDE_AGENT_MODEL` | `sonnet` | `sonnet` \| `opus` \| `haiku` — Claude brain model (`/model` in chat). |
| `CLAUDE_AGENT_EFFORT` | `low` | `low` \| `medium` \| `high` \| `xhigh` \| `max` (Haiku 4.5 has none). |
| `CLAUDE_AGENT_THINKING` | `1` | `0`: as little thinking as the model can do, for the fastest first token (`/thinking off` in chat does the same per session). The newest models always think a little. |
| `GHOST_PROVIDER` | `gemini` | `claude-agent` \| `gemini` \| `azure` — **background only** (auto-summaries, proactive lines). |
| `GHOST_FALLBACK_PROVIDER` | `gemini` | Backup for those background calls when `GHOST_PROVIDER=claude-agent` is unavailable. |
| `GHOST_MODEL` | — | Overrides the model for background calls on any OpenAI-compatible provider (not on Azure: there it is the deployment). |
| `GHOST_CANVA` | `1` | `0` skips spawning the Canva MCP server for the Claude brain (saves tokens; needs Node ≥ 22 when on). |
| `GHOST_SCREEN_TOOLS` | `0` | `1` enables the experimental `screen_screenshot` desktop tool (limited on Crostini). |
| `GHOST_RUN_MAX_MINUTES` | `15` | Hard time cap per task, every brain (`0` = off). `/cap <minutes>` in the chat overrides it and is saved. |
| `GHOST_RUN_MAX_TURNS` | `60` | Hard step cap per task for the Claude brain (`0` = off; Gemini and Azure stop after 30 tool rounds). |
| `GHOST_OFFLINE_WAIT_MINUTES` | `720` | How long a task waits when the internet is gone, before it says so and stops (`0` = it fails at once). Waiting doesn't count towards the time cap. |

**Behaviour**

| Variable | Default | Meaning |
|---|---|---|
| `GHOST_PROACTIVE` | `1` | `0` turns off the morning briefing and idle check-ins. |
| `GHOST_PROACTIVE_IDLE_MIN` | `25` | Minutes of silence before a check-in (never more often than every 90 min, 08:00–22:00 only). |
| `GHOST_AUTO_SUMMARIZE` | `1` | `0` stops distilling a chat into memories when you leave it. |
| `GHOST_HOTKEY` | `CommandOrControl+Shift+G` | Default global wake-up accelerator; a combo recorded in Settings wins. |
| `GHOST_PAGE_CONTEXT` | `1` | `0` stops feeding the current browser tab's page into the prompt. |
| `GHOST_DEBUG` | `0` | `1` prints background-call failures (auto-summary / proactive) to the console. |

**Voice**

| Variable | Default | Meaning |
|---|---|---|
| `GHOST_VOICE_PROVIDER` | `gemini` if `GEMINI_API_KEY` is set, else `local` | `gemini` \| `local` (Whisper + espeak-ng/Piper) \| `azure`. A voice saved in Settings → Azure comes before it. |
| `AZURE_SPEECH_REGION` / `AZURE_SPEECH_KEY` | — | The Speech resource's region (like `southafricanorth`) and key. Not the ones of the chat above. |
| `AZURE_SPEECH_VOICE` | `en-US-AvaMultilingualNeural` | Any of Azure's voices; it also listens in that voice's language. |
| `GEMINI_LIVE_MODEL` | `gemini-3.8-live` | Gemini Live model for Live voice. |
| `GEMINI_STT_MODEL` | `gemini-2.5-flash` | Gemini speech-to-text model. |
| `GEMINI_TTS_MODEL` / `GEMINI_TTS_VOICE` | `gemini-2.5-flash-preview-tts` / `Kore` | Gemini text-to-speech model and voice. |
| `GHOST_WHISPER_MODEL` | `Xenova/whisper-tiny.en` | Local Whisper model (e.g. `Xenova/whisper-base.en`). |

**Browser**

| Variable | Default | Meaning |
|---|---|---|
| `GHOST_BROWSER_BACKEND` | `auto` | `auto` \| `extension` \| `playwright`. |
| `GHOST_BROWSER_AUTOLAUNCH` | `1` | `0` stops auto-launching Chrome for the extension backend. |
| `GHOST_CHROME_BIN` | — | Chrome binary to launch (else `google-chrome` / `chromium` on PATH). |
| `GHOST_BROWSER_ACTIVE_TAB` | `1` | `0` pins the agent to its own tab instead of the one you are looking at. |
| `GHOST_BROWSER_FOCUS` | `0` | `1` brings the agent's tab to the foreground while it acts. |
| `GHOST_BROWSER_CHANNEL` | `chrome` | Playwright channel; empty string = bundled Chromium. |
| `GHOST_BROWSER_HEADLESS` | `0` | `1` hides the Playwright browser. |
| `GHOST_BROWSER_PROFILE` | `~/.config/google-chrome` | Playwright user-data dir: your real Chrome profile (close Chrome first), `isolated` (a separate `~/.config/ghost-prime/browser-profile`, log in once), or any path. |
| `GHOST_BROWSER_NO_SANDBOX` | `0` | `1` passes `--no-sandbox` to the Playwright browser. |
| `GHOST_BROWSER_DIALOGS` | `accept` | `accept` \| `dismiss` — how confirm()/prompt() dialogs are answered. |

**Bridge (extension / phone / scripts)**

| Variable | Default | Meaning |
|---|---|---|
| `GHOST_BRIDGE_PORT` | `8731` | Local HTTP bridge port. |
| `GHOST_BRIDGE_TOKEN` | a random token the app creates on first run | Shared secret. Leave it unset to use the saved random one (`<appData>/Ghost-Prime Link/bridge-token`; the extension and the Ghost-Prime Browser pick it up automatically). The phone has a token of its own, `phone-token` in the same folder, and gets it from the pairing QR. Set it to use your own; outside the real app (tests) the default is `ghost-local`. |
| `GHOST_BRIDGE_HOST` | `127.0.0.1` | `0.0.0.0` lets a phone / host browser reach it — refused (downgraded to loopback) while the token is still the default. |
| `GHOST_BRIDGE_URL` | `http://127.0.0.1:8731` | Where `scripts/run-task.mjs` posts tasks. |
| `GHOST_LAUNCH_CMD` | `bin/ghost-prime`, else `gtk-launch ghost-prime` | How `run-task.mjs` starts the app when it is down; `GHOST_LAUNCH_WAIT_S` (`90`) caps the wait. |
| `GHOST_EXT_AUTORELOAD` | `0` | `1` watches `extension/` and reloads it in Chrome on change (mirroring to `GHOST_EXT_DEPLOY` first). |
| `GHOST_EXT_DEPLOY` | — | Shared folder the extension is mirrored to (`npm run ext:deploy`). |

**Discord**

| Variable | Default | Meaning |
|---|---|---|
| `DISCORD_BOT_TOKEN` | — | Unset = the bot never starts. |
| `DISCORD_ENABLED` | — | `1` turns the bot on, like the switch in Settings (off by default). |
| `DISCORD_ALLOWED_USER_IDS` | — | Comma-separated user ids allowed to command the bot (everyone else is refused). |
| `DISCORD_CHANNEL_ID` | — | Server channel the bot answers in without an @mention. DMs always work. |
| `DISCORD_MODE` | `auto` | `plan` \| `auto` \| `full` — default autonomy for Discord sessions (`!mode`). |

**Window / platform**

| Variable | Default | Meaning |
|---|---|---|
| `GHOST_GPU` | `1` | `0` forces software rendering (see gotchas). |
| `GHOST_OZONE` | `x11` | `x11` \| `wayland` \| `auto` — which display server the window uses on Linux; `x11` is the one with hardware graphics under Crostini. Electron only takes it from its command line: `ghost-prime` passes it, `npm run dev` always asks for x11, and `npm start` / `npx electron .` restart the app once when it landed on the wrong one (`npx electron . --ozone-platform=x11` avoids that). |
| `GHOST_NATIVE_FRAME` | `0` | `1` uses the OS title bar (escape hatch for lost clicks on Wayland). |
| `GHOST_SINGLE_INSTANCE` | `1` | `0` allows a second instance (the `GHOST_CAPTURE` flow skips the lock too). |
| `GHOST_CAPTURE` | — | Path: boot headless, skip the intro, screenshot the UI there and quit (verification). |
| `GHOST_PUSH_MSG` | — | One-off commit message for the `postbuild` push. |
| `GHOST_TEST_PERMISSION` | `bypassPermissions` | Permission mode for `smoke-claude-agent-tools.mjs` only. |

`HIGGSFIELD_API_KEY_ID` / `HIGGSFIELD_API_KEY_SECRET` in `.env` are **not read by the app** (the
intro video was generated offline) — safe to delete.

### Pushing & commit messages

Every `npm run build` runs a `postbuild` hook (`scripts/push-after-build.mjs`) that commits any
pending changes and pushes the current branch — so the latest build is always backed up on GitHub.
The commit message is **"what you changed"**, resolved in this order:

1. **`GHOST_PUSH_MSG`** env var — one-off: `GHOST_PUSH_MSG="reworked the sidebar" npm run build`
2. **`COMMIT_MSG.txt`** (repo root) — type a summary into this file, then `npm run build`. The first
   line becomes the commit title; the file is **cleared after each push**. It's gitignored, so it
   never lands in the repo.
3. Otherwise a default `build: v<version> · <stamp>` stamp.

The hook never fails the build — if there's nothing to commit or no remote, it just prints a note.

## Architecture

```
src/
├── main/                    # Electron main process (Node)
│   ├── index.js             # app lifecycle, BrowserWindow, Crostini GPU flags, bridge + hotkey boot
│   ├── ozone.js             # Linux: X11 or Wayland (GHOST_OZONE)
│   ├── ipc.js               # chat:* / db:* / voice:* handlers (+ streaming events)
│   ├── agent/provider.js    # per-turn brain router: gemini (tools/index.js) | claude (Agent SDK) | azure
│   │                        #   + in-process MCP servers (shell, browser, memory, files, reminders…)
│   │                        #   azure.js (sends to Azure; copy of ../shared), azure-settings.js (address, keys)
│   ├── tools/               # index.js (Gemini tool specs), browser.js + browser-bridge.js (Playwright /
│   │                        #   extension / phone), shell-sessions.js + terminal.js, files.js + file-undo.js,
│   │                        #   web.js, reminders.js, screen.js (experimental), site-policy.js
│   │                        #   windows.js + find-files.js: what Linux has programs for (ps, xdg-open, find, grep)
│   ├── discord/index.js     # Discord bot: DM / channel → agent, live-edited replies, !commands
│   ├── proactive.js         # morning briefing + idle check-ins
│   ├── hotkey.js            # global wake-up shortcut (recordable in Settings)
│   ├── voice/index.js       # Azure or Gemini STT/TTS, or arecord -> Whisper and Piper/espeak-ng -> aplay
│   └── memory/              # db.js (better-sqlite3: sessions, messages, memories), auto-summary.js
├── preload/index.js         # contextBridge -> window.ghost (typed IPC only)
└── renderer/                # React UI
    ├── screens/             # Intro.jsx (video), Main.jsx (3-column Mission Control: sidebar · chat · activity)
    └── components/          # chat/ (ChatInput, MessageList, Message, Markdown), tools/, GhostCore (three.js gem),
                             #   SessionSidebar, ActivityPanel, SettingsPanel, TerminalPanel (xterm dock)
extension/                   # Chrome extension backend for the browser tools (talks to the local bridge)
scripts/voice-transcribe.mjs # Whisper STT (Transformers.js), spawned per utterance
migrations/                  # 001_init.sql (sessions/memories/preferences), 002_messages.sql, 003_reminders_and_attachments.sql
```

The agent loop runs in **main**; the renderer is pure UI. Streamed tokens and tool events flow
main → renderer over IPC (`chat:delta` / `chat:tool` / `chat:done` / `chat:error`).

## Crostini notes & gotchas

(Windows: see `../docs/history/pc-app-handoff-windows-2026-10-12.md` §5 for setup and the Linux-only code still to port.
Searching in files, the list of running programs, closing one, the network and opening apps, files and links have
their own way there since then, tested with stand-ins for Windows' programs and not yet on a real Windows.)

- **GPU:** hardware acceleration is **on by default** (`GHOST_GPU=1`, needed for the three.js
  core). If the window black-screens or the GPU process crash-loops on launch (`exit_code=8704` —
  Wayland's GBM stack can't allocate scanout buffers), set `GHOST_GPU=0` in `.env` to fall back to
  software rendering. Rebuild (`npx electron-vite build`) after main-process changes.
- **Native modules:** `better-sqlite3` and `node-pty` use Node-API, so the same file works in Node and in
  every Electron. The first comes ready for every platform (see "Installing" for older Linux); the second is
  compiled on Linux at install (`npm run rebuild` does it again by hand). The Whisper transcriber runs as a
  separate Node process (`ELECTRON_RUN_AS_NODE=1`) so its `onnxruntime-node` stays out of Electron.
- **Voice provider:** `GHOST_VOICE_PROVIDER=local|gemini` — defaults to `gemini` when a
  `GEMINI_API_KEY` is set (free-tier STT/TTS), otherwise `local` (Whisper + espeak-ng/Piper).
- **OS-level screen/desktop control is not viable here** — ChromeOS's compositor lacks
  `wlr-screencopy`, and `/dev/uinput` is root-only. The agent's "hands" are the Playwright browser
  and the terminal, not global mouse/keyboard. (So, no, it can't play an FPS.)
- **Voice works** — the Crostini VirtIO sound card exposes both capture and playback.
- **Mic/voice** capture needs Chrome OS's "Allow Linux to access your microphone" setting on.

## Roadmap (post-completion ideas)

- Semantic memory (local embeddings) instead of keyword recall.
- A memories viewer/editor panel.
- `.deb` packaging via electron-builder for true distribution.
- Tighten CSP for packaged builds.
