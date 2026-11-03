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

console.log(failures ? `\n${failures} failed` : "\nAll own-page checks passed");
process.exit(failures ? 1 : 0);
