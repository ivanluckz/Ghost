# electron/: main-process modules

About 160 flat files. They are not moved into folders yet because the preload scripts
(`*-preload.cjs`), `ghost://assets/` serving and the tests reference them by path. If you
regroup them, do it in one commit with the e2e suites green. Until then, this is the map.

## How `main.js` is organised

`main.js` used to be one 3,200-line file. It is now about 1,600 lines of wiring (settings, the big
`createWindow()` that registers the IPC handlers, startup), and the rest lives beside it:

| File | What it holds |
|---|---|
| `state.js` | `S`, the shared mutable state. What used to be a module-level `let` in `main.js` (tabs, store, win, account...) is `S.tabs`, `S.store`, `S.win`... Assign as `S.tabs = new TabManager(...)`. |
| `menus.js` | the app, tab, group, extensions, profile, ad-block and page context menus |
| `agent-run.js` | tools for a task, one-off runs, jobs, background tasks, the LLM helpers, switching accounts |
| `appearance.js` | theme, accent, dark pages, wallpaper, effects, glass style |
| `island.js` | what the island shows and does, tidy tabs, gaming mode, messages |
| `omnibox.js` | address-bar suggestions |
| `page-actions.js` | navigate, bookmark, save, screenshot, reader, picture-in-picture, clear data |
| `tasks-flow.js` | the task list, taught skills, recordings, tab clean-up |
| `vault-flow.js`, `permissions-flow.js`, `app-link.js` | the password vault flow, site permission prompts, the link to the desktop app |

The split files import a few helpers back from `main.js` (it exports them). That is a circular import
on purpose and is safe because nothing runs at load time: modules only define functions, and `main.js`
calls them after startup. Do not add top-level code to these files that calls something from `main.js`.
`node ../scripts/find-undefined.mjs electron/*.js` and `node ../scripts/check-imports.mjs electron/*.js`
(run from `pc-app/`, which has the parser they need) catch a missing name or a missing export.

| Area | Files |
|---|---|
| Entry and core | `main.js`, `preload.cjs`, `store.js`, `tabs.js`, `internal.js` (ghost:// pages), `overlays.js`, `profiles.js`, `identity.js` |
| Agent and AI | `ai-providers.js`, `app-agent.js`, `local-ai.js`, `model-library.js`, `usage.js`, `jobs.js`, `plans.js`, `rewind.js`, `research.js`, `duels.js`, `negotiator*.js`, `showme*.js`, `tutor.js`, `knowledge.js` |
| Companions and ghost | `companions*.js`, `ghost-buddy*`, `ghost-chat*`, `ghost-crew*`, `ghost-pet.js`, `ghost-wardrobe.js`, `ghost-builds.js`, `ghost-render-ai.js`, `ghost-suggest.js`, `ghost-mode.js`, `ghost-events.js`, `shadow*`, `twin.js`, `together.js`, `tricks.js`, `habits.js`, `checkin.js` |
| Automation | `triggers*.js`, `schedules.js`, `watchers.js`, `recorder*`, `routing.js`, `ghost-link.js` and `link-page.js` (the PC-app bridge; `link-page.js` is generated) |
| Pages and tools | `boosts*`, `userscripts*`, `mini-apps*`, `market.js`, `library*.js`, `connectors*.js`, `mcp-*.js`, `page-tools*`, `reader.js`, `highlights.js`, `settings-hub.js` |
| Browsing | `downloads.js`, `download-names.js`, `adblock.js`, `darkmode.js`, `permissions.js`, `vault*`, `extensions*.js`, `favicons.js`, `history-index.js`, `tab-*.js`, `spaces.js`, `suggest.js`, `peek*`, `palette.js` |
| Look | `accent-from-wallpaper.js`, `bubble-bundle.js`, `fx-minimap.js`, `island-*.js`, `overlay-preload.cjs` |
| Voice, media, comms | `tts*`, `stt*`, `vad.js`, `ptt*`, `media*`, `lyrics.js`, `meetings*`, `messages*`, `drop*`, `ghost-drop*`, `rooms*` |
| Safety | `lock*`, `permissions.js`, `vault*`, `resource-limits.js` |
| Games and extras | `gaming.js`, `sidekick*`, `everyday.js`, `tutor.js` |

Shared agent code (runners, providers, tools, memory) is in `../src/`; page UI in `../ui/`.
