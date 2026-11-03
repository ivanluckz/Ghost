> **Archived session notes** (soap-bubble glass and new-tab work, 2 Nov 2026).

# Hand-off: soap-bubble glass + new-tab redesign (browser/)

**From:** the Claude session that built Ghost-Prime in the old `Ghost-Prime-browser` repo (that GitHub repo is gone; this monorepo is home now).
**Date:** 2026-11-02.
**State:** committed and pushed to `ivanluckz/Ghost` `main`.

## What landed in this commit

The work only touches files under `browser/`.

1. **New-tab redesign.** This was commit 7e99a50 in the old repo; it was never in Ghost until now.
   - It adds:
     - a calm hero with 5 clock styles (`ui/newtab-clock.js`)
     - a Customize sheet
     - "At a glance" cards
     - your own shortcuts
     - a wallpaper-aware readability scrim
   - The page's look settings live in `newtab.json` "prefs" (`electron/newtab-data.js` `cleanPrefs`).
   - Merged with Ghost's **Ghost companion** widget, which is kept: `ghost` stays in `WIDGETS`, defaults to on, and `applyWidgets` still calls `gpCompanion.setVisible`.
   - Test: `npm run e2e:newtab-design`.
2. **Soap-bubble glass everywhere.** Setting: Settings → Appearance → **Glass style**, `settings.glass`: `"bubble"` (default) or `"liquid"`.
   - **Engine:** `ui/vendor/soap-bubble/*`. It's a port of ReactDrops' "Bubble UI" (shadcn registry `soap-bubble`) with React removed and the TypeScript types stripped. Each file keeps its license header.
     - The license allows it **inside an end product** like this browser.
     - It must **not** be redistributed as a reusable kit, so keep it out of the marketplace (`market/`).
     - `ui/vendor/html-to-image` is MIT; it's only used for backdrop capture.
   - **`ui/gp-bubble.js`** (classic script) attaches a film canvas to every element matching the page's targets while `.glass-bubble` is on `<body>` or `<html>`.
     - Targets come from `data-bubble-targets` on `<body>` or `<html>`, or the default list in the file.
     - `[data-bubble]` opts an element in; `[data-no-bubble]` opts it out.
     - At most 24 films per page.
   - **Where the class gets set:**

     | Surface | How |
     |---|---|
     | Main window | `fx:settings` → `glass` |
     | New tab | URL hash `.lq` = liquid |
     | ghost:// pages | `store.glass` → `<body class="glass-bubble">` (`electron/internal.js`) |
     | Overlay views (palette, preview, island panel, peek, mini, lock, ghost chat, sidekick, voice…) | `overlayLook().glass` → `ui/overlay-look.js` loads gp-bubble.js |
     | Suggestions | `suggest.show({ glass })` |

   - `ghost://assets/` now also serves `gp-bubble.js` and the two vendor folders, as JS.
   - CSS: `ui/ghost-prime.css`, at the bottom, under "Soap-bubble glass".
   - `setGlass` is in `electron/main.js`; the hub control is in `electron/settings-hub.js`.
3. **"Soap bubble" boost for websites.** This is a built-in boost kind in `electron/boosts.js` (`kind: "bubble"`).
   - Host `"*"` means all sites.
   - It runs `electron/bubble-bundle.js`: the engine joined into one classic script, plus `ui/gp-bubble-site.js`.
   - It runs in **isolated world 1078**, so the site's CSP and scripts can't touch it.
   - Films live in a fixed, closed-shadow `<gp-bubble-layer>` over the page with `pointer-events: none`. Clicks pass through, and the site's DOM and layout stay untouched.
   - It covers on-screen inputs, search boxes, buttons, menus and dialogs, at most 20 at once, and follows scrolling.
   - **Turn it on:** ghost://boosts → **Turn on everywhere**, or Ctrl+K → "Soap bubble on this site" or "Soap bubble on every site".
   - Test: `npm run e2e:bubble`, which covers the new tab, main window, palette, settings, the switch to liquid and a local website.

## Tests run (on a clone of this repo with the merge applied)

| Suite | Result |
|---|---|
| e2e:bubble | 14/14 pass |
| e2e:newtab-design | pass |
| e2e-boosts | 40/40 pass |
| e2e-settings | 34/34 pass |
| e2e-palette | 25/25 pass |
| e2e-profiles | 10/11 |

The e2e-profiles failure is `ps -eo args`, which is Linux-only and unrelated to this change.

## Your uncommitted work was left alone

When this landed there were uncommitted changes in:
- `browser/electron/main.js`
- `pc-app/CLAUDE.md`
- `pc-app/scripts/smoke-browser-link.mjs`
- `pc-app/src/main/tools/browser.js`

None of them were staged or committed. The bubble commit was applied to the index and the working tree separately, so your `main.js` edits are still unstaged on top of it. A copy of your `main.js` diff from before the merge was saved, just in case.

## Rules this project follows (from the user)

- **Never run `npm run build`** in `browser/`: its postbuild (`scripts/autocommit.js`) auto-commits and pushes. To build and install on this PC without pushing, use `node scripts/build.js`.
- Commit and push only when the user asks. Use git author `ivanluckz <ivan.kundwa@gmail.com>` and end commit messages with the Co-Authored-By line.
- **Don't stop electron or ghost-prime processes by name**; the user's real app may be running. Kill only PIDs you started.
- For e2e tests use a temporary `GP_USER_DATA` and set `GP_OFFLINE=1` and `GP_NO_INTRO=1`. On Windows set `GP_LOCK_HELLO=0`.
- Academic integrity: the study tools coach, they don't write graded work. Duey-style fake "typing" into Docs was declined.

## Ideas for next steps

1. **Bubble tuning UI.** Add sliders in Customize or Settings for iridescence, clear centre and wobble, and pass them through `LOOK` in gp-bubble.js and gp-bubble-site.js.
2. **Per-site bubble intensity.** Put a strength value on the boost record, and add "only search boxes" or "only buttons" modes.
3. **Backdrop refraction on the new tab.** The engine can refract a captured backdrop; `renderer.setBackdrop(el)` uses html-to-image. Feed it the wallpaper element, at a lower resolution, so the search bar bends the wallpaper like a real bubble.
4. **Pop animation.** On a click, play a quick "pop" by squashing and fading the film, using `renderer.press` plus an opacity tween, with a tiny sound from fx-sound.
5. **Battery saver.** Pause films (`paused: true` in the tuning) on battery power or when Gaming mode is on, and show a toggle in Resource limits.
6. **Accent-tinted film.** Map the accent colour into `soapPalette: "custom"` (soapPaletteRed and so on) so the films follow the crimson, violet or cyan accent, or the wallpaper colour.
7. **Ghost companion in a bubble.** Draw the new-tab companion inside a small floating soap bubble.
8. **Showcase video v3.** v2 is at `C:\Users\Ivan Lucky\Videos\Ghost-Prime-Showcase-v2.mp4`, 2:32, red-to-black motion graphics. It predates the bubble glass, so a short bubble-glass clip would be a good add.
9. **Move the user's old local-only commit.** The old repo's 7e99a50 is now merged here. The old folder `C:\Users\Ivan Lucky\Ghost-Prime-browser` still holds the uncommitted bubble work, identical to this commit, and can be archived.
