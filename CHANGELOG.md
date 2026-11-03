# Changelog

User-visible changes across the four apps, newest first. Add a line when you change behaviour.

## Unreleased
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
