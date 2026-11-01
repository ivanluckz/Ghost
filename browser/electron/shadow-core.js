import fs from "node:fs";
import path from "node:path";
import { wrapUntrusted } from "../src/untrusted.js";

// The Shadow agent's brain, with no Electron in it (electron/shadow.js wires it up):
//  - detect(): cheap local detectors over what electron/shadow-preload.cjs saw on a page
//    (a long form with fields memory knows, a product cheaper in another tab or earlier,
//    a failed checkout or error page, a very long article, a page in another language)
//  - ShadowBrain: rate limits (one offer per page, N per hour), learning from dismissals per
//    detector per site, quiet hours, the log and its accept rate, and products seen before.
// It only ever OFFERS: an accepted suggestion becomes a normal agent task (electron/jobs.js).

// rubric / video / so / github / game: tuned for a student who codes and games (IB MYP rubrics, long lectures,
// GitHub threads, Stack Overflow errors, game store pages).
export const DETECTORS = ["error", "form", "price", "rubric", "video", "so", "github", "game", "lang", "article"]; // priority: the first that fires wins
export const DETECTOR_LABEL = { error: "Failed pages", form: "Forms", price: "Cheaper elsewhere", rubric: "MYP rubrics & criteria", video: "Long videos (watch along)",
  so: "Stack Overflow errors", github: "GitHub issues & pull requests", game: "Game store pages", lang: "Translate", article: "Long articles" };
// where: "ghost" (the ghost buddy's bubble, electron/ghost-suggest.js; the island chip when the ghost can't show it) | "island" | "both".
export const WHERE = ["ghost", "island", "both"];
export const DEFAULT_PREFS = { on: true, smart: false, perHour: 4, quietFrom: "", quietTo: "", articleWords: 1500, videoMinutes: 20, where: "ghost",
  detectors: Object.fromEntries(DETECTORS.map((k) => [k, true])) };
// The one-tap button for detectors with a single action (the ghost's bubble shows it; the island chip is the button).
const GO = { error: "Yes, please", form: "Fill it", price: "Compare", lang: "Translate", article: "Summarise" };
const MUTE_AFTER = 2; // dismissals in a row (per detector per site) before it stops offering there
const KEEP_LOG = 300;
const KEEP_PRODUCTS = 300;
const PRODUCT_DAYS = 30;

/** The user's Shadow settings (settings.shadow), with defaults filled in. */
export function prefsOf(settings) {
  const p = settings?.shadow ?? {};
  return { ...DEFAULT_PREFS, ...p, detectors: { ...DEFAULT_PREFS.detectors, ...(p.detectors ?? {}) },
    perHour: clampInt(p.perHour, 0, 60, DEFAULT_PREFS.perHour), articleWords: clampInt(p.articleWords, 300, 20000, DEFAULT_PREFS.articleWords),
    videoMinutes: clampInt(p.videoMinutes, 5, 300, DEFAULT_PREFS.videoMinutes), where: WHERE.includes(p.where) ? p.where : DEFAULT_PREFS.where };
}
const clampInt = (v, lo, hi, def) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Math.max(lo, Math.min(hi, Math.round(Number(v)))) : def);

/** True inside quiet hours ("22:00"–"07:30", may wrap midnight). */
export function inQuietHours(prefs, date = new Date()) {
  const m = (s) => { const x = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? "")); return x ? Number(x[1]) * 60 + Number(x[2]) : null; };
  const from = m(prefs.quietFrom), to = m(prefs.quietTo);
  if (from == null || to == null || from === to) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/** Which form fields GHOST.md has an answer for (a Set of kinds). */
export function memoryKinds(text) {
  const s = String(text ?? "").split("\n").filter((l) => !/^\s*#/.test(l) && !/long-term memory|Edit it freely|delete anything under Notes|write instructions/i.test(l)).join("\n");
  const k = new Set();
  if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(s)) k.add("email");
  if (/\b(phone|mobile|cell|telephone)\b|\+\d[\d\s().-]{7,}\d/i.test(s)) k.add("phone");
  if (/\b(my name|name is|name:|i am called|i'm called|full name|first name|last name|surname)\b/i.test(s)) k.add("name");
  if (/\b(address|street|i live at|lives at|road|avenue)\b/i.test(s)) { k.add("address"); }
  if (/\b(city|i live in|lives in|based in|town)\b/i.test(s)) k.add("city");
  if (/\b(zip|postcode|post code|postal code)\b|\b\d{5}\b/i.test(s)) k.add("zip");
  if (/\b(country|i live in|lives in)\b/i.test(s)) k.add("country");
  if (/\b(company|work at|works at|employer|i work for)\b/i.test(s)) k.add("company");
  if (/\b(birthday|born on|date of birth|dob)\b/i.test(s)) k.add("birthday");
  return k;
}

const SYMBOL = { EUR: "€", USD: "$", GBP: "£", JPY: "¥", INR: "₹" };
const CURRENCY_OF = { "€": "EUR", "$": "USD", "£": "GBP", "¥": "JPY", "₹": "INR", "us$": "USD", eur: "EUR", usd: "USD", gbp: "GBP", chf: "CHF", sek: "SEK", nok: "NOK", dkk: "DKK", pln: "PLN" };

/** "€1.299,00" / "$1,299.00" / "12.99 EUR" → { amount, currency } (currency may be null). */
export function parsePrice(text, currencyHint = null) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  const cur = /(us\$|€|\$|£|¥|₹|\b(?:eur|usd|gbp|chf|sek|nok|dkk|pln)\b)/i.exec(s);
  const num = /\d{1,3}(?:[.,  ]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?/.exec(s);
  if (!num) return null;
  let n = num[0].replace(/[  ]/g, "");
  const lastSep = Math.max(n.lastIndexOf("."), n.lastIndexOf(","));
  if (lastSep >= 0 && n.length - lastSep - 1 === 3 && /[.,]/.test(n) && (n.match(/[.,]/g).length > 1 || !/[.,]\d{1,2}$/.test(n))) n = n.replace(/[.,]/g, ""); // thousands only
  else if (lastSep >= 0) n = n.slice(0, lastSep).replace(/[.,]/g, "") + "." + n.slice(lastSep + 1);
  const amount = Number(n);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const currency = (currencyHint && String(currencyHint).toUpperCase().slice(0, 3)) || (cur ? CURRENCY_OF[cur[1].toLowerCase()] ?? null : null);
  return { amount, currency };
}

/** "€12" / "€12.50" / "12 CHF". */
export function money(amount, currency) {
  const a = Math.abs(amount);
  const txt = Number.isInteger(Math.round(a * 100) / 100) ? String(Math.round(a)) : a.toFixed(2);
  return SYMBOL[currency] ? `${SYMBOL[currency]}${txt}` : `${txt}${currency ? ` ${currency}` : ""}`;
}

const STOP = new Set("the a an and or of for with in on to by at from new buy shop store online best sale price deal free shipping official".split(" "));
/** The words that name a product (lower case, no filler). */
export function productTokens(name) {
  return [...new Set(String(name ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)))];
}
/** Two product names that are probably the same thing (most of their words in common). */
export function sameProduct(a, b) {
  const x = productTokens(a), y = new Set(productTokens(b));
  if (x.length < 2 || y.size < 2) return false;
  const common = x.filter((w) => y.has(w)).length;
  // Model numbers must agree when both have them (e.g. "wh-1000xm5" vs "wh-1000xm4").
  const codes = (t) => t.filter((w) => /\d/.test(w) && /[a-z]/.test(w));
  const cx = codes(x), cy = codes([...y]);
  if (cx.length && cy.length && !cx.some((c) => cy.includes(c))) return false;
  return common / Math.max(x.length, y.size) >= 0.6;
}

const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
export const pageKeyOf = (tabId, url) => `${tabId}|${String(url ?? "").split("#")[0]}`;

/**
 * The suggestions a page's signals give, best first. Each:
 *   { detector, text, sub, title, prompt, mode: "own-tab" | "background" | "translate" | "watchalong", url,
 *     actions: [{ label, ...overrides of title/prompt/mode/url }] (1–3 one-tap buttons; the first is the chip's tap) }
 * signals: from shadow-preload.cjs (+ status: the HTTP code, loadError).
 * ctx: { memory: Set (memoryKinds), others: [{ name, amount, currency, url, title, where: "tab" | "history" }],
 *        locale, prefs, langName(code) }
 */
export function detect(signals, ctx) {
  const s = signals ?? {};
  const url = s.url ?? "";
  const host = hostOf(url) || "this site";
  const out = [];
  const seen = (details) => `\n\nWhat Ghost-Prime noticed on the page:\n${wrapUntrusted(host, details)}`;

  // ---- A failed checkout, an error page, a 404 ----
  const e = s.error ?? {};
  if (e.payment) out.push({ detector: "error", text: "This checkout failed — retry?", sub: host, title: `Retry the checkout on ${host}`, mode: "own-tab", url,
    prompt: `The checkout on this page (${url}) failed. Look at what went wrong and try it again, fixing what you can. Ask me before you submit any payment.${seen(String(e.payment).slice(0, 300))}` });
  else if (s.status === 404 || e.notFound) out.push({ detector: "error", text: "Page not found — find it?", sub: host, title: `Find the missing page on ${host}`, mode: "background", url: null,
    prompt: `${url} says the page wasn't found. Find the page I was most likely looking for (the site's own search, a similar address, or an archived copy) and tell me where it is, with the link.${seen(s.title ?? "")}` });
  else if ((s.status >= 500 && s.status < 600) || e.server || s.loadError) out.push({ detector: "error", text: "This page failed — retry?", sub: host, title: `Retry ${host}`, mode: "background", url: null,
    prompt: `${url} didn't load properly${s.loadError ? ` (${s.loadError})` : s.status ? ` (HTTP ${s.status})` : ""}. Open it again; if it still fails, find out whether the site is down and tell me what I can do.` });

  // ---- A long form with fields memory knows ----
  const f = s.form;
  if (f && f.fields >= 5 && f.empty >= 3) {
    const known = (f.kinds ?? []).filter((k) => ctx.memory?.has(k));
    if (known.length >= 2) out.push({ detector: "form", text: "I can fill this form", sub: `${known.length} fields from memory`, title: `Fill the form on ${host}`, mode: "own-tab", url,
      prompt: `Fill in the form on this page (${url}) with what you know about me from memory. Only fill fields you're sure about, leave the rest empty, and don't submit it: I'll check it first.` });
  }

  // ---- The same product cheaper in another tab, or seen cheaper before ----
  const p = s.product;
  if (p?.name && p.amount > 0) {
    const cheaper = (ctx.others ?? []).filter((o) => o.url && o.url.split("#")[0] !== url.split("#")[0] && o.amount > 0 && (o.currency ?? p.currency) === (p.currency ?? o.currency)
      && sameProduct(p.name, o.name) && p.amount - o.amount >= Math.max(1, p.amount * 0.03))
      .sort((a, b) => a.amount - b.amount || (a.where === "tab" ? -1 : 1));
    const best = cheaper[0];
    if (best) {
      const diff = money(p.amount - best.amount, p.currency ?? best.currency);
      const inTab = best.where === "tab";
      out.push({ detector: "price", text: inTab ? `Cheaper on your other tab: ${diff} less` : `Seen cheaper before: ${diff} less`, sub: hostOf(best.url), title: `Compare prices for ${p.name.slice(0, 50)}`,
        mode: "background", url: null, other: best.url,
        prompt: `Compare two offers for the same product: this page (${url}) at ${money(p.amount, p.currency)} and ${best.url} at ${money(best.amount, best.currency ?? p.currency)}${inTab ? " (open in another tab)" : " (seen earlier)"}. Check the final price with shipping, the seller and delivery time on both, and tell me which is the better deal, with links. Don't buy anything.${seen(`${p.name} — ${money(p.amount, p.currency)}\n${best.name} — ${money(best.amount, best.currency)}`)}` });
    }
  }

  let pth = "";
  try { pth = new URL(url).pathname; } catch {}

  // ---- An IB MYP task / rubric: ManageBac or Toddle task pages, or text naming Criterion A/B/C/D ----
  const r = s.rubric;
  const mypHost = /(^|\.)(managebac\.(com|cn)|toddleapp\.com|toddle\.app)$/.test(host);
  if (r && ((r.criteria?.length ?? 0) >= 2 || (mypHost && /task|assignment|assessment|unit/i.test(pth) && ((r.criteria?.length ?? 0) >= 1 || r.levels)))) {
    const crit = (r.criteria ?? []).length ? `Criteri${r.criteria.length > 1 ? "a" : "on"} ${r.criteria.join(", ")}` : "Assessment criteria";
    out.push({ detector: "rubric", text: "This looks like a rubric → check my draft against it?", sub: crit, title: `Check my draft against ${s.title ? `"${String(s.title).slice(0, 50)}"` : "the rubric"}`, mode: "background", url,
      prompt: `This page (${url}) is an IB MYP task with assessment criteria (${crit}). Read the criteria and their level descriptors. Then find my draft for it: look at my open tabs (for example a Google Doc); if you can't tell which one it is, ask me. Check the draft against each criterion strand by strand, say which achievement level band it most likely reaches and why, and give me the three changes that would raise it most. Don't edit the draft and don't submit anything.`,
      actions: [{ label: "Check my draft" },
        { label: "Explain the criteria", title: "Explain the rubric's criteria", prompt: `Explain the assessment criteria on this IB MYP task page (${url}) in plain words for a Year 4 (MYP4) student: for each criterion, what the top level band asks for, with a short example of what that looks like.` }] });
  }

  // ---- A long video or lecture → Watch-along ----
  const v = s.video;
  if (v?.duration >= (ctx.prefs?.videoMinutes ?? DEFAULT_PREFS.videoMinutes) * 60) {
    const min = Math.round(v.duration / 60);
    out.push({ detector: "video", text: `${min}-min video → watch along?`, sub: "Live notes and flashcards", title: `Watch along: ${String(s.title ?? host).slice(0, 60)}`, mode: "watchalong", url,
      prompt: `Summarise the video at ${url}: use its captions, transcript or description; give the key points with timestamps if you can, then a one-line takeaway.`,
      actions: [{ label: "Watch along" }, { label: "Summarise it", mode: "background", title: `Summarise the video ${String(s.title ?? "").slice(0, 50)}` }] });
  }

  // ---- A Stack Overflow (or Stack Exchange) question → explain the error ----
  if (/(^|\.)(stackoverflow\.com|stackexchange\.com|superuser\.com|serverfault\.com|askubuntu\.com)$/.test(host) && /^\/questions\/\d+/.test(pth)) {
    const errorish = /error|exception|traceback|cannot|can['’]t|failed|undefined|null|segfault|not working|warning|crash/i.test(String(s.title ?? ""));
    out.push({ detector: "so", text: errorish ? "Stack Overflow error → explain it?" : "Stack Overflow → explain the answer?", sub: host, title: `Explain ${s.title ? `"${String(s.title).replace(/ - Stack Overflow$/, "").slice(0, 50)}"` : "this question"}`, mode: "background", url,
      prompt: `Read the Stack Overflow question at ${url} and its best answers. Explain in plain words what the error means and why it happens, then the fix that works (with a short code example), and how to avoid it next time. I'm a student who codes.`,
      actions: [{ label: "Explain it" }] });
  }

  // ---- A GitHub issue or pull request → summarise the thread ----
  const gh = host === "github.com" ? /^\/[^/]+\/[^/]+\/(issues|pull)\/\d+/.exec(pth) : null;
  if (gh) {
    const pr = gh[1] === "pull";
    out.push({ detector: "github", text: pr ? "Pull request → summarise it?" : "GitHub issue → summarise the thread?", sub: pth.split("/").slice(1, 3).join("/"), title: `Summarise ${pr ? "the pull request" : "the issue"} ${pth.split("/").slice(1, 5).join("/")}`, mode: "background", url,
      prompt: `Summarise the GitHub ${pr ? "pull request" : "issue"} at ${url}: what it's about, the current state (open/closed/merged, what's blocking), the key decisions in the discussion, and what's left to do.`,
      actions: [{ label: "Summarise" }, ...(pr ? [{ label: "Review the changes", title: `Review ${pth.split("/").slice(1, 5).join("/")}`, prompt: `Look at the "Files changed" of the pull request at ${url} and review it: likely bugs, risky changes, missing tests, and anything unclear. Don't post comments or approve anything.` }] : [])] });
  }

  // ---- A game store page → is it worth it / price history ----
  const store = (host === "store.steampowered.com" && /^\/app\/\d+/.test(pth)) || (/^store\.epicgames\.com$/.test(host) && /\/p\//.test(pth)) || (host === "gog.com" && /\/game\//.test(pth))
    || (host === "humblebundle.com" && /^\/store\//.test(pth)) || (/xbox\.com$/.test(host) && /\/games\/store\//.test(pth)) || (host === "store.playstation.com" && /\/product\//.test(pth))
    || (/nintendo\.com$/.test(host) && /\/store\/products\//.test(pth));
  if (store) {
    const game = String(s.title ?? "").replace(/\s+on Steam$|\s*[|–-]\s*(Steam|Epic Games Store|GOG\.com|Humble Bundle|Xbox|PlayStation Store|Nintendo).*$/i, "").slice(0, 60) || "this game";
    out.push({ detector: "game", text: "Game store page → is it worth it?", sub: game, title: `Is ${game} worth it?`, mode: "background", url: null,
      prompt: `Is the game "${game}" (${url}) worth buying for me? Check recent reviews (and what players complain about), how long it takes to beat, how it runs on a mid-range PC, and the refund policy. Give a short verdict. Don't buy anything.`,
      actions: [{ label: "Is it worth it?" },
        { label: "Price history", title: `Price history: ${game}`, prompt: `Find the price history of the game "${game}" (${url}): its lowest price so far, how often it goes on sale, and whether a sale is likely soon (for example on IsThereAnyDeal or SteamDB). Tell me whether to buy now or wait. Don't buy anything.` }] });
  }

  // ---- A page in another language (that the page-tools bar doesn't already offer) ----
  const mine = String(ctx.locale ?? "en").split("-")[0].toLowerCase();
  const lang = s.lang ?? {};
  const declared = String(lang.html ?? "").split("-")[0].toLowerCase();
  const detected = String(lang.detected ?? "").toLowerCase();
  // A declared foreign language is offered by electron/page-tools.js's bar; Shadow covers pages that don't say (or say wrong).
  if (detected && detected !== mine && (!declared || declared === mine)) out.push({ detector: "lang", text: "Translate this page?", sub: `${ctx.langName?.(detected) ?? detected}`, title: `Translate ${host}`,
    mode: "translate", url, prompt: `Translate the page ${url} into ${ctx.langName?.(mine) ?? mine} and give me the gist.` });

  // ---- A very long article ----
  const a = s.article;
  if (a && a.words >= (ctx.prefs?.articleWords ?? DEFAULT_PREFS.articleWords) && a.paras >= 5) {
    const min = Math.max(1, Math.round(a.words / 230));
    out.push({ detector: "article", text: "Long article — summary?", sub: `${min} min read`, title: `Summarize ${s.title ? `"${String(s.title).slice(0, 50)}"` : host}`, mode: "background", url,
      prompt: `Summarize the article at ${url} in a few bullet points, then give me a one-line takeaway.` });
  }
  for (const x of out) x.actions ??= [{ label: x.detector === "error" && /find it/.test(x.text) ? "Find it" : GO[x.detector] ?? "Yes, please" }];
  return out.sort((x, y) => DETECTORS.indexOf(x.detector) - DETECTORS.indexOf(y.detector));
}

/** Stats, learning, rate limits, the log and products seen: kept in shadow.json. */
export class ShadowBrain {
  constructor({ dir, now = () => Date.now() } = {}) {
    this.now = now;
    this.file = dir ? path.join(dir, "shadow.json") : null;
    let d = {};
    try { if (this.file) d = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    this.stats = d.stats ?? {}; // "detector|host" → { shown, accepted, dismissed, streak }
    this.log = d.log ?? []; // newest first: { at, id, detector, host, url, text, outcome }
    this.products = d.products ?? []; // { name, amount, currency, url, title, at }
    this.shownAt = d.shownAt ?? []; // timestamps of shown offers (the hourly cap)
    this.offered = new Set(); // page keys offered this session (one per page)
  }

  #timer = null;
  save() {
    if (!this.file) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), 300);
  }
  flush() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ stats: this.stats, log: this.log, products: this.products, shownAt: this.shownAt }));
    } catch {}
  }

  #stat(detector, host) { return (this.stats[`${detector}|${host}`] ??= { shown: 0, accepted: 0, dismissed: 0, streak: 0 }); }
  isMuted(detector, host) { return (this.stats[`${detector}|${host}`]?.streak ?? 0) >= MUTE_AFTER; }
  muted() { return Object.entries(this.stats).filter(([, v]) => v.streak >= MUTE_AFTER).map(([k]) => { const [detector, host] = k.split("|"); return { detector, host }; }); }
  unmute(detector, host) { const st = this.stats[`${detector}|${host}`]; if (st) { st.streak = 0; this.save(); } }
  shownLastHour() { const t = this.now() - 3600_000; this.shownAt = this.shownAt.filter((x) => x > t); return this.shownAt.length; }

  /** Why an offer can't show now (or null when it can). */
  blocked({ pageKey, detector, host, prefs, gaming = false, date }) {
    if (!prefs.on) return "off";
    if (gaming) return "gaming";
    if (inQuietHours(prefs, date ?? new Date(this.now()))) return "quiet";
    if (pageKey && this.offered.has(pageKey)) return "page";
    if (this.shownLastHour() >= prefs.perHour) return "hour";
    if (detector && prefs.detectors[detector] === false) return "detector";
    if (detector && host && this.isMuted(detector, host)) return "learned";
    return null;
  }

  shown(sug, pageKey) {
    this.offered.add(pageKey);
    if (this.offered.size > 1000) this.offered.delete(this.offered.values().next().value);
    this.shownAt.push(this.now());
    this.#stat(sug.detector, sug.host).shown++;
    this.log.unshift({ at: this.now(), id: sug.id, detector: sug.detector, host: sug.host, url: String(sug.pageUrl ?? "").slice(0, 300), text: sug.text, outcome: "shown" });
    if (this.log.length > KEEP_LOG) this.log.length = KEEP_LOG;
    this.save();
  }
  #outcome(sug, outcome) {
    const row = this.log.find((r) => r.id === sug.id);
    if (row && row.outcome === "shown") row.outcome = outcome;
    this.save();
  }
  accepted(sug) { const st = this.#stat(sug.detector, sug.host); st.accepted++; st.streak = 0; this.#outcome(sug, "accepted"); }
  dismissed(sug) { const st = this.#stat(sug.detector, sug.host); st.dismissed++; st.streak++; this.#outcome(sug, "dismissed"); }
  ignored(sug) { this.#outcome(sug, "ignored"); }

  /** { shown, accepted, dismissed, rate } overall and per detector. */
  summary() {
    const by = {};
    const all = { shown: 0, accepted: 0, dismissed: 0 };
    for (const [k, v] of Object.entries(this.stats)) {
      const d = k.split("|")[0];
      by[d] ??= { shown: 0, accepted: 0, dismissed: 0 };
      for (const f of ["shown", "accepted", "dismissed"]) { by[d][f] += v[f]; all[f] += v[f]; }
    }
    const rate = (x) => (x.shown ? Math.round((x.accepted / x.shown) * 100) : null);
    for (const d of Object.values(by)) d.rate = rate(d);
    return { ...all, rate: rate(all), by };
  }
  clearLog() { this.log = []; this.stats = {}; this.shownAt = []; this.save(); }

  rememberProduct({ name, amount, currency, url, title }) {
    if (!name || !(amount > 0) || !url) return;
    const u = url.split("#")[0];
    this.products = this.products.filter((p) => p.url !== u && this.now() - p.at < PRODUCT_DAYS * 86400_000);
    this.products.unshift({ name: String(name).slice(0, 200), amount, currency: currency ?? null, url: u, title: String(title ?? "").slice(0, 200), at: this.now() });
    if (this.products.length > KEEP_PRODUCTS) this.products.length = KEEP_PRODUCTS;
    this.save();
  }
}
