// Renders the browser UI outside Electron with a mocked window.api that plays a
// scripted agent run, and saves screenshots of each state.
//   node test/ui-preview.js [outDir] [--day]
import { chromium } from "playwright";
import { pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";

const outDir = path.resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "screenshots/night");
const theme = process.argv.includes("--day") ? "day" : "night";
fs.mkdirSync(outDir, { recursive: true });

const ui = pathToFileURL(path.resolve("ui/index.html")).href;
const newTabUrl = pathToFileURL(path.resolve("ui/newtab.html")).href;
const kitCss = pathToFileURL(path.resolve("ui/ghost-prime.css")).href;

// The design's sample checkout page ("Parcel"), without its mock agent cursor.
const designMain = fs.readFileSync(path.resolve("design/Main.dc.html"), "utf8");
const pcStart = designMain.indexOf('<div class="pc">');
const pcEnd = designMain.indexOf("</sc-if>", pcStart);
const shopHtml = `<!doctype html><link rel="stylesheet" href="${kitCss}"><body style="margin:0">${
  designMain.slice(pcStart, pcEnd).replace(/<div class="gpc"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/, "")}</body>`;

// Mock bridge: records sends, lets the test push events.
const MOCK = () => {
  const handlers = {};
  window.__sent = [];
  // Defined like Electron's contextBridge does: a non-configurable global.
  Object.defineProperty(window, "api", {
    value: Object.freeze({
      send: (ch, data) => window.__sent.push([ch, data]),
      on: (ch, cb) => ((handlers[ch] ??= []).push(cb)),
    }),
    enumerable: true,
  });
  window.__emit = (ch, data) => (handlers[ch] ?? []).forEach((cb) => cb(data));
};

const browser = await chromium.launch({ channel: "chromium" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(MOCK);
page.on("pageerror", (err) => console.log(`PAGE ERROR: ${err.message}`));
page.on("console", (m) => m.type() === "error" && !/fonts\.(googleapis|gstatic)/.test(m.text()) && console.log(`CONSOLE ERROR: ${m.text()}`));
await page.goto(ui);
await page.evaluate(() => document.fonts.ready);

// Stand-in for the WebContentsView that Electron lays over #page.
await page.evaluate((src) => {
  const f = document.createElement("iframe");
  f.id = "fake-view";
  f.src = src;
  f.style.cssText = "position:fixed;border:0;border-radius:10px;background:#fff;z-index:3";
  document.body.append(f);
  const place = () => {
    const r = document.getElementById("page").getBoundingClientRect();
    Object.assign(f.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
    requestAnimationFrame(place);
  };
  place();
}, `${newTabUrl}#${theme}`);
const setView = (opts) => page.evaluate((o) => {
  const f = document.getElementById("fake-view");
  if (o.srcdoc) f.srcdoc = o.srcdoc; else { f.removeAttribute("srcdoc"); f.src = o.src; }
}, opts);

const emit = (ch, data) => page.evaluate(([c, d]) => window.__emit(c, d), [ch, data]);
const shot = async (name, wait = 600) => {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  console.log(`saved ${name}.png`);
};
const tab = (id, title, url, extra = {}) => ({ id, title, url, favicon: null, loading: false, active: false, canGoBack: true, canGoForward: false, ...extra });
const shopTabs = (extra = {}) => ({ newTabUrl, list: [
  tab("t1", "Checkout · Parcel", "https://parcel.shop/checkout/review", { active: true, ...extra }),
  tab("t2", "Best USB-C hubs, tested · The Bench", "https://thebench.example/usb-c-hubs"),
  tab("t3", "Inbox (3) · Mail", "https://mail.example.com/inbox"),
] });

await emit("ui:theme", theme);
await emit("tabs", { newTabUrl, list: [tab("t1", "New tab", `${newTabUrl}#${theme}`, { active: true, canGoBack: false })] });
await shot("1-first-run", 900);

// First task without a key: Ghost-Prime asks for its own API key.
await page.evaluate(() => { document.querySelector("#prompt").value = "Summarize this page"; document.querySelector("#composer").requestSubmit(); });
await emit("agent:event", { type: "setup", prompt: "Summarize this page" });
await shot("1b-connect-key", 700);
await page.evaluate(() => document.querySelector("#new-chat").click());

await setView({ srcdoc: shopHtml });
await emit("tabs", shopTabs({ loading: true }));
await page.evaluate(() => {
  document.querySelector("#prompt").value = "Find me a USB-C hub under $30 with HDMI and order it to my home address.";
  document.querySelector("#composer").requestSubmit();
});
await emit("agent:status", { running: true, paused: false, agentTab: "t1" });
await shot("2-thinking", 800);

await emit("agent:event", { type: "text", text: "On it. I'll compare a few on parcel.shop and check out with your saved address. **I'll ask before placing the order.**" });
const steps = [
  ["navigate", { url: "parcel.shop" }], ["type", { ref: "e4", text: "usb-c hub hdmi", submit: true }],
  ["click", { ref: "e14" }], ["click", { ref: "e19" }], ["scroll", { deltaY: 600 }], ["get_text", {}],
];
for (const [i, [name, input]] of steps.entries()) {
  await emit("agent:event", { type: "tool_start", id: `u${i}`, name, input });
  await page.waitForTimeout(90);
  if (i < steps.length - 1) await emit("agent:event", { type: "tool_end", id: `u${i}`, isError: i === 2 });
}
await emit("tabs", shopTabs());
await shot("3-working", 500);

await emit("agent:event", { type: "tool_end", id: "u5", isError: false });
await emit("agent:event", { type: "text", text: "Found it. The **Anker 7-in-1 USB-C hub** has 4K HDMI and 100W pass-through for **$24.99**. Checkout is filled in and ready." });
await emit("agent:event", { type: "tool_start", id: "u6", name: "request_approval", input: {} });
await emit("agent:event", { type: "approval", id: "q1", action: "Place order: Anker USB-C hub, 7-in-1, $24.99",
  details: "Site: parcel.shop · Pay with: Visa •••• 4417 · Ship to: Home · 221 Ember Lane · Arrives: Fri, Nov 6 · Free" });
await shot("4-approval", 900);

await emit("agent:event", { type: "answered", id: "q1", value: true });
await emit("agent:event", { type: "tool_end", id: "u6", isError: false });
await emit("agent:event", { type: "tool_start", id: "u7", name: "click", input: { ref: "e41" } });
await emit("agent:event", { type: "tool_end", id: "u7", isError: false });
await emit("agent:event", { type: "text", text: "Your bank wants to confirm this payment." });
await emit("agent:event", { type: "ask", id: "q2", question: "Enter the 6-digit code your bank sent to the phone ending in 2210." });
await shot("5-question", 900);

await emit("agent:event", { type: "answered", id: "q2", value: "482913" });
await emit("agent:status", { running: true, paused: true, agentTab: "t1" });
await shot("6-paused", 900);

await emit("agent:status", { running: true, paused: false, agentTab: "t1" });
await emit("agent:event", { type: "text", text: "Payment confirmed. Your order **PX-20417** is placed and arrives **Fri, Nov 6**." });
await emit("agent:event", { type: "result", subtype: "success", turns: 9, durationMs: 242000, cost: 0.11 });
await emit("agent:status", { running: false, paused: false, agentTab: null });
await shot("7-done", 700);

// Info bars: find in page, a permission prompt, a finished download, zoom + bookmark.
await emit("tabs", shopTabs({ bookmarked: true, zoom: 110 }));
await emit("ui:find", "open");
await page.evaluate(() => { document.querySelector(".gp-find input").value = "usb-c"; });
await emit("find:result", { active: 2, matches: 5 });
await emit("permission:ask", { id: "p1", site: "parcel.shop", label: "know your location" });
await emit("downloads", { count: 1, active: 0, progress: null });
await emit("download:done", { id: "d1", name: "parcel-invoice-PX-20417.pdf", state: "completed" });
await shot("7b-info-bars", 700);
await page.evaluate(() => document.getElementById("bars").replaceChildren());
await emit("tabs", shopTabs());

await page.evaluate(() => document.querySelector("#close-sidebar").click());
await setView({ src: `${newTabUrl}#${theme}` });
await emit("tabs", { newTabUrl, list: [...shopTabs().list.map((t) => ({ ...t, active: false })), tab("t4", "New tab", `${newTabUrl}#${theme}`, { active: true })] });
await shot("8-new-tab-sidebar-closed", 900);

// Vertical tabs, expanded and collapsed to an icon rail.
await page.evaluate(() => document.querySelector("#toggle-sidebar").click());
await setView({ srcdoc: shopHtml });
await emit("tabs", shopTabs());
await emit("ui:tab-layout", { vertical: true, collapsed: false });
await shot("8b-vertical-tabs", 900);
await emit("ui:tab-layout", { vertical: true, collapsed: true });
await shot("8c-vertical-tabs-collapsed", 900);
await emit("ui:tab-layout", { vertical: false, collapsed: false });

await page.setViewportSize({ width: 1000, height: 650 });
await page.evaluate(() => document.querySelector("#toggle-sidebar").click());
await setView({ srcdoc: shopHtml });
await emit("tabs", shopTabs({ loading: true }));
await emit("agent:status", { running: true, paused: false, agentTab: "t1" });
await shot("9-compact", 900);

await browser.close();
