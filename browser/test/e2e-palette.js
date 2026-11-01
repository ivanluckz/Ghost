// End-to-end test of the command palette's layout in the real app (no model calls).
//   node test/e2e-palette.js            (GP_SHOT=<file.png> also saves a picture of it)
// The empty palette lists sections (Recent, Open tabs, then the command groups in order) with
// headers that aren't options; no command shows twice; a search ranks across groups and tags
// each command with its group; a picked command comes back under Recent.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The order electron/palette.js lists its groups in (GROUPS).
const GROUPS = ["Tabs & spaces", "Navigate", "Page tools", "Agent & tasks", "Create", "Media & island", "Messages & phone",
  "Performance", "Privacy & safety", "Settings & help", "More"];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-palette-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const appLog = [];
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

let browser, ui, pal;
const pageWhere = (test, ms) => until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => test(p.url())), ms);
// What the palette shows: its headers and rows in order.
const shown = () => pal.evaluate(() => [...document.querySelectorAll("#list > *")].map((el) => el.classList.contains("pal-head")
  ? { head: el.textContent, role: el.getAttribute("role") }
  : { title: el.querySelector(".pal-title")?.textContent ?? "", tag: el.querySelector(".pal-tag")?.textContent ?? null, role: el.getAttribute("role"),
    kind: [...el.classList].find((c) => c.startsWith("k-"))?.slice(2), selected: el.getAttribute("aria-selected") === "true" }));
const openPalette = async () => {
  await ui.click("#address");
  await ui.keyboard.press("Escape");
  await ui.keyboard.press("Control+k");
  pal = await pageWhere((u) => u.endsWith("ui/palette.html"));
  await until(async () => (await pal.locator("#q").isVisible()) && (await pal.inputValue("#q")) === "" && (await pal.locator(".pal-head").count()) > 0);
};
const search = async (q) => {
  await until(async () => {
    if ((await pal.inputValue("#q")) !== q) await pal.fill("#q", q);
    return (await pal.locator(".pal-head").count()) === 0 && (await pal.locator("#list [role=option]").count()) > 0;
  });
  await sleep(150);
};

try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator("#tabs .gp-tab").count()) >= 1);

  // ---------- The empty palette: sections with headers ----------
  await openPalette();
  check("Ctrl+K opens the palette", !!pal);
  let rows = await shown();
  const heads = rows.filter((r) => r.head).map((r) => r.head);
  check("the empty palette has section headers", heads.length >= 6, JSON.stringify(heads));
  check("…open tabs come before the command groups", heads[0] === "Open tabs" || (heads[0] === "Recent" && heads[1] === "Open tabs"), JSON.stringify(heads));
  const groupHeads = heads.filter((h) => h !== "Recent" && h !== "Open tabs");
  check("…every other header is a known group", groupHeads.every((h) => GROUPS.includes(h)), JSON.stringify(groupHeads));
  check("…in the groups' order, each once", groupHeads.every((h, i) => !i || GROUPS.indexOf(groupHeads[i - 1]) < GROUPS.indexOf(h)), JSON.stringify(groupHeads));
  check("…with the main groups there", ["Tabs & spaces", "Navigate", "Page tools", "Agent & tasks", "Create", "Settings & help"].every((g) => groupHeads.includes(g)), JSON.stringify(groupHeads));
  check("headers aren't options", rows.filter((r) => r.head).every((r) => r.role !== "option"));
  check("the first option is selected", rows.find((r) => !r.head)?.selected === true);
  const commands = rows.filter((r) => r.kind === "command").map((r) => r.title);
  const dupes = commands.filter((t, i) => commands.findIndex((u) => u.toLowerCase() === t.toLowerCase()) !== i);
  check("no command is listed twice", dupes.length === 0, JSON.stringify(dupes));
  check("one entry for AI providers, memory & account", commands.filter((t) => /memory|providers/i.test(t)).length === 1, JSON.stringify(commands.filter((t) => /memory|providers/i.test(t))));
  check("one entry for settings", commands.filter((t) => /^open settings$/i.test(t)).length === 1, JSON.stringify(commands.filter((t) => /settings/i.test(t))));
  check("titles are sentence case without trailing jargon", commands.every((t) => /^[A-Z0-9]/.test(t) && !/\(.*\)$/.test(t) && !/: turn (on|off)$/.test(t)),
    JSON.stringify(commands.filter((t) => !/^[A-Z0-9]/.test(t) || /\(.*\)$/.test(t) || /: turn (on|off)$/.test(t))));
  const caps = await pal.evaluate(() => [...document.querySelectorAll(".pal-row .pal-keys")].map((k) => [...k.querySelectorAll("kbd")].map((x) => x.textContent)));
  check("shortcuts show as one key cap per key", caps.length > 5 && caps.every((c) => c.length >= 1 && c.every((k) => k && !/\+./.test(k))), JSON.stringify(caps.slice(0, 8)));
  // Arrow keys skip the headers.
  await pal.press("#q", "ArrowDown");
  rows = await shown();
  check("↓ moves to the next option, past any header", rows.filter((r) => !r.head).findIndex((r) => r.selected) === 1);
  if (process.env.GP_SHOT) {
    await pal.screenshot({ path: process.env.GP_SHOT });
    console.log(`   (screenshot: ${process.env.GP_SHOT})`);
  }

  // ---------- Searching: ranked across groups, each command tagged with its group ----------
  await search("split view");
  rows = await shown();
  check("a search shows no headers", !rows.some((r) => r.head));
  check("…ranks the match first", /split view/i.test(rows[0]?.title ?? ""), JSON.stringify(rows.slice(0, 3)));
  check("…with its group as a tag", rows[0]?.tag === "Tabs & spaces", JSON.stringify(rows[0]));
  await search("providers");
  rows = await shown();
  check("an old title's words still find the merged entry", /AI providers, memory & account/.test(rows[0]?.title ?? ""), JSON.stringify(rows.slice(0, 3)));
  await search("gthb");
  check("letters in order still match (fuzzy)", (await shown()).length > 0);
  if (process.env.GP_SHOT) await pal.screenshot({ path: process.env.GP_SHOT.replace(/\.png$/i, "-search.png") });

  // ---------- A picked command comes back first, under Recent ----------
  await search("Open downloads");
  rows = await shown();
  check("Open downloads is found", /Open downloads/.test(rows[0]?.title ?? ""), JSON.stringify(rows.slice(0, 3)));
  await pal.press("#q", "Enter");
  check("…and runs", !!(await until(async () => (await ui.evaluate(() => [...document.querySelectorAll("#tabs .gp-tab-title")].map((t) => t.textContent).join("|"))).match(/download/i))));
  await openPalette();
  rows = await shown();
  check("the palette then opens with Recent first", rows[0]?.head === "Recent" && /Open downloads/.test(rows[1]?.title ?? ""), JSON.stringify(rows.slice(0, 4)));
  check("…and doesn't list it again below", rows.filter((r) => r.title === "Open downloads").length === 1);
  await pal.press("#q", "Escape");

  // ---------- The app and tab menus build without errors (last: a native menu stays open) ----------
  const before = appLog.join("").length;
  await ui.locator("#tabs .gp-tab").first().dispatchEvent("contextmenu"); // the strip asks main for the tab's menu
  await sleep(800);
  await ui.evaluate(() => window.api.send("app:menu", { x: 8, y: 44 }));
  await sleep(1200);
  const errs = appLog.join("").slice(before).split("\n").filter((l) => /Error|TypeError|ReferenceError|Uncaught/.test(l));
  check("the tab menu and app menu build without errors", errs.length === 0, errs.join("\n"));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  console.log(failures ? `\n${failures} check(s) failed\n${appLog.join("").slice(-1500)}` : "\nAll palette checks passed");
  process.exit(failures ? 1 : 0);
}
