// Writes market/index.json, the starter market feed, from the readable sources below (share codes
// are base64, so edit here and rerun: node scripts/market-index.js). Every item must pass the
// safety check as Safe, or this script refuses to write the feed. The one exception: an app that
// declares agent capabilities (src/app-caps.js) is Caution for that alone, and nothing else.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeItem, checkCode, starterOk } from "../src/market.js";
// More starter items, by audience (MYP student, coder, gamer). Apps are HTML files in
// scripts/market-items/apps, built into one self-contained page each (build-app.js).
import { STUDY } from "./market-items/study.js";
import { CODE } from "./market-items/code.js";
import { GAMES } from "./market-items/games.js";
import { AGENTIC_APPS } from "./market-items/agentic.js"; // apps that use ghostApp.ai / agent / schedules

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AUTHOR = "Ghost-Prime";

const POMODORO = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Focus Timer</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0d0a0c; color: #f4eef0; font: 15px/1.5 system-ui, sans-serif; }
  .card { width: min(420px, 92vw); padding: 28px; border-radius: 20px; background: rgba(255,255,255,.05); box-shadow: inset 0 0 0 1px rgba(255,255,255,.08); }
  h1 { margin: 0 0 4px; font-size: 20px; } p.sub { margin: 0 0 18px; color: #b9aeb2; font-size: 13px; }
  #clock { font: 600 64px/1 ui-monospace, monospace; text-align: center; margin: 10px 0 18px; letter-spacing: .02em; }
  .row { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; }
  button { border: 0; border-radius: 12px; padding: 10px 16px; font: 600 14px system-ui; cursor: pointer; background: rgba(255,255,255,.08); color: #f4eef0; }
  button.main { background: #ff4d6a; color: #1a0a0e; } button:focus-visible { outline: 2px solid #ff4d6a; outline-offset: 2px; }
  #stats { text-align: center; margin-top: 16px; color: #b9aeb2; font-size: 13px; }
  #msg { text-align: center; min-height: 20px; margin-top: 8px; color: #ffb3c0; font-size: 13px; }
</style></head><body><div class="card">
  <h1>Focus Timer</h1><p class="sub">25 minutes of focus, 5 of rest. Your sessions are counted per day.</p>
  <div id="clock">25:00</div>
  <div class="row"><button class="main" id="go">Start</button><button id="reset">Reset</button><button id="mode">Switch to break</button></div>
  <div id="msg" role="status"></div><div id="stats"></div>
</div>
<script>
  const FOCUS = 25 * 60, BREAK = 5 * 60;
  let mode = "focus", left = FOCUS, timer = null;
  const today = () => new Date().toISOString().slice(0, 10);
  const counts = ghostApp.get("sessions", {});
  const $ = (id) => document.getElementById(id);
  const fmt = (s) => String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  function show() {
    $("clock").textContent = fmt(left);
    $("go").textContent = timer ? "Pause" : "Start";
    $("mode").textContent = mode === "focus" ? "Switch to break" : "Switch to focus";
    const n = counts[today()] || 0;
    $("stats").textContent = n ? n + " focus session" + (n === 1 ? "" : "s") + " today" : "No sessions yet today";
    document.title = (timer ? fmt(left) + " · " : "") + "Focus Timer";
  }
  function setMode(m) { mode = m; left = m === "focus" ? FOCUS : BREAK; show(); }
  function tick() {
    left--;
    if (left <= 0) {
      clearInterval(timer); timer = null;
      if (mode === "focus") { counts[today()] = (counts[today()] || 0) + 1; ghostApp.set("sessions", counts); $("msg").textContent = "Nice work. Time for a break."; setMode("break"); }
      else { $("msg").textContent = "Break's over. Ready when you are."; setMode("focus"); }
      return;
    }
    show();
  }
  $("go").onclick = () => { $("msg").textContent = ""; if (timer) { clearInterval(timer); timer = null; } else timer = setInterval(tick, 1000); show(); };
  $("reset").onclick = () => { clearInterval(timer); timer = null; setMode(mode); };
  $("mode").onclick = () => { clearInterval(timer); timer = null; setMode(mode === "focus" ? "break" : "focus"); };
  show();
</script></body></html>`;

const ITEMS = [
  { type: "boost", id: "hide-youtube-shorts", version: "1.0.0", tags: ["youtube", "focus", "video"],
    description: "Removes Shorts from YouTube: the Shorts shelves on the home page and in search, the Shorts tab on channels and the Shorts entry in the side menu. CSS only.",
    item: { name: "Hide YouTube Shorts", host: "youtube.com", js: "",
      css: `ytd-reel-shelf-renderer,
ytd-rich-shelf-renderer[is-shorts],
ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts]),
ytd-guide-entry-renderer:has(a[title="Shorts"]),
ytd-mini-guide-entry-renderer[aria-label="Shorts"],
yt-tab-shape[tab-title="Shorts"],
grid-shelf-view-model:has(ytm-shorts-lockup-view-model),
ytd-video-renderer:has(a[href^="/shorts/"]),
ytm-shorts-lockup-view-model { display: none !important; }` } },
  { type: "boost", id: "x-focus-mode", version: "1.0.0", tags: ["x", "twitter", "focus", "social"],
    description: "A calmer X (Twitter): hides trends, \"Who to follow\", Explore, Grok and Premium prompts and unread badges, and centres a single readable timeline. CSS only.",
    item: { name: "Focus mode for X", host: "x.com", js: "",
      css: `[data-testid="sidebarColumn"],
a[href="/explore"],
a[href="/i/grok"],
a[href$="/communities"],
a[href="/i/premium_sign_up"],
a[href="/i/verified-choose"],
[aria-label$="unread items"] div[aria-live="polite"],
[data-testid="DMDrawer"] { display: none !important; }
[data-testid="primaryColumn"] { max-width: 680px !important; width: 100% !important; margin: 0 auto !important; }` } },
  { type: "boost", id: "wider-gmail", version: "1.0.0", tags: ["gmail", "email", "layout"],
    description: "Lets Gmail use the whole window: messages and the inbox stretch to full width instead of a narrow column, and the side panel of add-ons is hidden. CSS only.",
    item: { name: "Wider Gmail", host: "mail.google.com", js: "",
      css: `.ii.gt, .a3s, .gs, .nH.bkK, .aeF > .nH, div[role="main"] { max-width: none !important; }
.Bs.nH.iY, .nH.g.id { width: 100% !important; }
div[role="complementary"].bq9, .brC-aMv-auO { display: none !important; }` } },
  { type: "boost", id: "calm-wikipedia", version: "1.0.0", tags: ["wikipedia", "reading"],
    description: "Comfortable Wikipedia reading: a centred column at a readable width, bigger text and line spacing, and the side menus tucked away. CSS only.",
    item: { name: "Calm Wikipedia reading", host: "wikipedia.org", js: "",
      css: `.vector-column-start, .vector-column-end, #mw-panel, .vector-page-toolbar, .mw-portlet-lang { display: none !important; }
.mw-body, .vector-body, #content { max-width: 46em !important; margin: 0 auto !important; }
.mw-parser-output { font-size: 17px !important; line-height: 1.7 !important; }` } },
  { type: "skill", id: "page-to-flashcards", version: "1.0.0", tags: ["study", "flashcards", "anki"],
    description: "Turns the article or lecture in your current tab into a short summary and 10-20 question-and-answer flashcards, ready for Anki or Quizlet.",
    item: { name: "Summarise this page into flashcards", description: "A short summary and 10-20 flashcards from the page in the current tab.", params: [],
      steps: [
        "Read the page in the current tab with get_text (the whole article, not only the top part).",
        "Pick the 10 to 20 most important facts, definitions and ideas on it.",
        "Turn each one into a flashcard: \"Q: …\" on one line and \"A: …\" on the next. Test understanding, not just wording, and keep answers short.",
        "Put a three-line summary of the page above the cards.",
        "Show it all in the chat as plain text. If the user wants an import file for Anki or Quizlet, put a tab between question and answer, one card per line.",
      ] } },
  { type: "skill", id: "compare-prices-open-tabs", version: "1.0.0", tags: ["shopping", "prices", "tabs"],
    description: "Looks at the shop pages you have open, checks they're the same product, and gives you a table with the total price (delivery included), delivery time and stock, cheapest first.",
    item: { name: "Compare prices across open tabs", description: "A price table for the product pages open in your tabs.", params: [],
      steps: [
        "List the open tabs with read_tabs and keep the ones that are product pages in a shop.",
        "For each one, read the product name, the exact model, size or colour, the price, the delivery cost and time, and whether it's in stock.",
        "Check they really are the same product, and point out any difference (refurbished, another storage size, a marketplace seller).",
        "Make a table: shop, total price with delivery, delivery time, in stock, link. Cheapest first.",
        "Say in one or two lines which one you'd pick and why. Never add anything to a basket or buy it.",
      ] } },
  { type: "companion", id: "study-sam", version: "1.0.0", tags: ["study", "notes", "flashcards"],
    description: "Study Sam turns pages and lectures into clear notes and flashcards, and quizzes you on them when you ask.",
    item: { name: "Study Sam", emoji: "📚", color: "#ffc53d", role: "Turns pages into notes and flashcards", sites: [], skills: [],
      instructions: "Read the page or lecture I point you to and turn it into study material: clear notes with headings (key terms in bold), then 10–20 flashcards as 'Q: … / A: …' pairs that test understanding, not just recall. Keep the wording simple. If something on the page looks wrong, flag it. When I say 'quiz me', ask the cards one at a time and wait for my answer before showing yours.",
      task: "Turn the page in my current tab into notes and flashcards." } },
  { type: "companion", id: "deal-dan", version: "1.0.0", tags: ["shopping", "deals", "prices"],
    description: "Deal Dan compares a product across shops (delivery included), spots fake discounts and tells you which one he'd pick. He never buys anything.",
    item: { name: "Deal Dan", emoji: "🏷️", color: "#46a758", role: "Tracks prices and finds the best deal", sites: [], skills: [],
      instructions: "When I name something to buy, compare it on at least three shops (include the delivery cost, and check it's the same model and size). Watch out for fake discounts and grey-market sellers. Give me a small table: shop, price with delivery, delivery time, link, and say which one you'd pick and why. If I ask you to keep an eye on a price, set up a page watcher. Never buy anything.",
      task: "Find the best current deal on the thing I'm looking at." } },
  { type: "app", id: "focus-timer", version: "1.0.0", tags: ["focus", "pomodoro", "timer"],
    description: "A pomodoro timer: 25 minutes of focus and 5 of rest, with today's session count kept between restarts. Runs offline in its own sandboxed tab.",
    item: { name: "Focus Timer", description: "A 25/5 pomodoro timer that counts today's sessions.", html: POMODORO } },
  ...STUDY, ...CODE, ...GAMES, ...AGENTIC_APPS,
];

const feed = { title: "Ghost-Prime starter feed", updated: "2026-10-31", items: [] };
let bad = 0, cautions = 0;
const ids = new Set();
for (const { item, ...meta } of ITEMS) {
  if (ids.has(meta.id)) { bad++; console.error(`${item.name}: duplicate id ${meta.id}`); }
  ids.add(meta.id);
  if (meta.tags.length > 8 || meta.tags.some((t) => t.length > 24 || t !== t.toLowerCase())) { bad++; console.error(`${item.name}: tags must be at most 8, lowercase, 24 characters each`); }
  const code = encodeItem(meta.type, item);
  const report = checkCode(code);
  if (!starterOk(report)) { bad++; console.error(`${item.name}: ${report.verdict}\n  ${report.reasons.map((r) => `${r.level}: ${r.text} ${r.sample ?? ""}`).join("\n  ")}`); }
  if (report.verdict === "caution") cautions++;
  feed.items.push({ id: meta.id, type: meta.type, name: item.name, author: AUTHOR, description: meta.description, version: meta.version, tags: meta.tags, code });
}
if (bad) { console.error(`\n${bad} item(s) didn't pass the safety check; market/index.json not written.`); process.exit(1); }
fs.mkdirSync(path.join(root, "market"), { recursive: true });
fs.writeFileSync(path.join(root, "market", "index.json"), JSON.stringify(feed, null, 2) + "\n");
console.log(`Wrote market/index.json (${feed.items.length} items: ${feed.items.length - cautions} Safe, ${cautions} Caution for declared agent capabilities only).`);
