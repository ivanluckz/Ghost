import { app } from "electron";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { PAGE, cdpKeyEvents, clipboardIntent } from "./link-page.js";
import { FIRST, pictureOf } from "../src/page-picture.js";

/**
 * The link to the Ghost-Prime desktop app. The app runs a local bridge (127.0.0.1:8731) that its
 * Chrome extension long-polls for commands; this joins the same bridge as one more browser
 * device, so the app's agent can work in our tabs. Commands and results match the extension's
 * (extension/background.js), and the page-side code is the extension's own, copied into
 * link-page.js by scripts/sync-link-page.js.
 *
 * Connection settings come from GP_LINK_HOST / GP_LINK_PORT / GP_LINK_TOKEN, else from the file
 * the app writes on startup (linkFile()), else the app's defaults.
 *
 * Emits "status" ({ enabled, connected, error }) and "activity" (tabId) when the app acts on a tab.
 */
const DEVICE = { id: "ghost-prime-browser", kind: "browser", brand: "Ghost-Prime Browser", name: "Ghost-Prime Browser" };
const POLL_TIMEOUT = 35000; // the bridge holds /poll ~25s; past this the socket is dead
const NAV_WAIT_MS = 24000;
const READ_WAIT_MS = 22000;
const WAIT_CAP_MS = 24000;
const GUARD_TTL_MS = 3000;
const SNAP_KINDS = ["buttons", "links", "fields", "selects"];
const TAB_COMMANDS = new Set(["navigate", "goBack", "goForward", "reloadTab", "getPage", "getText", "screenshot", "click", "fill",
  "find", "hover", "clickAt", "scroll", "waitFor", "pressKey", "closeTab", "waitForNavigation"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, message) => Promise.race([p, sleep(ms).then(() => { throw new Error(message); })]);

/** Where the app leaves its bridge port and token for us (same folder on Linux and Windows). */
export function linkFile() {
  return path.join(app.getPath("appData"), "Ghost-Prime Link", "bridge.json");
}

function linkConfig() {
  let file = {};
  try { file = JSON.parse(fs.readFileSync(linkFile(), "utf8")); } catch {}
  const env = process.env;
  return {
    host: env.GP_LINK_HOST || file.host || "127.0.0.1",
    port: Number(env.GP_LINK_PORT || file.port) || 8731,
    token: env.GP_LINK_TOKEN || file.token || "ghost-local",
  };
}

// The app treats tab ids as numbers (browser_use_tab); ours are "t12".
const numId = (id) => Number(String(id).slice(1));
const runIn = (frame, name, arg) => frame.executeJavaScript(`(${PAGE[name]})(${arg === undefined ? "" : JSON.stringify(arg)})`, true);

// Every frame of a tab: [{ frame, frameId, result }], frameId 0 for the top document. Frames
// that refuse (detached, crashed) are left out, like chrome.scripting does.
async function inAllFrames(wc, name, arg) {
  const main = wc.mainFrame;
  const out = await Promise.all(main.framesInSubtree.map((frame) =>
    runIn(frame, name, arg).then((result) => ({ frame, frameId: frame === main ? 0 : frame.frameTreeNodeId, result }), () => null)));
  return out.filter(Boolean);
}

// Probe every frame, then act in one: the top document if it matched, else the first that did.
async function inOneFrame(wc, name, args) {
  const frames = await inAllFrames(wc, name, { ...args, probe: true });
  const hits = frames.filter((f) => f.result?.ok);
  if (!hits.length) return { frames, result: null };
  const hit = hits.find((f) => f.frameId === 0) || hits[0];
  return { frames, result: await runIn(hit.frame, name, args) };
}

// Resolves true once the tab stops loading, false if `timeout` passes first.
function waitComplete(wc, timeout = NAV_WAIT_MS) {
  return new Promise((resolve) => {
    if (wc.isDestroyed()) return resolve(false);
    let idle = null;
    const done = (ok) => {
      clearTimeout(to);
      clearTimeout(idle);
      if (!wc.isDestroyed()) { wc.off("did-stop-loading", onStop); wc.off("destroyed", onGone); }
      resolve(ok);
    };
    const onStop = () => done(true);
    const onGone = () => done(false);
    const to = setTimeout(() => done(false), timeout);
    wc.on("did-stop-loading", onStop);
    wc.once("destroyed", onGone);
    // Nothing loading (an aborted navigation, a download): don't wait out the whole timeout.
    const check = () => { if (!wc.isLoading()) done(true); else idle = setTimeout(check, 300); };
    idle = setTimeout(check, 300);
  });
}

// Same rules as the extension: the app sends its per-site policy with each command.
function hostMatches(host, pattern) {
  if (!host || !pattern) return false;
  host = host.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
  let p = String(pattern).toLowerCase().trim().replace(/\.+$/, "").replace(/^www\./, "");
  if (p.startsWith("*.")) p = p.slice(2);
  return !!p && (host === p || host.endsWith("." + p));
}
// The browser's own pages (ghost://: settings, connectors, the vault…) and local files are off limits
// to the desktop app, as they are to the browser's own agent (src/tools.js OWN_PAGE_REFUSAL): its agent
// works on web pages. Only http(s) and about:blank can be opened through the link.
const WEB_URL = /^(https?:|about:blank$)/i;
export const OFF_LIMITS = "That's one of Ghost-Prime Browser's own pages or a local file: the desktop app can't open or work in it. Use a web page (http or https).";
export const linkMayOpen = (url) => WEB_URL.test(String(url ?? "").trim());
const NEW_TAB_OK = new Set(["reloadTab", "getPage", "getText", "screenshot", "find", "waitFor", "waitForNavigation", "scroll"]); // reading only
// The new-tab page's URL carries a key that unlocks its data routes (electron/newtab-data.js): never handed out.
const hideKeys = (out) => { try { return JSON.parse(JSON.stringify(out).replace(/(newtab\.html[^"\s]*?[?&]k=)[0-9a-f-]+/gi, "$1…")); } catch { return out; } };
export const linkMayActOn = (url) => !/^(ghost|file|chrome|devtools|view-source):/i.test(String(url ?? ""));
function siteCheck(policy, url) {
  if (!policy || !url) return { ok: true };
  let host;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: true };
    host = u.hostname;
  } catch { return { ok: true }; }
  if ((policy.block || []).some((p) => hostMatches(host, p))) {
    return { ok: false, reason: `${host} is on Ghost-Prime's blocked-sites list. Remove it in the app (Settings → Site access) to act here.` };
  }
  if (policy.mode === "strict" && !(policy.allow || []).some((p) => hostMatches(host, p))) {
    return { ok: false, reason: `Site access is in strict mode and ${host} isn't on the allow-list. Add it in the app (Settings → Site access) to act here.` };
  }
  return { ok: true };
}

// Runs fn with a CDP sender on the tab's debugger, attaching only for the call. Throws if the
// debugger is taken (page DevTools open), and callers fall back to page scripts.
async function withDebugger(wc, fn) {
  const d = wc.debugger;
  const attach = !d.isAttached();
  if (attach) {
    try { d.attach("1.3"); } catch (err) { throw Object.assign(err, { attachFailed: true }); }
  }
  try { return await fn((method, params) => d.sendCommand(method, params)); }
  finally { if (attach) try { d.detach(); } catch {} }
}

export class GhostLink extends EventEmitter {
  enabled = false;
  connected = false;
  error = null;
  ownTab = null; // the tab the app works in when it doesn't name one
  #abort = null;
  #looping = false;
  #events = new Map(); // tab id -> events for the next result (popups, downloads)
  #lastNav = new Map(); // tab id -> when its last navigation started
  #dialogs = "accept";

  constructor({ tabs, downloads }) {
    super();
    this.tabs = tabs;
    // A popup from the app's tab, opened in front, becomes its tab (OAuth windows and the like).
    tabs.on("popup", (newId, openerId) => {
      if (openerId !== this.ownTab || tabs.activeId !== newId) return;
      this.ownTab = newId;
      this.#note(newId, { kind: "popup", url: tabs.tabs.get(newId)?.wc.getURL() ?? "", title: "" });
    });
    downloads.on("done", (d) => {
      if (!this.ownTab) return;
      this.#note(this.ownTab, d.state === "completed" ? { kind: "download", path: d.file, url: d.url } : { kind: "download", url: d.url, error: d.state });
    });
  }

  #note(tabId, ev) {
    const list = this.#events.get(tabId) ?? [];
    list.push(ev);
    this.#events.set(tabId, list.slice(-20));
  }

  #setStatus(connected, error = null) {
    if (connected === this.connected && error === this.error) return;
    this.connected = connected;
    this.error = error;
    this.emit("status", { enabled: this.enabled, connected, error });
  }

  #url(p) {
    const { host, port, token } = linkConfig();
    return `http://${host.includes(":") ? `[${host}]` : host}:${port}${p}?token=${encodeURIComponent(token)}`;
  }

  start() {
    if (this.enabled) return;
    this.enabled = true;
    this.emit("status", { enabled: true, connected: this.connected, error: this.error });
    this.#loop();
  }

  stop() {
    this.enabled = false;
    this.#abort?.abort();
    this.#setStatus(false);
    this.emit("status", { enabled: false, connected: false, error: null });
  }

  async #loop() {
    if (this.#looping) return;
    this.#looping = true;
    try {
      while (this.enabled) {
        try {
          await this.#pollOnce();
          this.#setStatus(true);
        } catch (err) {
          if (!this.enabled) break;
          // A 403 means the app is up but our token is wrong; anything else, it isn't running.
          this.#setStatus(false, err.status === 403 ? "token" : null);
          await sleep(2000);
        }
      }
    } finally {
      this.#looping = false;
    }
  }

  async #pollOnce() {
    this.#abort = new AbortController();
    const to = setTimeout(() => this.#abort.abort(), POLL_TIMEOUT);
    const ident = Object.entries(DEVICE).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join("");
    let r;
    try { r = await fetch(this.#url("/poll") + ident, { signal: this.#abort.signal }); }
    finally { clearTimeout(to); }
    if (!r.ok) throw Object.assign(new Error(`poll ${r.status}`), { status: r.status });
    const job = await r.json();
    if (!job?.cmd) return sleep(250); // an empty hold ended early; never tight-loop
    let result;
    try {
      result = { id: job.id, ok: true, data: await withTimeout(this.run(job.cmd, job.args || {}), this.#budget(job.cmd, job.args || {}),
        `Ghost-Prime Browser took too long on "${job.cmd}".`) };
    } catch (err) {
      result = { id: job.id, ok: false, error: String(err?.message || err) };
    }
    if (job.id === "fire") return; // fire-and-forget (the extension's live reload)
    await fetch(this.#url("/result"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(result) });
  }

  // Stays under the app's own timeout for each command (app/src/main/tools/browser.js), so it
  // gets our error rather than a generic "did not respond".
  #budget(cmd, args) {
    if (cmd === "readPages") return 55000;
    if (cmd === "waitFor" || cmd === "waitForNavigation") return Math.min(Number(args.timeoutMs) || 10000, WAIT_CAP_MS) + 4000;
    if (["navigate", "goBack", "goForward", "reloadTab", "pressKey"].includes(cmd)) return 30000;
    if (cmd === "listTabs" || cmd === "closeTab") return 12000;
    return 22000;
  }

  /**
   * The app's chat, for the sidebar's "Ghost-Prime PC app" mode: { seq, messages: [{ role, content }],
   * mirroring }. Long-polls: the app answers when something newer than `since` exists, or after ~25s.
   */
  async chat(since, signal) {
    const r = await fetch(`${this.#url("/chat")}&since=${encodeURIComponent(since)}`, { signal });
    if (!r.ok) throw Object.assign(new Error(`chat ${r.status}`), { status: r.status });
    return r.json();
  }

  /** Sends a task up to the app, which runs it in its own chat. */
  async sendTask(prompt) {
    const r = await fetch(this.#url("/task"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt }) });
    if (!r.ok) throw new Error(r.status === 403 ? "The Ghost-Prime app refused the link token." : `The Ghost-Prime app answered ${r.status}.`);
  }

  // Which tab a command acts on: a pinned tab id, the tab you're looking at (target "active"),
  // or the app's own tab, opened in front the first time so you can watch it work.
  #tab(args) {
    const all = this.tabs.tabs;
    if (args.tabId != null) {
      const t = all.get(`t${Number(args.tabId)}`);
      if (t) return t;
      // Closed meanwhile. The tab you're looking at is no substitute: the next click would land in whatever you have open there.
      if (args.target === "active") throw new Error("The tab this was working in was closed, so nothing was done. Ask the user how to go on, or list the open tabs and choose one.");
    }
    if (args.target === "active" && this.tabs.active) return this.tabs.active;
    // No URL: an initial about:blank load would race the app's first navigate.
    if (!all.has(this.ownTab)) this.ownTab = this.tabs.create(null);
    else if (args.focus && this.tabs.activeId !== this.ownTab) this.tabs.activate(this.ownTab);
    const tab = all.get(this.ownTab);
    if (!tab.linkWatched) {
      tab.linkWatched = true;
      tab.wc.on("did-start-loading", () => this.#lastNav.set(tab.id, Date.now()));
    }
    return tab;
  }

  async #collectEvents(tab) {
    const events = [];
    for (const f of await inAllFrames(tab.wc, "drainDialogsInPage")) events.push(...(f.result || []));
    events.push(...(this.#events.get(tab.id) ?? []));
    this.#events.delete(tab.id);
    return events;
  }

  async #snapshot(wc, limit) {
    const cap = Math.min(Number(limit) || 40, 60);
    const frames = await inAllFrames(wc, "pageSnapshotInPage", cap);
    const top = frames.find((f) => f.frameId === 0) || frames[0];
    const main = { ...(top?.result || {}) };
    for (const f of frames) {
      if (f === top || !f.result) continue;
      const off = f.result.offset;
      for (const k of SNAP_KINDS) {
        const items = (f.result[k] || []).map((it) => ({ ...it,
          rect: off && it.rect ? { x: it.rect.x + off.x, y: it.rect.y + off.y, w: it.rect.w, h: it.rect.h } : null }));
        main[k] = [...(main[k] || []), ...items];
      }
    }
    let n = 1;
    for (const k of SNAP_KINDS) {
      main[k] = (main[k] || []).slice(0, cap);
      for (const it of main[k]) {
        it.ref = n++;
        if (it.refAttr) it.refSelector = `[data-ghost-ref="${it.refAttr}"]`;
      }
    }
    delete main.offset;
    return main;
  }

  #marks(snap) {
    const vw = snap.viewport?.w || 0;
    const vh = snap.viewport?.h || 0;
    const out = [];
    for (const k of SNAP_KINDS) {
      for (const it of snap[k] || []) {
        const r = it.rect;
        if (!r || it.ref == null) continue;
        if (r.x + r.w < 0 || r.y + r.h < 0 || (vw && r.x > vw) || (vh && r.y > vh)) continue;
        const x = Math.max(0, r.x);
        const y = Math.max(0, r.y);
        const w = (vw ? Math.min(r.x + r.w, vw) : r.x + r.w) - x;
        const h = (vh ? Math.min(r.y + r.h, vh) : r.y + r.h) - y;
        if (w > 2 && h > 2) out.push({ ref: it.ref, label: it.label || it.href || "", x, y, w, h });
      }
    }
    return out;
  }

  // PNG (base64), and what has to be said about it. The visible tab is captured directly; a background tab or a
  // full page goes over CDP; if that fails, the tab is brought forward and captured.
  async #capture(tab, fullPage) {
    const wc = tab.wc;
    const direct = async () => {
      const img = await wc.capturePage().catch(() => null);
      return img && !img.isEmpty() ? img.toPNG().toString("base64") : null;
    };
    if (!fullPage && this.tabs.activeId === tab.id) {
      const shot = await direct();
      if (shot) return { base64: shot };
    }
    try {
      let whole;
      const shot = await withTimeout(withDebugger(wc, async (send) => {
        if (!fullPage) return send("Page.captureScreenshot", { format: "png" });
        whole = pictureOf(await send("Page.getLayoutMetrics"));
        const take = (clip) => send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip });
        await take(FIRST);
        return take(whole.clip);
      }), 6000, "capture timed out");
      if (shot?.data) return { base64: shot.data, note: whole?.note };
    } catch {}
    this.tabs.activate(tab.id);
    await sleep(250);
    const shot = await direct();
    if (!shot) throw new Error("Couldn't capture the tab.");
    return { base64: shot, note: fullPage ? "Only what is on the screen could be photographed, not the whole page." : undefined };
  }

  async #readOne(url, keepOpen) {
    let id;
    try {
      id = this.tabs.create(url, { activate: false });
      const wc = this.tabs.tabs.get(id).wc;
      await waitComplete(wc, READ_WAIT_MS);
      await sleep(400); // late-rendered content
      const r = await runIn(wc.mainFrame, "getTextInPage");
      return { url: r?.url || url, title: r?.title || "", text: r?.text || "" };
    } catch (err) {
      return { url, title: "", text: "", error: String(err?.message || err) };
    } finally {
      if (id && !keepOpen) this.tabs.close(id);
    }
  }

  async run(cmd, args) { return hideKeys(await this.#run(cmd, args)); }

  async #run(cmd, args) {
    if (typeof args.dialogs === "string") this.#dialogs = args.dialogs.toLowerCase() === "dismiss" ? "dismiss" : "accept";
    if (cmd === "reload") return { ok: true }; // the extension's live reload: nothing to reload here
    if (cmd === "readPages") {
      const urls = (args.urls || []).slice(0, 8);
      return { pages: await Promise.all(urls.map((u) => {
        if (!linkMayOpen(u)) return { url: u, title: "", text: "", error: OFF_LIMITS };
        const g = siteCheck(args.policy, u);
        return g.ok ? this.#readOne(u, args.keepOpen !== false) : { url: u, title: "", text: "", error: g.reason };
      })) };
    }
    if (cmd === "listTabs") {
      return { tabs: this.tabs.list().map((t) => ({ tabId: numId(t.id), windowId: 1, url: t.url, title: t.title, active: t.active,
        audible: !!t.audible, muted: !!t.muted, focusedWindow: true })) };
    }

    if (!TAB_COMMANDS.has(cmd)) throw new Error(`unknown command "${cmd}"`);
    const tab = this.#tab(args);
    const wc = tab.wc;
    if (cmd === "navigate" && !linkMayOpen(args.url)) throw new Error(OFF_LIMITS);
    // The new-tab page is a local file too: the link may open a page from it and read it, but not type or
    // click there (its search box and Ask send text to the browser's own agent and open any scheme).
    const newTab = String(this.tabs.newTabUrl ?? "").split(/[?#]/)[0];
    const here = wc.getURL();
    const onNewTab = !!newTab && here.startsWith(newTab);
    if (!["navigate", "goBack", "goForward", "closeTab"].includes(cmd) && !linkMayActOn(here) && !(onNewTab && NEW_TAB_OK.has(cmd))) throw new Error(OFF_LIMITS);
    this.emit("activity", tab.id);
    if (cmd !== "goBack" && cmd !== "goForward" && cmd !== "closeTab") {
      const gate = siteCheck(args.policy, cmd === "navigate" ? args.url : wc.getURL());
      if (!gate.ok) throw new Error(gate.reason);
    }
    // Anything that can open alert()/confirm()/prompt() gets the auto-answering guard first, so a
    // dialog never blocks the tab while the app waits.
    if (["click", "fill", "clickAt", "pressKey", "hover"].includes(cmd)) {
      await inAllFrames(wc, "installDialogGuardInPage", { accept: this.#dialogs !== "dismiss", ttlMs: GUARD_TTL_MS });
    }
    const page = () => ({ url: wc.getURL(), title: wc.getTitle() });

    switch (cmd) {
      case "navigate": {
        let failed = null;
        const loaded = wc.loadURL(args.url).then(() => true, (err) => {
          // ERR_ABORTED: replaced by a redirect or turned into a download, which is fine.
          if (err.code !== "ERR_ABORTED") failed = err.code || err.message;
          return waitComplete(wc);
        });
        const complete = await Promise.race([loaded, sleep(NAV_WAIT_MS).then(() => false)]);
        if (failed) throw new Error(`Couldn't open ${args.url} (${failed}).`);
        const out = { ...page(), events: await this.#collectEvents(tab) };
        if (!complete) out.partial = true;
        return out;
      }
      case "goBack":
      case "goForward": {
        const back = cmd === "goBack";
        const h = wc.navigationHistory;
        if (!(back ? h.canGoBack() : h.canGoForward())) throw new Error(`Can't go ${back ? "back" : "forward"} — no ${back ? "previous" : "next"} page in this tab's history.`);
        back ? h.goBack() : h.goForward();
        await waitComplete(wc);
        return { ...page(), events: await this.#collectEvents(tab) };
      }
      case "reloadTab":
        wc.reload();
        await sleep(100);
        await waitComplete(wc);
        return { ...page(), events: await this.#collectEvents(tab) };
      case "getPage":
        return this.#snapshot(wc, args.limit || 40);
      case "getText": {
        const offset = Math.max(0, Number(args.offset) || 0);
        const limit = Math.min(Number(args.limit) || 20000, 50000);
        const frames = await inAllFrames(wc, "getTextInPage", offset + limit);
        const main = (frames.find((f) => f.frameId === 0) || frames[0] || {}).result || {};
        const subs = frames.filter((f) => f.frameId !== 0 && f.result?.text && f.result.text.trim().length > 40).map((f) => f.result.text);
        const full = [main.text || "", ...subs].filter(Boolean).join("\n\n--- (frame) ---\n\n");
        const text = full.slice(offset, offset + limit);
        const nextOffset = offset + text.length < full.length ? offset + text.length : null;
        return { url: main.url || wc.getURL(), title: main.title || "", text, offset, nextOffset, totalChars: full.length };
      }
      case "screenshot": {
        const annotate = !!args.annotate;
        let marks = null;
        let refs = null;
        if (annotate) {
          const snap = await this.#snapshot(wc, 60);
          marks = this.#marks(snap);
          refs = SNAP_KINDS.flatMap((k) => (snap[k] || []).map((it) => ({ ref: it.ref, label: it.label || it.href || "", selector: it.refSelector || it.selector || "", kind: k })));
          await runIn(wc.mainFrame, "drawMarksInPage", marks).catch(() => {});
        }
        let shot;
        try { shot = await this.#capture(tab, !!args.fullPage && !annotate); }
        finally { if (annotate) await runIn(wc.mainFrame, "removeMarksInPage").catch(() => {}); }
        const out = { ...shot, url: wc.getURL() };
        if (annotate) {
          out.marks = marks.map((m) => ({ ref: m.ref, label: m.label }));
          out.refs = refs;
        }
        return out;
      }
      case "click": {
        const { frames, result } = await inOneFrame(wc, "clickInPage", args);
        if (result?.ok) return { ok: true, url: wc.getURL(), events: await this.#collectEvents(tab) };
        if (frames.some((f) => f.result?.invalid)) {
          throw new Error(`Invalid CSS selector ${JSON.stringify(args.selector)}. Use a standard CSS selector, or click by visible text with { text: "..." }.`);
        }
        const clickables = [...new Set(frames.flatMap((f) => f.result?.clickables || []))].slice(0, 25);
        const what = args.text ? `text "${args.text}"` : `selector ${JSON.stringify(args.selector)}`;
        const list = clickables.length ? ` Visible clickable elements: ${clickables.map((c) => `"${c}"`).join(", ")}.` : "";
        throw new Error(`Couldn't click ${what} — not found on the page.${list} Retry with the exact visible text of the element you want.`);
      }
      case "fill": {
        const { frames, result } = await inOneFrame(wc, "fillInPage", args);
        if (result?.ok) return { ok: true, url: wc.getURL(), events: await this.#collectEvents(tab) };
        const opts = [...new Set(frames.flatMap((f) => f.result?.options || []))];
        if (opts.length) throw new Error(`Couldn't match "${args.value}" to a dropdown option. Choose one of: ${opts.map((o) => `"${o}"`).join(", ")}.`);
        throw new Error(`Couldn't find a field for ${args.label ? `label "${args.label}"` : `selector ${JSON.stringify(args.selector)}`}.`);
      }
      case "find": {
        const needle = String(args.needle ?? "").trim();
        if (!needle) throw new Error('browser_find needs the "text" to look for');
        const r = await runIn(wc.mainFrame, "findInPage", { needle, max: Math.min(Number(args.max) || 5, 20) });
        return { ...(r || { count: 0, matches: [], scrolled: false }), url: wc.getURL() };
      }
      case "hover": {
        const frames = await inAllFrames(wc, "locateInPage", { selector: args.selector, text: args.text });
        if (frames.some((f) => f.result?.invalid)) throw new Error(`Invalid CSS selector ${JSON.stringify(args.selector)}. Use a standard CSS selector, or hover by visible text with { text: "..." }.`);
        const hit = frames.find((f) => f.result?.ok);
        if (!hit) {
          const what = args.text ? `text "${args.text}"` : `selector ${JSON.stringify(args.selector)}`;
          throw new Error(`Couldn't hover ${what} — not found on the page. Call browser_get_page and use the element's { ref: N } or exact visible text.`);
        }
        const { x, y } = hit.result;
        let moved = false;
        if (hit.frameId === 0) {
          try {
            await withDebugger(wc, (send) => send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(x), y: Math.round(y) }));
            moved = true;
          } catch {}
        }
        if (!moved) {
          await hit.frame.executeJavaScript(`(({ x, y }) => {
            const el = document.elementFromPoint(x, y);
            if (!el) return false;
            for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter", "mousemove"])
              el.dispatchEvent(new MouseEvent(type, { bubbles: type !== "mouseenter" && type !== "pointerenter", clientX: x, clientY: y }));
            return true;
          })(${JSON.stringify({ x, y })})`).catch(() => {});
        }
        return { ok: true, url: wc.getURL(), events: await this.#collectEvents(tab) };
      }
      case "clickAt": {
        const r = await runIn(wc.mainFrame, "clickAtInPage", args);
        if (r?.ok) return { ok: true, url: wc.getURL(), events: await this.#collectEvents(tab) };
        throw new Error("no clickable element at that point");
      }
      case "scroll":
        return (await runIn(wc.mainFrame, "scrollInPage", args)) || { ok: true };
      case "waitFor": {
        const timeoutMs = Math.min(Number(args.timeoutMs) || 10000, WAIT_CAP_MS);
        const r = await runIn(wc.mainFrame, "waitInPage", { selector: args.selector, text: args.text, timeoutMs });
        if (r?.invalid) throw new Error(`Invalid CSS selector ${JSON.stringify(args.selector)}.`);
        if (r?.ok) return { ok: true, url: wc.getURL() };
        throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${args.selector ? `selector ${JSON.stringify(args.selector)}` : `text "${args.text}"`} to appear.`);
      }
      case "pressKey":
        return { ok: true, url: wc.getURL(), copied: await this.#pressKey(wc, args), events: await this.#collectEvents(tab) };
      case "closeTab": {
        if (this.tabs.tabs.size > 1) {
          this.tabs.close(tab.id);
          return { ok: true, url: this.tabs.active?.wc.getURL() ?? "", closedTabId: numId(tab.id) };
        }
        await wc.loadURL("about:blank").catch(() => {});
        return { ok: true, url: "about:blank", replaced: true };
      }
      case "waitForNavigation": {
        const total = Math.min(Number(args.timeoutMs) || 30000, WAIT_CAP_MS);
        const t0 = Date.now();
        const before = wc.getURL();
        let started = wc.isLoading() || t0 - (this.#lastNav.get(tab.id) || 0) < 3000;
        if (!started) {
          // Give a navigation up to ~8s to start before deciding nothing is coming.
          started = await new Promise((resolve) => {
            const on = () => { clearTimeout(to); resolve(true); };
            const to = setTimeout(() => { wc.off("did-start-loading", on); resolve(false); }, Math.min(total, 8000));
            wc.once("did-start-loading", on);
          });
        }
        if (started) await waitComplete(wc, Math.max(1000, total - (Date.now() - t0)));
        return { ok: true, ...page(), navigated: started || wc.getURL() !== before, waitedMs: Date.now() - t0 };
      }
      default:
        throw new Error(`unknown command "${cmd}"`);
    }
  }

  // Real keyboard input over CDP (works in canvas editors like Google Docs), with copy/paste
  // through the selection and the app's clipboard text. Falls back to page scripts when the
  // debugger is unavailable. Returns the copied text, if any.
  async #pressKey(wc, args) {
    const keys = args.keys == null ? [] : Array.isArray(args.keys) ? args.keys : [args.keys];
    const ops = [];
    if (args.text != null && String(args.text) !== "") ops.push({ kind: "insert", text: String(args.text) });
    for (const combo of keys) {
      const intent = clipboardIntent(combo);
      if (intent === "paste") ops.push({ kind: "insert", text: String(args.clipboardText || "") });
      else if (intent) ops.push({ kind: intent });
      else ops.push({ kind: "key", combo });
    }
    const selection = () => runIn(wc.mainFrame, "getSelectionInPage").then((s) => s || "", () => "");
    let copied = null;
    const runOps = async (send) => {
      for (const op of ops) {
        if (op.kind === "insert") { if (op.text) await send("Input.insertText", { text: op.text }); }
        else if (op.kind === "key") {
          for (const ev of cdpKeyEvents(op.combo) || []) await send("Input.dispatchKeyEvent", ev);
          await sleep(15);
        } else {
          copied = await selection();
          if (op.kind === "cut") for (const ev of cdpKeyEvents("Backspace")) await send("Input.dispatchKeyEvent", ev);
        }
      }
    };
    if (!ops.some((o) => o.kind !== "copy")) { await runOps(null); return copied; }
    try {
      await withDebugger(wc, runOps);
      return copied;
    } catch (err) {
      if (!err.attachFailed) throw err;
      const r = await runIn(wc.mainFrame, "typeInPage", { text: args.text, keys: args.keys, clipboardText: args.clipboardText });
      return r?.copied ?? null;
    }
  }
}
