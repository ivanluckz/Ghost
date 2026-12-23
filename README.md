# Ghost

Ghost-Prime is an AI agent that does tasks for you: it clicks, types, reads pages, runs commands and
taps your phone. It asks before anything risky (buying, sending, deleting), unless you put the PC app or the
browser into FULL mode; the PC app starts in it. This repo holds the four apps that make it up. See
[ARCHITECTURE.md](ARCHITECTURE.md) for how they fit together, and its last chapter for how it stays safe.

| Folder | What it is | Start here |
|---|---|---|
| [`pc-app/`](pc-app) | The desktop assistant and "brain": chat, terminals, files with undo, memory, voice, Discord. Runs the local bridge the others connect to. | `pc-app/README.md` |
| [`browser/`](browser) | Ghost-Prime Browser: a full Electron browser with the agent built in. | `browser/README.md`, `browser/SUMMARY.md` |
| [`extension/`](extension) | Chrome side-panel agent. Works alone with your own API key, or as the PC app's hands in your real Chrome. | `extension/README.md` |
| [`phone-app/`](phone-app) | Android connector and assistant (Accessibility service). Never run on a real phone yet. | `phone-app/README.md` |
| [`shared/`](shared) | What the apps copy: the design kit, the Liquid Glass look, the Azure client and the model list. Edit here, then `node scripts/check-shared.mjs --sync`. | [ARCHITECTURE.md](ARCHITECTURE.md) |
| [`docs/`](docs) | `ROADMAP.md` (ideas, open work) and archived session notes in `history/`. | |

## Quick start

```bash
# Desktop assistant (Node 22.12 or newer; 24 is best, see "Installing" in pc-app/README.md)
cd pc-app && npm install && npm run dev
# Browser
cd browser && npm install && npm run app
# Chrome extension: chrome://extensions -> Developer mode -> Load unpacked -> extension/
# Phone app: open phone-app/ in Android Studio, or `cd phone-app && ./gradlew assembleDebug`
```

## Checks

```bash
npm run check            # from the repo root: shared files, browser unit tests, pc-app offline suites
npm run check:shared     # only the shared files: design kit, Liquid Glass, Azure, boards and model ids
npm run sync:shared      # copy shared/ over the app copies, regenerate browser/electron/link-page.js
npm run health           # ask the running desktop app what its bridge is doing
```

`pc-app` also has `npm run test:offline` and `browser` has `npm run e2e:*` (they launch the real app).
CI (`.github/workflows/ci.yml`) runs the shared check, the link-page check, the offline and database suites
and the browser unit tests on every push and pull request. Ideas and open work are in [docs/ROADMAP.md](docs/ROADMAP.md).

## Ground rules

- `npm run build` in `pc-app/` and `browser/` does **not** commit or push unless `GP_AUTOPUSH=1`.
- Never commit `.env` or `extension/bridge-config.json` (both are gitignored).
- Commit and push only when asked. Use `CHANGELOG.md` for user-visible changes.
- More in [CLAUDE.md](CLAUDE.md).
