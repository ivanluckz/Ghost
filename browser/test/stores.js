// The files with the user's data survive a write that breaks off (a crash, a full disk, a power cut), and a damaged one
// is kept aside instead of being read as empty and then overwritten (electron/json-file.js). Nor does a new theme lose the
// answers of an exam that's open. No Electron.
//   node test/stores.js
import "./electron-stub.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
globalThis.mainStub = { NEW_TAB_URL: "file:///newtab.html", newTabUrl: () => "file:///newtab.html#day" };
const from = (f) => import(`../${f}.js`);
const [{ Boosts }, { ChatStore }, { Jobs }, { Library }, { MiniApps }, { NewTabData, NEWTAB_KEY }, { Permissions }, { Profiles }, { Schedules }, { SceneHistory }, { Store }, { Usage }, { UserScripts }, { Watchers }, { Skills }, { TrickStore }, { Memory }, { SiteNotes }] = await Promise.all(
  ["electron/boosts", "electron/chats", "electron/jobs", "electron/library", "electron/mini-apps", "electron/newtab-data", "electron/permissions", "electron/profiles", "electron/schedules", "electron/showme-history", "electron/store", "electron/usage", "electron/userscripts", "electron/watchers", "src/skills", "src/tricks", "src/memory", "src/site-notes"].map(from));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(typeof extra === "string" ? extra : JSON.stringify(extra)).slice(0, 400)}`); }
};
const tabs = { on: () => {}, off: () => {}, tabs: new Map(), create: () => "t1", close: () => {} };
const jobs = { on: () => {}, start: () => ({}) };
const script = (n) => `// ==UserScript==\n// @name ${n}\n// @namespace x\n// @match https://a.test/*\n// ==/UserScript==\n1;`;

// [file, open(dir) → store, put(store, word): something with that word in it, md: not JSON, one that's read each time]
const STORES = [
  ["boosts.json", (d) => new Boosts(d), (s, w) => s.add({ host: "a.test", name: w, css: "a{}" })],
  ["jobs.json", (d) => new Jobs({ dir: d, tabs, run: async () => {} }), (s, w) => s.start({ prompt: w })],
  ["library.json", (d) => new Library(d), (s, w) => s.add({ kind: "note", title: w, content: w })],
  ["apps.json", (d) => new MiniApps(d), (s, w) => s.create(w)],
  ["newtab.json", (d) => new NewTabData({ dir: d }), (s, w) => s.handle(new URL(`ghost://newtab/note?k=${NEWTAB_KEY}&v=${w}`))],
  ["permissions.json", (d) => new Permissions({ dir: d }), (s, w) => (s.set(`${w}.test`, "send", "block"), s.flush())],
  ["profiles.json", (d) => new Profiles(d), (s, w) => s.add(w, "crimson")],
  ["schedules.json", (d) => new Schedules({ dir: d, jobs }), (s, w) => s.add({ title: w, prompt: w, when: { type: "daily", time: "08:00" } })],
  ["showme-history.json", (d) => new SceneHistory(d), (s, w) => s.add({ grs: `{"t":"${w}"}`, title: w })],
  ["history.json", (d) => new Store(d), (s, w) => s.addVisit(`https://${w}.test/`, w)],
  ["site-permissions.json", (d) => new Store(d), (s, w) => s.setPermission(`https://${w}.test`, "media:audio", "block"), { kept: false }],
  ["usage.json", (d) => new Usage(d), (s, w) => s.add(w, w, { input: 5 })],
  ["userscripts.json", (d) => new UserScripts(d), (s, w) => s.install(script(w))],
  ["watchers.json", (d) => new Watchers({ dir: d }), (s, w) => s.add({ url: "https://a.test/", label: w, op: "changes" })],
  ["skills.json", (d) => new Skills(d), (s, w) => s.save({ name: w, steps: ["Open the page"] }), { kept: false }],
  ["tricks.json", (d) => new TrickStore(d), (s, w) => s.add({ name: w, phrases: [`run ${w}`], steps: [{ type: "open", url: "https://a.test/" }] })],
  ["GHOST.md", (d) => new Memory(d), (s, w) => s.remember(`I like ${w}`), { kept: false }],
  ["SITES.md", (d) => new SiteNotes(d), (s, w) => s.remember("a.test", `The ${w} is under More`), { kept: false }],
  ["chats", (d) => new ChatStore(d), (s, w) => (s.record({ type: "user", text: w }), s.save(true)), { kept: false }],
];
const realWrite = fs.writeFileSync, warn = console.warn;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
console.warn = () => {}; // the stores say on the console what they set aside or couldn't save

const opened = [], bad = { saved: [], whole: [], kept: [] };
for (const [name, open, put, { kept = true } = {}] of STORES) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stores-"));
  const text = () => { try { const f = path.join(dir, name); return fs.readFileSync(fs.statSync(f).isDirectory() ? path.join(f, fs.readdirSync(f)[0]) : f, "utf8"); } catch (e) { return `(${e.code})`; } };
  const s = open(dir);
  try { await put(s, "apple"); } catch (e) { bad.saved.push(`${name}: ${e.message}`); }
  opened.push({ name, open, put, kept, dir, text, s });
}
await wait(700); // the ones that wait a moment before they write
for (const o of opened) { o.before = o.text(); if (!/apple/i.test(o.before)) bad.saved.push(`${o.name}: ${o.before.slice(0, 80)}`); }
check(`${STORES.length} stores save what they're given`, !bad.saved.length, bad.saved.join("\n"));

// The disk is full, or the power goes: half the text gets there.
fs.writeFileSync = (f, t, o) => { realWrite(f, String(t).slice(0, String(t).length / 2 | 0), o); throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }); };
for (const o of opened) try { await o.put(o.s, "banana"); } catch {}
await wait(700);
fs.writeFileSync = realWrite;
for (const o of opened) if (o.text() !== o.before) bad.whole.push(`${o.name}: ${o.before.length} characters before, ${o.text().length} after`);
check("a write that breaks off leaves the file as it was", !bad.whole.length, bad.whole.join("\n"));

for (const o of opened.filter((x) => x.kept)) {
  realWrite(path.join(o.dir, o.name), o.before.slice(0, -3)); // damaged by an older version, or by the disk
  const s = o.open(o.dir);
  try { await o.put(s, "cherry"); } catch {}
}
await wait(700);
for (const o of opened.filter((x) => x.kept)) {
  const aside = fs.readdirSync(o.dir).find((f) => f.startsWith(`${o.name}.corrupt-`));
  if (!aside || fs.readFileSync(path.join(o.dir, aside), "utf8") !== o.before.slice(0, -3) || !/cherry/i.test(o.text())) bad.kept.push(`${o.name}: ${aside ?? "not kept"}, ${o.text().slice(0, 80)}`);
}
check(`a damaged file is kept aside (${opened.filter((x) => x.kept).length} of them), and saving goes on`, !bad.kept.length, bad.kept.join("\n"));

// A timed exam's last answers are only in its page: a new theme or accent reloads the other pages, not that one.
{
  const { S } = await from("electron/state"), { reskinPages } = await from("electron/appearance"), reloaded = [];
  S.tabs = { tabs: new Map(["ghost://exam?id=1", "ghost://exam/", "ghost://history", "https://a.test/exam"].map((u) => [u, { wc: { getURL: () => u, reload: () => reloaded.push(u), loadURL: () => {} } }])) };
  reskinPages();
  check("changing the theme doesn't reload an exam and lose its last answers", reloaded.join() === "ghost://history", reloaded.join());
}

console.warn = warn;
for (const o of opened) fs.rmSync(o.dir, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : "\nAll store checks passed");
process.exit(failures ? 1 : 0);
