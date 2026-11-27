// Builds every Ghost-Prime PC app icon from the same red ghost the Ghost-Prime Browser uses: the
// .gp-appicon recipe in the shared kit (src/renderer/styles/kit/ghost-prime.css), rendered by headless
// Playwright so each size is drawn sharp instead of scaled down from one picture.
//
//   node scripts/make-icons.mjs
//
// Writes assets/icons/ghost-prime-<size>.png (the ghost on its tile), ghost-prime.ico (Windows) and
// android/ic_launcher_foreground-<dpi>.png (the ghost alone inside the adaptive-icon safe zone), then
// copies assets/icon-256.png (window icon) and the phone app's mipmap-*/ic_launcher_foreground.png.
// Needs Pillow for the .ico (python3 -c "import PIL").
import { chromium } from 'playwright'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const OUT = join(ROOT, 'assets', 'icons')
const css = pathToFileURL(join(ROOT, 'src', 'renderer', 'styles', 'kit', 'ghost-prime.css')).href
const SIZES = [16, 32, 48, 64, 128, 256, 512, 1024]
// Adaptive-icon foreground layers are 108dp; the ghost stays inside the middle 66dp so no mask cuts it.
const ANDROID = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 }

// The mark is the browser's own (browser/scripts/render-icon.js), so both apps show the same ghost.
const mark = `<svg class="gp-mark hot" viewBox="0 0 32 32" style="width:100%;height:100%">
  <defs><linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop class="s1" offset="0"/><stop class="s2" offset=".38"/><stop class="s3" offset=".78"/><stop class="s4" offset="1"/></linearGradient></defs>
  <path d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z" fill="url(#b)"/>
  <path class="gp-mark-spec" d="M9.2 9.6C10.5 6.7 13 5 16 5"/>
  <path class="gp-mark-eyes" style="animation:none" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"/>
</svg>`
const page = (size, body) => `<!doctype html><link rel="stylesheet" href="${css}">
<style>html,body{margin:0;background:transparent} .gp{background:transparent}</style>
<div class="gp" style="width:${size}px;height:${size}px;display:grid;place-items:center">${body}</div>`
const tile = (s) => page(s, `<div class="gp-appicon" style="--s:${s}px">${mark}</div>`)
const bare = (s) => page(s, `<div style="width:${Math.round(s * 0.5)}px;height:${Math.round(s * 0.5)}px">${mark}</div>`)

mkdirSync(join(OUT, 'android'), { recursive: true })
const tmp = join(tmpdir(), `gp-pc-icon-${process.pid}.html`)
const browser = await chromium.launch()
async function shot (html, size, file) {
  // Loaded from a file: an about:blank page may not pull in the file:// stylesheet.
  writeFileSync(tmp, html)
  const p = await browser.newPage({ viewport: { width: size, height: size } })
  await p.goto(pathToFileURL(tmp).href, { waitUntil: 'load' })
  await p.screenshot({ path: file, omitBackground: true })
  await p.close()
}
try {
  for (const s of SIZES) await shot(tile(s), s, join(OUT, `ghost-prime-${s}.png`))
  for (const [dpi, s] of Object.entries(ANDROID)) await shot(bare(s), s, join(OUT, 'android', `ic_launcher_foreground-${dpi}.png`))
} finally {
  await browser.close()
  rmSync(tmp, { force: true })
}

execFileSync('python3', ['-c', `from PIL import Image
Image.open(${JSON.stringify(join(OUT, 'ghost-prime-256.png'))}).save(${JSON.stringify(join(OUT, 'ghost-prime.ico'))}, sizes=[(16,16),(32,32),(48,48),(64,64),(128,128),(256,256)])`])

copyFileSync(join(OUT, 'ghost-prime-256.png'), join(ROOT, 'assets', 'icon-256.png'))
const res = join(ROOT, '..', 'phone-app', 'app', 'src', 'main', 'res')
for (const dpi of Object.keys(ANDROID)) {
  copyFileSync(join(OUT, 'android', `ic_launcher_foreground-${dpi}.png`), join(res, `mipmap-${dpi}`, 'ic_launcher_foreground.png'))
}
console.log('wrote assets/icons (tiles, .ico, android layers), assets/icon-256.png, phone-app mipmap-*/ic_launcher_foreground.png')
