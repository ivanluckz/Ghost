import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { ElectronBlocker, fromElectronDetails } from "@ghostery/adblocker-electron";
import { parse } from "tldts-experimental";

/**
 * Blocks ads and trackers with Ghostery's engine and the EasyList / EasyPrivacy based
 * "ads and tracking" lists. The lists come from Ghostery's CDN on first use and are kept in
 * the app's data folder; they refresh in the background once a week. Without a network on
 * the first run nothing is blocked until a download succeeds.
 *
 * Two layers: requests to ad and tracker servers are cancelled (onBeforeRequest), and on each
 * page the list's hiding rules are added as CSS so empty ad boxes don't leave holes.
 * Pages themselves are never blocked, only what they load.
 *
 * Emits "count" (webContentsId, n) when a tab's blocked count changes.
 */
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const RETRY_MS = 10 * 60 * 1000;

export class AdBlocker extends EventEmitter {
  engine = null;
  counts = new Map(); // webContentsId -> requests blocked on the current page

  /** dir: where the lists are cached. allowed(host): true when the user turned blocking off for that site. */
  constructor({ dir, enabled = () => true, allowed = () => false }) {
    super();
    this.file = path.join(dir, "adblock-engine.bin");
    this.enabled = enabled;
    this.allowed = allowed;
  }

  async load() {
    try {
      // A stale cache is still used now, and replaced in the background.
      if (fs.existsSync(this.file)) {
        this.engine = ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(this.file)));
        if (Date.now() - fs.statSync(this.file).mtimeMs > MAX_AGE_MS) this.#refresh();
      } else {
        await this.#refresh();
      }
    } catch (err) {
      console.warn("[adblock] couldn't load the lists:", err?.message ?? err);
      setTimeout(() => this.load(), RETRY_MS).unref?.();
    }
    return !!this.engine;
  }

  async #refresh() {
    try {
      const engine = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch);
      fs.writeFileSync(this.file, engine.serialize());
      this.engine = engine;
    } catch (err) {
      console.warn("[adblock] list download failed:", err?.message ?? err);
      if (!this.engine) throw err;
    }
  }

  /** Hooks the session's requests. The browser has no other onBeforeRequest listener. */
  attach(ses) {
    ses.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] }, (details, callback) => {
      callback(this.#check(details) ? { cancel: true } : {});
    });
  }

  #check(details) {
    if (details.resourceType === "mainFrame") {
      this.#setCount(details.webContentsId, 0); // a new page starts a new count
      return false;
    }
    if (!this.engine || !this.enabled()) return false;
    const top = details.frame?.top?.url || details.referrer || "";
    if (this.#allowedFor(top)) return false;
    let res;
    try { res = this.engine.match(fromElectronDetails(details)); } catch { return false; }
    if (!res.match || res.exception) return false;
    this.#setCount(details.webContentsId, (this.counts.get(details.webContentsId) ?? 0) + 1);
    return true;
  }

  #allowedFor(url) {
    try { return this.allowed(new URL(url).hostname); } catch { return false; }
  }

  #setCount(id, n) {
    if (id == null || this.counts.get(id) === n) return;
    this.counts.set(id, n);
    this.emit("count", id, n);
  }

  count(wc) {
    return this.counts.get(wc.id) ?? 0;
  }

  forget(wc) {
    this.counts.delete(wc.id);
  }

  /** The list's hiding rules for a page, as CSS (or "" when off or allowed there). */
  cssFor(url) {
    if (!this.engine || !this.enabled() || !/^https?:/.test(url) || this.#allowedFor(url)) return "";
    const { hostname, domain } = parse(url);
    try {
      return this.engine.getCosmeticsFilters({ url, hostname: hostname ?? "", domain: domain ?? "", getBaseRules: true, getInjectionRules: false, getExtendedRules: false }).styles || "";
    } catch {
      return "";
    }
  }
}
