import { chromium } from "playwright";
import path from "node:path";
import fs from "node:fs";
import { FIRST, pictureOf } from "./page-picture.js";

// Labels every visible interactive element with a data-agent-ref attribute and
// returns a compact description of each, so the agent can target them by ref.
const SNAPSHOT_SCRIPT = () => {
  const SELECTOR = [
    "a[href]", "button", "input", "textarea", "select", "summary", "label",
    "[contenteditable='true']", "[onclick]", "[tabindex]:not([tabindex='-1'])",
    "[role=button]", "[role=link]", "[role=checkbox]", "[role=radio]", "[role=tab]",
    "[role=menuitem]", "[role=option]", "[role=switch]", "[role=combobox]",
    "[role=textbox]", "[role=searchbox]", "[role=slider]", "[role=treeitem]",
  ].join(",");

  document.querySelectorAll("[data-agent-ref]").forEach((el) => el.removeAttribute("data-agent-ref"));

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0;
  };
  const clean = (t, n = 80) => (t || "").replace(/\s+/g, " ").trim().slice(0, n);

  const out = [];
  let i = 0;
  for (const el of document.querySelectorAll(SELECTOR)) {
    if (!visible(el)) continue;
    const ref = `e${++i}`;
    el.setAttribute("data-agent-ref", ref);
    const r = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute("role") || (tag === "input" ? `input[${el.type}]` : tag);
    const name = clean(
      el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("alt") ||
      el.getAttribute("placeholder") || el.innerText || el.getAttribute("name") || el.id,
    );
    const bits = [`[${ref}] ${role}`];
    if (name) bits.push(`"${name}"`);
    // A password's value never goes to the model, only whether the field is filled.
    if (el.type === "password") { if (el.value) bits.push("filled"); }
    else if ("value" in el && el.value && tag !== "button") bits.push(`value=${JSON.stringify(String(el.value).slice(0, 60))}`); // exact: double spaces and line breaks show as typed
    if (el.checked) bits.push("checked");
    if (el.disabled) bits.push("disabled");
    // Ghost-Prime's own links carry a per-launch token (t=) or key (k=): removed before the link is cut short.
    if (tag === "a") { const h = String(el.getAttribute("href") ?? ""); bits.push(`-> ${clean(/^(ghost|file):/i.test(h) ? h.replace(/([?&]|&amp;)(t|k)=[0-9a-f-]+/gi, "$1$2=…") : h, 100)}`); } // web links (a video's &t=42) stay as they are
    const inView = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    bits.push(inView ? `@(${Math.round(r.x + r.width / 2)},${Math.round(r.y + r.height / 2)})` : "(offscreen)");
    out.push(bits.join(" "));
    if (i >= 400) { out.push("… truncated at 400 elements; scroll or use get_text"); break; }
  }
  return {
    url: location.href,
    title: document.title,
    scroll: `${Math.round(scrollY)}/${Math.max(0, document.documentElement.scrollHeight - innerHeight)}`,
    viewport: `${innerWidth}x${innerHeight}`,
    elements: out,
  };
};

export class BrowserSession {
  constructor({ headless = false, channel, profileDir = ".browser-profile", downloadsDir = "downloads" } = {}) {
    this.headless = headless;
    this.channel = channel;
    this.profileDir = path.resolve(profileDir);
    this.downloadsDir = path.resolve(downloadsDir);
    this.context = null;
    this.page = null;
    this.events = []; // dialogs, downloads, popups the agent should hear about
    this.tabs = null; // set in attach mode: the host app owns the tabs
    this.tabPages = new Map(); // tab id -> Playwright Page (attach mode)
    // Whether to auto-accept JS dialogs right now. A host app turns this off while
    // the user is browsing, so their own dialogs reach them.
    this.handleDialogs = () => true;
  }

  /**
   * Attaches to a browser that a host app (Electron) controls, over CDP. The host
   * marks each tab's page with window.__claudeTabId; `tabs.activeId()` says which
   * tab the agent should act on. The host reports downloads/new tabs via `events`.
   */
  static async attach({ cdpUrl, tabs }) {
    const s = new BrowserSession();
    s.tabs = tabs;
    // Attaching walks every target (tabs, the browser's own views, workers) one by one; on a busy, low-memory machine
    // each can take a second, so allow 90 s, and try once more after a timeout before giving up.
    try { s.cdp = await chromium.connectOverCDP(cdpUrl, { timeout: 90_000 }); }
    catch (err) {
      if (!/timeout/i.test(err?.message ?? "")) throw err;
      console.warn("[browser] attaching over CDP timed out; trying once more");
      s.cdp = await chromium.connectOverCDP(cdpUrl, { timeout: 90_000 });
    }
    s.context = s.cdp.contexts()[0];
    for (const ctx of s.cdp.contexts()) {
      ctx.on("page", (p) => s.#watch(p));
      for (const p of ctx.pages()) s.#watch(p);
    }
    return s;
  }

  /**
   * Another session on the same connection, acting on a different set of tabs: a background
   * job's tab instead of the sidebar's. It shares the page lookup but has its own events.
   */
  withTabs(tabs) {
    const s = new BrowserSession();
    Object.assign(s, { tabs, cdp: this.cdp, context: this.context, tabPages: this.tabPages, handleDialogs: this.handleDialogs });
    return s;
  }

  // Finds the Playwright page for a host tab, waiting briefly for it to appear over CDP.
  async pageForTab(id) {
    const cached = this.tabPages.get(id);
    if (cached && !cached.isClosed()) return cached;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      for (const p of this.cdp.contexts().flatMap((c) => c.pages())) {
        if (p.isClosed()) continue;
        const tabId = await p.evaluate(() => window.__claudeTabId).catch(() => undefined);
        if (tabId) this.tabPages.set(tabId, p);
      }
      if (this.tabPages.has(id)) return this.tabPages.get(id);
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Could not find the page for tab ${id}`);
  }

  async start() {
    fs.mkdirSync(this.downloadsDir, { recursive: true });
    // A persistent profile keeps cookies and logins between runs, like a real browser.
    this.context = await chromium.launchPersistentContext(this.profileDir, {
      headless: this.headless,
      channel: this.channel,
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
      args: ["--disable-blink-features=AutomationControlled"],
    });
    this.context.on("page", (p) => {
      this.#watch(p);
      this.page = p;
      this.events.push(`New tab opened: ${p.url() || "(loading)"} — it is now the active tab.`);
    });
    for (const p of this.context.pages()) this.#watch(p);
    this.page = this.context.pages()[0] ?? (await this.context.newPage());
  }

  #watch(page) {
    // Having a listener also stops Playwright from auto-dismissing dialogs, so when
    // we don't handle one it stays open for the user.
    page.on("dialog", async (d) => {
      if (!this.handleDialogs(page)) return;
      // Accept so the page never blocks; report it so the agent knows.
      this.events.push(`Dialog (${d.type()}) "${d.message()}" was auto-accepted.`);
      await d.accept().catch(() => {});
    });
    if (this.tabs) return; // the host app handles downloads and tab tracking
    page.on("download", async (dl) => {
      const file = path.join(this.downloadsDir, dl.suggestedFilename());
      await dl.saveAs(file).catch(() => {});
      this.events.push(`Downloaded file saved to ${file}`);
    });
    page.on("close", () => {
      if (this.page === page) this.page = this.context.pages().at(-1) ?? null;
    });
  }

  async active() {
    if (this.tabs) {
      let id = this.tabs.activeId();
      if (!id) id = this.tabs.create();
      return (this.page = await this.pageForTab(id));
    }
    if (!this.page || this.page.isClosed()) {
      this.page = this.context.pages().at(-1) ?? (await this.context.newPage());
    }
    return this.page;
  }

  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }

  async settle(page) {
    await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(400);
  }

  async snapshot() {
    const page = await this.active();
    await this.settle(page);
    const s = await page.evaluate(SNAPSHOT_SCRIPT);
    return [
      `URL: ${s.url}`,
      `Title: ${s.title}`,
      `Viewport: ${s.viewport}, scroll: ${s.scroll}px`,
      "Interactive elements (ref, role, name, center coords):",
      ...s.elements,
    ].join("\n");
  }

  locator(page, ref) {
    return page.locator(`[data-agent-ref="${ref}"]`).first();
  }

  // Not page.screenshot(): that leaves out part of a zoomed page (page-picture.js).
  async screenshot({ fullPage = false } = {}) {
    const page = await this.active();
    await this.settle(page);
    const cdp = await page.context().newCDPSession(page);
    let timer;
    try {
      return await Promise.race([
        new Promise((_, no) => { timer = setTimeout(() => no(new Error("The page couldn't be photographed: nothing came in 30 seconds.")), 30_000); }),
        (async () => {
          const view = fullPage ? undefined : await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
          const { clip, note } = pictureOf(await cdp.send("Page.getLayoutMetrics"), view);
          const take = (clip) => cdp.send("Page.captureScreenshot", { format: "png", clip, captureBeyondViewport: fullPage });
          if (fullPage) await take(FIRST);
          return { data: (await take(clip)).data, note };
        })(),
      ]);
    } finally {
      clearTimeout(timer);
      await cdp.detach().catch(() => {});
    }
  }

  async close() {
    if (this.tabs) return; // the host app owns the browser
    await this.context?.close().catch(() => {});
  }
}
