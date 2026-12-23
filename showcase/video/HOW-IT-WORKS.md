# How the showcase video kit works (for another agent)

This folder makes MP4 trailers with **no ffmpeg, no screen recorder and no downloads**: Electron (the
copy in `../../browser/node_modules/electron`) draws every frame on a canvas and encodes it with
Chromium's own WebCodecs. Two videos were made with it: `scenes-v3.js` (75 s) and `scenes-hack.js`
(65 s). Read this, then read `compose.js` (the engine, ~350 lines) before writing a new scenes file.

## The pieces

| File | What it does |
|---|---|
| `compose.js` | **The engine.** Draws the video at time `T` (seconds) as a pure function: `frame(g, T)`. Holds the helpers every scene uses (below), the scene list, cross-fades, background, grain, vignette. |
| `scenes-*.js` | **One file per video.** Adds scenes with `scene(duration, { id, theme, shots, draw(g, t, d) })`, then calls `publish()`. |
| `compose-*.html` | Loads, in this order: `music.js`, `compose.js`, a `scenes-*.js`, `encode.js`. (`compose.html` → v3, `compose-hack.html` → hackathon.) |
| `music.js` | The soundtrack, generated with Web Audio (`OfflineAudioContext`): pads on Am–F–C–G, sub bass, soft kick and hats, a whoosh into every scene start (`CUES`), generated reverb. A scenes file can set `window.musicOptions = { bpm }`. Original, nothing downloaded. |
| `encode.js` | `run(opts)`: loads fonts and pictures, renders the music, then every frame → `VideoFrame(canvas)` → `VideoEncoder` (H.264 High `avc1.640028`, 10 Mbps, 30 fps) + `AudioEncoder` (Opus 192 kbps) → `mediabunny` → `out/<name>.mp4`. `opts.stills = [t…]` writes PNGs instead (to check frames). Errors come back as text starting `ERROR`. |
| `render.cjs` | Opens the page in a hidden Electron window (Node enabled, it's a local tool page) and calls `run()`. |
| `capture.mjs`, `capture-hack.mjs` | Only for the browser videos: drive the real Ghost-Prime browser and save screenshots as layers (`<name>.ui.png`, `.page.png`, `.overlay.png`, `.json`). **A yearbook trailer doesn't need these.** |

```
cd showcase/video
npm install                                                   # once: mediabunny
../../browser/node_modules/electron/dist/electron render.cjs --comp hack --stills 3,12.5   # check frames → out/still-*.png
../../browser/node_modules/electron/dist/electron render.cjs --comp hack                   # the video → out/ghost-prime-hack.mp4
../../browser/node_modules/electron/dist/electron render.cjs --comp hack --seconds 10      # quick preview
```
`--comp NAME` loads `compose-NAME.html` and writes `out/ghost-prime-NAME.mp4`. Rendering runs at about
35 frames a second on this Chromebook (a 65 s video takes about 1–2 minutes).

## How a scene works

```js
scene(6.0, { id: "intro", theme: "ghost", shots: [], draw(g, t, d) {
  // g: a 1920×1080 2D canvas context (this scene's own layer), t: seconds into the scene, d: its duration.
  const k = ease.outExpo(prog(t, 0.2, 1.0));   // 0→1 between 0.2 s and 1.0 s
  g.globalAlpha = k; g.font = 'italic 500 120px "Bodoni Moda"'; g.fillStyle = "#fff";
  g.textAlign = "center"; g.fillText("Title", W / 2, H / 2);
  captions(g, [{ at: 0.4, title: "Big italic line.", sub: "A smaller line under it." }], t, d);
} });
```
- Scenes run back to back and **overlap by `X` = 0.8 s**: the outgoing one fades, blurs and drifts back,
  the incoming one settles in. You don't write transitions yourself.
- `theme` picks the background aurora's colours (`THEMES` in `compose.js`: `ghost` red, `ocean`, `violet`,
  `graphite`); add your own entry there, or pass a function `(t, d) => theme` to change it during a scene.
- `shots` lists capture names to preload (browser videos only; see *Pictures* below for plain images).

Helpers (globals from `compose.js`; classic scripts share top-level names):
- Timing: `prog(t, a, b)` (0–1), `clamp`, `lerp`, `ease.inOut/out/outExpo/outBack`.
- Colour: `rgba(colour, alpha)`, `mixHex(a, b, t)` (both take `#hex` or `rgb()`), `blendTheme`.
- `captions(g, [{ at, title, sub }, …], t, d)`: kinetic words on one frosted glass card that stays for
  the scene, swapping lines at each `at`.
- `windowShot(g, plate, cam, { alpha, glow })`: draws a picture as a floating rounded window with a
  shadow, framed by a camera `cam = { x, y, w, h }` (the region of the picture to fit). Animate the camera
  with `mixCam(a, b, ease.inOut(prog(t, …)))` for zooms and pans. Returns `{ ox, oy, z }`.
- `highlight(g, place, rect, t, colour)`: a glowing outline drawn on around a region.
- `ghostMark`, `wordmark`: the Ghost-Prime logo and name (yours will replace these).
- Fonts loaded: `Geist`, `Geist Mono`, `Bodoni Moda` (normal + italic), from `browser/ui/fonts`. To use
  another font, add it to the `FontFace` list in `load()` from a local file.

## Gotchas already hit (save yourself the time)

1. **Don't redeclare engine names** in a scenes file (`const FULL` broke a whole file once: the page then
   says `composer is not defined`). Check `compose.js` for a name before using it.
2. Bodoni Moda's hyphen and `+` are hairlines: "Ghost-Prime" read as "Ghost Prime". `wordmark()` draws
   the hyphen by hand.
3. Colours become `rgb(...)` strings once blended; the helpers parse both forms (a `#hex`-only helper threw
   mid-render once).
4. A blank caption card between two lines looks broken: `captions()` keeps one card per scene.
5. Cross-fades between two very different pictures look like a double exposure; the engine blurs them
   through it. Keep that.
6. Check stills **at the overlaps** (scene start ± 0.4 s) before a full render: that's where bugs hide.
7. Disk: about 3 GB free. `/tmp` is a RAM disk (tmpfs); don't put big files there.
8. Opus audio in MP4 plays in browsers, VLC, Android, Windows and YouTube; QuickTime/iPhone doesn't.
   (AAC isn't available in this Electron's encoder.)

## Pictures that aren't browser captures (what a yearbook needs)

`plate(name)` expects capture layers. For plain images, add a small loader to `compose.js`:

```js
const images = {};                       // name → ImageBitmap
async function image(file) { return (images[file] ??= await bitmap(path.join(SHOTS, file))); }
// in load(), after the fonts:
for (const f of new Set(SCENES.flatMap((s) => s.images ?? []))) await image(f);
```
then in a scene: `images: ["page-001.png", …]` and `g.drawImage(images["page-001.png"], x, y, w, h)`.
Set `SHOTS = path.join(HERE, "yearbook")` at the top of the scenes file (it's a `let`). `bitmap()` reads
PNG; for JPEG change its `type` to `"image/jpeg"` (or check the extension).

## A Netflix-style yearbook trailer: how I'd build it

New files: `scenes-yearbook.js`, `compose-yearbook.html` (copy `compose-hack.html`, swap the scenes file),
pictures in `yearbook/` (gitignored). Render with `--comp yearbook`.

Make it **Netflix-inspired, not Netflix**: the black stage, one red accent (`#E50914` works), rows of
poster tiles, "Top 10", "New episodes", a "Coming soon" card. But use your own title card (the yearbook's
name in a bold condensed font: Bebas Neue and Anton are free under the OFL; download the .ttf once into
the folder) and an original sting from `music.js` (a deep hit and a rising swell). Don't use Netflix's
logo, wordmark, "N" or its "ta-dum" sound: they're its trademarks.

Scene ideas that this engine does well:
- **Cold open:** black, a low hit, the title slams in, with a red glow and grain (see the `hook` and
  `title` scenes in `scenes-hack.js`).
- **The home row:** a row of portrait tiles (photos cropped to 2:3) sliding sideways (`lerp` the x by `t`),
  the camera pushing in, one tile growing into a "featured" hero with a title and a fake match bar
  ("98% Match · 2026 · Season 12").
- **Top 10:** huge outlined numbers (stroke text) beside tiles, sliding in one after another.
- **Episodes:** clubs, sports, trips as "Episode 1… 8" cards with a progress bar under each.
- **Ken Burns:** slow zoom and pan across full pages (`windowShot` with a moving `cam`, or a plain
  `drawImage` with a growing scale).
- **Outro:** "Coming soon" card, the yearbook's name, the release date.

Pacing: 60–90 s, scenes of 3–6 s, music around 100–120 bpm (`window.musicOptions = { bpm: 110 }`). Render
stills of every scene and look at them before the full render.

## Getting the yearbook's pages

It depends on what you have:
- **A PDF:** render each page to PNG in an Electron page with pdf.js (`npm install pdfjs-dist` in this
  folder; `getDocument`, then `page.render` into a canvas at about 2× scale, then `canvas.toBlob` → file),
  the same way `encode.js` writes stills.
- **An online flipbook or site:** the agent can drive it with Playwright, as `capture-hack.mjs` drives
  the browser (open the page, wait for it to load, screenshot, next page). Only do this where the user is
  allowed to save the pages (their own school's yearbook, with the yearbook team's OK), and don't get
  around paywalls or download blocks.
- **Single photos:** just put them in `yearbook/`.

The yearbook is full of other students' names and faces, so keep the files and the trailer within the
school (or the yearbook team's own channels), and don't commit them to git.
