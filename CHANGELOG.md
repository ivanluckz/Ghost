# Changelog

User-visible changes across the four apps, newest first. Add a line when you change behaviour.

## Unreleased
- browser: **Claude Fable 5.2** (`claude-fable-5-2`) is in the model list as the most capable model; Fable 5.1 moves to "older". Opus 5.5 stays the default. Added to `shared/models.json`.
- browser: **removed features.** Risky, they acted for you without your Ask rules: the digital twin (auto-replies in your style), Ghost Mode (replies while you're away) and the Negotiator. Rarely used or duplicated: video wallpapers, the memory palace (the concept map stays), agent duels, island lyrics, Habit autopilot, the chat beside the ghost (a click on the ghost now opens the sidebar; push-to-talk goes to the sidebar), shared rooms, and the game sidekick with its clips (gaming mode stays). Their pages, palette commands, settings and tests are gone; saved data files are left alone and simply unused, and a saved video wallpaper falls back to the default.
- browser: **Alt+S opens Show me's question box to type in**, instead of holding to talk. The box's mic button still listens; Settings → AI & agent → "Alt+S opens" brings back hold-to-talk.
- browser: **each background task has a small chat** in the Tasks drawer. It shows what the task said and did (steps folded into one line), its questions and approval requests in context, and your replies, and it opens by itself when the task needs you. The box answers a question, declines a step with "do this instead", sends a note the agent reads at its next step, or asks a follow-up in the same conversation and tab once the task is done. Answers are saved as dots. Tests: `test:jobs-chat`, `e2e:job-chat`.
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
