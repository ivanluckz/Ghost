// The agent's `type` tool at a slow typing speed: a Stop or a take-over ends it mid-text (it used
// to keep typing for minutes, into whatever the user clicked), and the agent is told how far it got.
// Settings → "Give a site its own speed": the picker and the per-site rows. No model calls.
//   node test/typing-interrupt.js
import { BrowserSession } from "../src/browser.js";
import { createBrowserServer } from "../src/tools.js";
import { Control } from "../src/control.js";
import { hubControls } from "../electron/settings-hub.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 400)}`); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typing-interrupt-"));
fs.writeFileSync(path.join(dir, "page.html"), "<!doctype html><title>Type</title><textarea id=t placeholder=Notes></textarea>");
const browser = new BrowserSession({ headless: true, channel: "chromium", profileDir: path.join(dir, "profile"), downloadsDir: path.join(dir, "dl") });
await browser.start();
const control = new Control();
let stop = false;
const { tools } = createBrowserServer(browser, {
  askUser: async () => "yes", requestApproval: async () => true, control,
  typingDelay: () => 20, // 600 wpm: 200 characters take about 4 s
  stopped: () => stop,
});
const call = async (name, args) => (await tools.find((t) => t.name === name).handler(args, {})).content.map((c) => c.text ?? "").join("\n");
const field = async () => (await browser.active()).inputValue("#t");
const LONG = "a".repeat(200);

try {
  await call("navigate", { url: `file://${path.join(dir, "page.html").replace(/\\/g, "/")}` });
  const ref = (await call("snapshot", {})).match(/\[(e\d+)\][^\n]*Notes/)?.[1];
  check("the field has a ref", !!ref);

  // A take-over once typing has begun: it ends at once, the rest isn't typed.
  const once = (fn) => { const poll = setInterval(async () => { if ((await field().catch(() => "")).length > 5) { clearInterval(poll); fn(); } }, 50); };
  once(() => control.pause());
  let t0 = Date.now();
  let out = await call("type", { ref, text: LONG });
  const afterTakeover = (await field()).length;
  check("a take-over ends the typing at once", Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
  check("…with part of the text typed", afterTakeover > 0 && afterTakeover < LONG.length, `${afterTakeover} characters`);
  check("…and the agent is told how far it got", new RegExp(`Typed ${afterTakeover} of 200 characters, then the user took over`).test(out), out.slice(0, 200));
  control.resume();
  await control.gate(); // the next tool would be told about the take-over; clear it for the next check

  // A Stop: the same, ended by the run being stopped.
  once(() => { stop = true; });
  t0 = Date.now();
  out = await call("type", { ref, text: LONG });
  check("a Stop ends the typing at once", Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
  check("…and says it was stopped", /then the user stopped the task/.test(out), out.slice(0, 200));
  stop = false;

  // Typing that runs to the end says how long it took (over 2 s).
  out = await call("type", { ref, text: LONG });
  check("a whole slow text is typed", (await field()) === LONG);
  check("…and the result says how long it took", /Typed 200 characters in \d+ s \(the user's typing speed\)/.test(out), out.slice(0, 120));
} finally {
  await browser.close?.().catch(() => {});
}

// Settings: the site picker offers sites, adding one makes a row, "Same as everywhere else" removes it.
const settings = { typing: { ms: 15, sites: {} } };
const hub = () => hubControls({ settings, saveSettings: () => {}, typingSuggestions: () => ["example.com", "github.com"] });
check("the picker lists the suggested sites", JSON.stringify(hub().typingAddSite.options) === JSON.stringify([["", "Choose a site…"], ["example.com", "example.com"], ["github.com", "github.com"]]));
check("choosing a site reloads the page (a new row)", hub().typingAddSite.reload("example.com") === true && hub().typingAddSite.reload("") === false);
hub().typingAddSite.set("example.com");
check("…and gives it the default speed", settings.typing.sites["example.com"] === 15 && "typingSite:example.com" in hub());
hub()["typingSite:example.com"].set("200");
check("its row sets its own speed", settings.typing.sites["example.com"] === 200 && hub()["typingSite:example.com"].get() === "200");
check("a hand-edited site speed shows as Custom", (() => { settings.typing.sites["example.com"] = 37; return hub()["typingSite:example.com"].options[1][1] === "Custom (324 wpm)"; })());
hub()["typingSite:example.com"].set("");
check("Same as everywhere else removes the row", !("example.com" in settings.typing.sites) && !("typingSite:example.com" in hub()));

fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `\n${failures} failed` : "\nAll typing-interrupt tests passed");
process.exit(failures ? 1 : 0);
