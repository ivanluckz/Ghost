# electron/: main-process modules

About 150 flat files. They are not moved into folders yet because `main.js`, the preload scripts
(`*-preload.cjs`), `ghost://assets/` serving and the tests all reference them by path. If you
regroup them, do it in one commit with the e2e suites green. Until then, this is the map.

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
