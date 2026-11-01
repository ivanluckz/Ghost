// Renders the desktop app icon (build/icon.png, 512x512) from the design's
// .gp-appicon recipe in ui/ghost-prime.css.  Run: node scripts/render-icon.js
import { chromium } from "playwright";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const css = pathToFileURL(path.resolve("ui/ghost-prime.css")).href;
const html = `<!doctype html><link rel="stylesheet" href="${css}">
<style>html,body{margin:0;background:transparent} .gp{background:transparent}</style>
<div class="gp" style="width:512px;height:512px;display:grid;place-items:center">
  <div class="gp-appicon" style="--s:512px">
    <svg class="gp-mark hot" viewBox="0 0 32 32">
      <defs><linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop class="s1" offset="0"/><stop class="s2" offset=".38"/><stop class="s3" offset=".78"/><stop class="s4" offset="1"/></linearGradient></defs>
      <path d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z" fill="url(#b)"/>
      <path class="gp-mark-spec" d="M9.2 9.6C10.5 6.7 13 5 16 5"/>
      <path class="gp-mark-eyes" style="animation:none" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"/>
    </svg>
  </div>
</div>`;

// Loaded from a file: an about:blank page may not pull in the file:// stylesheet.
const tmp = path.join(os.tmpdir(), `gp-icon-${process.pid}.html`);
fs.writeFileSync(tmp, html);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 512, height: 512 } });
await page.goto(pathToFileURL(tmp).href, { waitUntil: "load" });
await page.screenshot({ path: "build/icon.png", omitBackground: true });
await browser.close();
fs.rmSync(tmp);
console.log("wrote build/icon.png");
