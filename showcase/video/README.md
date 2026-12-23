# Ghost-Prime Browser showcase videos

Two cuts, made the same way: **the showcase** (`capture.mjs` → `scenes-v3.js`, 75 s, made-up sites, the whole browser) and **the hackathon cut** (`capture-hack.mjs` → `scenes-hack.js`, 65 s, real websites, just the main features: the agent using the web and Show me). The engine (`compose.js`, `music.js`, `encode.js`, `render.cjs`) is shared.

```
node capture-hack.mjs                 # real sites → shots-hack/ (sections: hero wiki gh ps parallel)
npm run render -- --comp hack         # → out/ghost-prime-hack.mp4
```

## The hackathon cut

- **Real websites**, loaded over the internet: Wikipedia (Special:Search, the Black hole and Photosynthesis articles, James Webb), GitHub (the 3D topic, mrdoob/three.js) and Hacker News.
- **The agent's moves are real.** It takes a snapshot of the real page and picks the element refs from it like a model would: it types "Black hole" into Wikipedia's search box, presses its Search button, clicks the result, reads the article; on GitHub it clicks the three.js link it finds. Its words are scripted (the stand-in AI), and so are the two Show me answers.
- **Show me's visuals are hand-written GRS** (`showme-scenes.mjs`), drawn by the browser's own Ghost Render engine: a 3D black hole with its accretion disk, the star's life as a flowing diagram, the escape-speed curve (v = c·√(r_s/r)), a highlight on the real Wikipedia text; a balanced photosynthesis equation, the light reactions and Calvin cycle, a 3D glucose molecule and chlorophyll absorption curves.
- The Show me card is frosted glass in the app; its view can't be screenshotted with what's behind it, so the compositor blurs and darkens the page under it the same way.
- If someone asks: a recorded walkthrough of the real app on real websites, with a scripted AI. Show the real thing live.

## The showcase (v3)

A 75-second, 1920×1080 motion-graphics video of the browser with vertical tabs, made entirely on this
Chromebook with free tools: the browser's own Electron captures it, draws it and encodes it. No screen
recorder, no ffmpeg, no stock music.

```
npm install          # once: Mediabunny (writes the MP4)
npm run capture      # the real app → shots/   (a few minutes; four app sessions)
npm run render       # shots/ → out/ghost-prime-showcase.mp4 (H.264 High + Opus, 30 fps)
npm run render -- --stills 7.5,24   # single frames to check → out/still-*.png
npm run render -- --seconds 12      # a quick preview → out/preview.mp4
```

## How it's made, read first

- **capture.mjs** runs the real browser from `browser/` (this working tree): offline, a throwaway
  profile each session, vertical tabs on, the sidebar open. Each "shot" is saved as layers (the window,
  the active page, an overlay such as the command palette) because those are separate views in the app.
  Sessions: the default red theme, Ocean, Violet dusk and Graphite (the same five tabs in each, so the
  theme change lines up).
- **The websites are made up** (`fixtures.mjs`: Voltora, LeafNotes, WeekPlan, Orbit News, TuneWave,
  TripMap, ReefSearch). They're served over HTTPS on 127.0.0.1 with a throwaway certificate, and the
  capture copy of the browser is told to send those names there (`--host-resolver-rules`) and to accept
  that certificate. No real site or brand appears.
- **The AI's words are scripted.** A small OpenAI-compatible server stands in for the model, set up as
  the browser's "custom" provider, exactly as the e2e tests do. Everything around it is real: the
  browser opening the page, reading it, scrolling, the step cards, the approval card, the parallel runs
  in two tabs, the tab rings. If someone asks whether it's live: it's a recorded walkthrough of the real
  app with a scripted AI; show the real thing on the device.
- **compose.js** draws the whole video on one canvas as a function of time (the aurora background in each
  scene's theme colours, the app window floating with a camera that glides and zooms, glowing highlights,
  kinetic captions on a frosted card, cross-fades). Fonts are the browser's own (Geist, Geist Mono,
  Bodoni Moda from `browser/ui/fonts`).
- **music.js** writes the soundtrack with Web Audio: an original ambient piece (pads on Am–F–C–G, a sub
  bass, a soft kick and hats, a whoosh into each scene, generated reverb). Nothing downloaded.
- **encode.js / render.cjs** step through every frame in a hidden Electron window and encode with
  Chromium's WebCodecs (H.264 High in software, Opus audio) into an MP4 (`mediabunny`), so it's smooth
  however slow the machine is. Opus in MP4 plays in browsers, VLC and most players; QuickTime doesn't.

## What's in it

| # | Scene | Says |
|---|---|---|
| 1 | Intro | The ghost mark, *Ghost-Prime*, "The browser that does it for you." |
| 2 | Vertical tabs | Five tabs in the column, the sidebar beside them |
| 3 | The agent | "Find a USB-C hub under $30": it opens the shop, reads it, scrolls, answers with a pick |
| 4 | Approval | "Add it to my cart" waits for Approve / Deny |
| 5 | Parallel chats | Two more tabs, each with its own agent running (no limit) |
| 6 | Themes | Ghost red → Ocean → Violet dusk → Graphite; everything follows |
| 7 | Backdrop | Graphite painted behind a website |
| 8 | Profiles | ghost://profiles with an uploaded picture, then the chip |
| 9 | Command palette | Ctrl+K over the window |
| 10 | New tab | The Graphite new tab |
| 11 | Exam simulator | ghost://exam |
| 12 | Permissions | ghost://permissions |
| 13 | Outro | *Ghost-Prime Browser*, "Ask. Watch it work. Stay in control." |

Every claim in the captions is something the browser does today (see `browser/README.md`). The exam
simulator's feedback is described as practice feedback, never a grade.

`shots/` and `out/` are generated and ignored by git.
