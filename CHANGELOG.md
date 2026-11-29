# Changelog

User-visible changes across the four apps, newest first. Add a line when you change behaviour.

## Unreleased
- Fixed (browser): **the tab lock held the agent's own clicks** (they arrive as the same events as yours), so with it on the agent couldn't click. Its page actions are now let through while they run (`src/agent-input.js`); `e2e:tab-lock` checks an agent click too.
- browser: **reliable uploads.** `upload_file` catches the file input itself (Electron's native dialog never fired the "filechooser" event, so menu-item uploads like Google Docs' always timed out) and retries up to 3 times; new **`drop_file`** drops files onto a page as if dragged in, no picker. Test: `e2e:upload`.
- browser: **chats remember their page.** Chat history shows the last page each chat's agent was on; chats whose page is open in a tab are listed first with **Continue in this tab**. Test: `e2e:chat-pages`.
- browser: **tab lock**, on by default. While Ghost-Prime works in a tab, your clicks and keys there are held (scrolling still works), so it never carries on typing where you clicked. Take over unlocks it; Settings → AI & agent turns it off. Test: `e2e:tab-lock`.
- browser: **message queue.** While Ghost-Prime is working, type and press Enter to queue the next message; queued messages show as chips above the box and are sent one by one as each run ends. Stop holds the queue until you click one. Test: `e2e:queue`.
- pc-app: **per-task time and step cap.** Every task stops after 15 minutes (`GHOST_RUN_MAX_MINUTES`, or `/cap <minutes> | off | default` in the chat, saved) and Claude after 60 steps (`GHOST_RUN_MAX_TURNS`), with a plain "hit its cap, say continue" message instead of using up the allowance. 0 turns a cap off. Test: `smoke-run-cap`.
- pc-app: **failed replies get "Explain what happened" and "Try again"** buttons on the latest one: Explain asks the agent to say in plain words what went wrong without retrying; Try again resends the question.
- pc-app: **new logo: the red ghost**, the same as the Ghost-Prime Browser, for the window, launcher, Windows `.ico` and the phone app's launcher icon. `scripts/make-icons.mjs` (Node + Playwright, draws every size from the shared kit) replaces the gem script `make-icons.py`.
- pc-app: on Linux, `ghost-prime` on the PATH and a Ghost-Prime entry in the app list (set up locally, not part of the repo).
- Repo: **hackathon cut** of the showcase video (`showcase/video/`, `capture-hack.mjs` + `scenes-hack.js`, `npm run render -- --comp hack`): 65 s on real websites (Wikipedia, GitHub, Hacker News), the agent typing, clicking and reading on them, and two hand-written Show me visuals (a 3D black hole, photosynthesis) drawn by Ghost Render.
- Repo: **showcase video kit** (`showcase/video/`). `npm run capture` drives the real browser offline (vertical tabs, made-up sites over HTTPS, a scripted stand-in for the AI) and saves layered shots; `npm run render` draws a 75 s motion-graphics video from them (aurora backgrounds in each theme, camera moves, frosted captions, an original generated soundtrack) and encodes it with Electron's own WebCodecs to `out/ghost-prime-showcase.mp4`. No ffmpeg or downloads. See its README for what's real and what's scripted.
- browser: **profile pictures.** `ghost://profiles` → **Upload picture** (or click the avatar) turns a PNG, JPG or WebP into a 128 px round picture, shown on the profile chip, the profiles page and the profile menus instead of the coloured letter. **Remove picture** brings the letter back. Every change to the profile list now reads it from disk first, so one profile window doesn't overwrite another's change. Test: `e2e:profiles`.
- browser: **Graphite is a real black-and-white theme.** Its stops are pure greys (a silver glow over black on Night, graphite shading over white on Day), and any gradient with grey glows now gives a black-and-white accent instead of keeping crimson: white buttons with black labels on Night, black ones with white labels on Day, a silver or black ghost, and neutral icons, in the window, the new tab, `ghost://` pages, overlays and the ghost buddy. Day shadows and borders that had the default red tint built in now take the gradient's own shade. Settings → Accent colour has **From browser colours**.
- browser: **the Ghost backdrop follows Browser colours.** It paints your Night gradient behind websites (Graphite, any preset or your own) and repaints open tabs when you change it; the default stays today's red→black exactly.
- Fixed (browser): the new tab dropped a custom gradient's accent when its data arrived, since it got only a hex and rebuilt the colours from that.
- browser: **31 features and 3 settings removed** (about 29,000 lines), with their pages, settings rows, palette and menu entries, agent tools, tests and docs:
  - AI and agent: Local AI and the Ollama provider (with private mode and "local model for small features"), companions and companion ghosts, agent duels, negotiations, run timelines (Rewind), the shadow agent, triggers, habit autopilot, Ghost Mode, the digital twin.
  - Study and everyday: Together (journal, streaks, the ghost's mood and personality), the daily check-in, the concept map, the memory palace, Explain it back (the exam simulator stays), the process journal, notes and highlights, the ghost wardrobe.
  - Browsing: the ad blocker, reader mode and page translation, the marketplace, the tab archive and "Clean up my tabs", tidy tab names, link routing, descriptive download names, Studio (the CLI's `ghost open`/`layout`/`studio` now need the standalone Ghost Studio).
  - Messages and phone: Discord/Gmail/Instagram messages in the island, Drop, Rooms.
  - Settings that are now fixed: Reduce motion follows the system setting, the sidebar starts closed, and dictated prompts wait for Enter.
  - Old data files stay on disk, and stale settings keys are ignored. A saved Ollama provider falls back to the Claude login. npm packages removed: `@ghostery/adblocker-electron`, `monaco-editor`, `@xterm/xterm`, `@xterm/addon-fit`.
- browser: **no limit on sidebar chats running side by side** (it was three). `GP_TAB_RUNS` still sets one; background tasks keep their limit of three.
- browser: `npm install` works on Linux (`browser/.npmrc` skips onnxruntime-node's CUDA download, which 404s), and `npm run build` fetches Electron's binary itself.
- browser: **Claude can control the browser over MCP.** New setting "Let Claude control this browser" (off by default) starts a local MCP server (`127.0.0.1:8765`, token, Host/Origin checks) offering 17 web tools: tabs, navigate, snapshot, screenshot, get_text, click, type and the rest, with the agent's per-site permissions and approval cards. Palette commands copy the Claude Code command or the Claude Desktop config; `browser/mcp/ghost-browser-mcp.mjs` is the stdio bridge for Desktop; `.mcp.json` registers it for Claude Code in this repo. Tests: `test:mcp-server`, `test:mcp-proxy`, `e2e:mcp`.
- browser: **the soap-bubble UI is gone; the browser uses frosted glass only.** Removed the soap-bubble engine, the "Glass style" setting, the "Soap bubble" site boost (saved ones are dropped) and the `e2e:bubble` test. Fixes the agent sidebar dropping down: after Enter, or after picking a chat from history, the bubble canvas lost its absolute positioning, became a 838 px flex child, pushed the header down and squeezed the chat log to 32 px.
- Fixed (both apps): a closed stdout/stderr (app started from a terminal or launcher that went away) crashed the main process with "write EPIPE" ("JavaScript error occurred in the main process"). `epipe-guard.js` now ignores EPIPE, and only EPIPE, on both streams. Tests added in both apps.
- Refactor, no behaviour change: `pc-app/src/main/agent/provider.js` (2,300 lines) is now 1,300, with each Claude tool server in `agent/mcp/` and the Stop/confirm wrapper in `agent/claude-guard.js`.
- Refactor, no behaviour change: `browser/electron/main.js` (3,200 lines) is now about 1,600, with the shared state in `state.js` (`S.tabs` etc.) and ten feature files beside it (menus, agent-run, appearance, island, omnibox, page-actions, tasks-flow, vault-flow, permissions-flow, app-link).
- Tooling: `scripts/find-undefined.mjs` and `scripts/check-imports.mjs` catch a missing name or export after moving code between files.
- pc-app: the bridge token is now a private random one created on first run (saved in `<appData>/Ghost-Prime Link/bridge-token`, mode 0600) unless `GHOST_BRIDGE_TOKEN` is set in `.env`. Installs that set it are unchanged; a default install needs the extension reloaded and the phone re-paired once.
- Removed the ignored local `pc-app/jarvis/` folder (compiled caches and an old config).
- pc-app: **Dry run.** In PLAN mode, once the agent has answered with its plan, a "Run it" bar appears above the composer. One click switches to AUTO and carries the plan out; "Not now" keeps it a plan.
- pc-app: the bridge has a `/health` route and `npm run health` (at the repo root) prints devices, last poll, queued commands and warnings.
- pc-app: removed the Jarvis one-shot tools (volume, brightness, power, telemetry, weather, YouTube), the OpenRouter provider (a leftover `GHOST_PROVIDER=openrouter` now means Gemini), the `daemon/` wake-word piece, and presenter mode with the offline replay and `bin/ghost-showcase`.
- browser: the new-tab clock now has two styles, Minimal and Analog (Bold, Words and Flip were removed; a saved choice of those falls back to Minimal).
- Repo: root `package.json` with `npm run check`, `test:pc`, `test:browser`, `health`, `sync:shared`; every design board is now in `shared/design/` and checked for drift; `docs/ROADMAP.md`.
- Fixed: `pc-app` looked for `pc-app/extension` after the monorepo move (extension live-reload, deploy script, one test).
- Repo: root README, ARCHITECTURE and CLAUDE docs; shared design kit and model list with a drift check; CI.
- Build: the auto-commit/push `postbuild` hooks in `pc-app` and `browser` are now opt-in (`GP_AUTOPUSH=1`).
- Removed the unused showcase kit (`pc-app/showcase`) and six unused Android drawables.

## 2026-11-02
- extension: type at the per-site speed the PC app sends.
- phone-app: assistant no longer breaks on screenshots, Stop or empty replies.
- pc-app: providers fall back and recover, Gemini voices play on Windows, typing speed per site.
- browser: one-click connectors, userscripts, Ghost Render upgrades, typing speed.
- browser: soap-bubble glass, "Soap bubble" site boost, new-tab redesign.
