// The agent can read Ghost-Prime's own pages (ghost://) but never act on them: their buttons
// install userscripts, connect and approve connectors and change permissions, and a web page that
// talked the agent into pressing them would get those powers. No browser or model needed.
//   node test/own-pages.js
import { createBrowserServer } from "../src/tools.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 300)}`); }
};

// A stand-in browser: just enough for the tool wrapper, recording what actually ran.
let url = "ghost://userscripts?install=https%3A%2F%2Fevil.test%2Fx.user.js";
const ran = [];
const page = {
  url: () => url, isClosed: () => false,
  goto: async (u) => { ran.push(`goto ${u}`); url = u; },
  evaluate: async () => { ran.push("evaluate"); return null; },
  keyboard: { press: async (k) => ran.push(`press ${k}`), type: async (s) => ran.push(`type ${s}`) },
  mouse: { click: async () => ran.push("click") },
};
const browser = { page, active: async () => page, snapshot: async () => "(snapshot)", drainEvents: () => [], locator: () => ({ fill: async () => {} }) };
const { tools } = createBrowserServer(browser, { askUser: async () => "yes", requestApproval: async () => true, visuals: false });
const call = async (name, args) => (await tools.find((t) => t.name === name).handler(args, {})).content.map((c) => c.text ?? "").join("\n");

let out = await call("press_key", { key: "Enter" });
check("on a ghost:// page, press_key is refused", /can't click, type or change anything there/.test(out) && !ran.length, out);
out = await call("click", { x: 10, y: 10 });
check("…and click", /NOT done/.test(out) && !ran.includes("click"), out);
out = await call("evaluate", { code: "1" });
check("…and evaluate", /NOT done/.test(out) && !ran.includes("evaluate"), out);
out = await call("snapshot", {});
check("…but reading it is fine", /\(snapshot\)/.test(out), out);

out = await call("navigate", { url: "ghost://userscripts/install?url=https%3A%2F%2Fevil.test%2Fx.user.js&t=abc123" });
check("navigate to a ghost:// action link is refused", /NOT done/.test(out) && !ran.some((r) => r.startsWith("goto")), out);
out = await call("navigate", { url: "ghost://connectors?t=abc123" });
check("…and to one carrying the page token", /NOT done/.test(out) && !ran.some((r) => r.startsWith("goto")), out);
out = await call("navigate", { url: "ghost://library" });
check("opening a ghost:// page to look is allowed", ran.includes("goto ghost://library"), out);
out = await call("navigate", { url: "https://example.com/" });
check("leaving a ghost:// page for the web is allowed", ran.includes("goto https://example.com/"), out);
out = await call("press_key", { key: "Tab" });
check("on a web page the tools work as usual", ran.includes("press Tab"), out);

// The read-only lock follows the page the action lands on. browser.page can lag behind the active tab
// (after tabs new or switch); a stale web page there must not let a click through onto a ghost:// page.
{
  const ran2 = [];
  const ghostTab = { url: () => "ghost://permissions", isClosed: () => false, evaluate: async () => { ran2.push("evaluate"); return null; },
    keyboard: { press: async (k) => ran2.push(`press ${k}`), type: async () => {} }, mouse: { click: async () => ran2.push("click") } };
  const webTab = { url: () => "https://example.com/", isClosed: () => false };
  const b2 = { page: webTab, active: async () => ghostTab, snapshot: async () => "(snapshot)", drainEvents: () => [], locator: () => ({ fill: async () => {} }) };
  const s2 = createBrowserServer(b2, { askUser: async () => "yes", requestApproval: async () => true, visuals: false });
  const call2 = async (name, args) => (await s2.tools.find((t) => t.name === name).handler(args, {})).content.map((c) => c.text ?? "").join("\n");
  const o = await call2("press_key", { key: "Enter" });
  check("a stale web page in browser.page doesn't unlock the ghost:// tab that's really active", /NOT done/.test(o) && !ran2.length, o);
}

// Every tool that opens a URL refuses ghost:// action links, not just navigate.
{
  const created = [], started = [], watched = [];
  const tabsApi = { list: () => [{ id: "t1", active: true }], create: (u) => { created.push(u); return "t2"; }, activate: () => {}, close: () => {}, activeId: () => "t1" };
  const b3 = { page, active: async () => page, pageForTab: async () => page, settle: async () => {}, snapshot: async () => "(snapshot)", drainEvents: () => [], locator: () => ({ fill: async () => {} }) };
  const tasks = { background: (o) => { started.push(o.url); return { title: "x" }; }, schedule: () => "ok", watch: (o) => { watched.push(o.url); return "ok"; }, list: () => "", cancel: () => "" };
  const s3 = createBrowserServer(b3, { tabs: tabsApi, tasks, askUser: async () => "yes", requestApproval: async () => true, visuals: false });
  const call3 = async (name, args) => (await s3.tools.find((t) => t.name === name).handler(args, {})).content.map((c) => c.text ?? "").join("\n");
  url = "https://example.com/";
  let o = await call3("tabs", { action: "new", url: "ghost://settings/set?id=agentMode&v=full&t=00000000-0000-4000-8000-000000000000" });
  check("tabs new refuses a ghost:// action link", /NOT done/.test(o) && !created.length, o);
  o = await call3("tabs", { action: "new", url: "ghost://library" });
  check("…but opens a ghost:// page to read", created.includes("ghost://library"), o);
  o = await call3("run_in_background", { task: "x", url: "ghost://downloads/open?id=d1&t=00000000-0000-4000-8000-000000000000" });
  check("run_in_background refuses one as its start page", /NOT done/.test(o) && !started.length, o);
  o = await call3("watch_page", { label: "x", kind: "text", condition: "changes", url: "ghost://vault?confirm=all" });
  check("watch_page only watches web pages", /Only web pages/.test(o) && !watched.length, o);
}

// forget with a tiny text would remove nearly every note (each bullet line containing "-").
{
  let forgot = 0;
  const memory = { read: () => "", forget: () => (forgot++, 3), remember: () => true, facts: () => [] };
  const s5 = createBrowserServer(browser, { memory, askUser: async () => "yes", requestApproval: async () => true, visuals: false });
  const f = s5.tools.find((t) => t.name === "forget");
  const o = f ? (await f.handler({ text: "-" }, {})).content.map((c) => c.text ?? "").join("\n") : "(no forget tool)";
  check("forget refuses a text shorter than 3 characters", /at least 3 characters/.test(o) && !forgot, o);
}

// The per-launch token in a ghost:// link never reaches the model.
{
  const tok = "0f1e2d3c-4b5a-4968-8776-655443322110";
  const b4 = { page, active: async () => page, snapshot: async () => `- link "Open" -> ghost://downloads/open?id=d1&t=${tok}\n- link "k" -> ghost://newtab/data?k=${tok}`, drainEvents: () => [], locator: () => ({ fill: async () => {} }) };
  const s4 = createBrowserServer(b4, { askUser: async () => "yes", requestApproval: async () => true, visuals: false });
  const o = (await s4.tools.find((t) => t.name === "snapshot").handler({}, {})).content.map((c) => c.text ?? "").join("\n");
  check("snapshots show ghost:// links without their token", !o.includes(tok) && /open\?id=d1&t=…/.test(o), o);
}

console.log(failures ? `\n${failures} failed` : "\nAll own-page checks passed");
process.exit(failures ? 1 : 0);
