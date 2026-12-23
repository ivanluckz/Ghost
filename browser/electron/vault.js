import { safeStorage } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseLogins, toCsv } from "./csv.js";
import { getDomain } from "tldts-experimental";

// The Vault: saved passwords. One file in the app's data folder, encrypted as a
// whole with the system keychain (safeStorage) when one is available, like
// Ghost-Prime's API key. Entries follow Google Password Manager's fields
// (name, url, username, password, note), so CSV import and export round-trip.
//
// If the file exists but can't be decrypted (for example the keychain is locked
// this session), the vault stays locked and refuses to write, so a bad unlock
// never overwrites saved passwords with an empty list.

/** "https://example.com" for web URLs; other URLs (android://…) are kept whole. */
export function originOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : String(url);
  } catch { return null; }
}

const hostname = (origin) => { try { return new URL(origin).hostname || origin; } catch { return origin; } };

// The registrable part of a host from the public suffix list, private suffixes included:
// "accounts.example.co.uk" -> "example.co.uk", but "alice.github.io" stays itself (github.io hosts
// belong to different people). IP addresses, localhost and the like are their own site.
export function siteOf(host) {
  if (/^[\d.]+$/.test(host) || host.includes(":") || !host.includes(".")) return host;
  return getDomain(host, { allowPrivateDomains: true }) ?? host;
}

export class Vault {
  constructor(userData) {
    this.file = path.join(userData, "vault.bin");
    this.locked = false;
    this.data = this.#load(); // { entries: [{ id, name, url, origin, username, password, note, created, updated }], never: [origin] }
  }

  /** "keychain" when the vault is encrypted by the OS, "basic" when not (no keyring available). */
  storage() {
    if (!safeStorage.isEncryptionAvailable()) return "basic";
    return safeStorage.getSelectedStorageBackend?.() === "basic_text" ? "basic" : "keychain";
  }

  #load() {
    let raw;
    try { raw = fs.readFileSync(this.file); } catch { return { entries: [], never: [] }; }
    try {
      const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString("utf8");
      const data = JSON.parse(text);
      return { entries: Array.isArray(data.entries) ? data.entries : [], never: Array.isArray(data.never) ? data.never : [] };
    } catch (err) {
      console.warn("[vault] could not unlock:", err.message);
      this.locked = true;
      return { entries: [], never: [] };
    }
  }

  #save() {
    if (this.locked) throw new Error("The Vault is locked, so nothing was changed.");
    const text = JSON.stringify(this.data);
    const out = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text, "utf8");
    // Write then rename, so a crash mid-write can't leave a half-written vault.
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, out, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get size() { return this.data.entries.length; }

  list(q = "") {
    const needle = q.trim().toLowerCase();
    return this.data.entries
      .filter((e) => !needle || [e.name, e.url, e.username, e.note].some((v) => String(v ?? "").toLowerCase().includes(needle)))
      .sort((a, b) => a.name.localeCompare(b.name) || a.username.localeCompare(b.username));
  }

  get(id) { return this.data.entries.find((e) => e.id === id) ?? null; }

  find(origin, username) { return this.data.entries.find((e) => e.origin === origin && e.username === username) ?? null; }

  /**
   * Logins that may be offered on a page: the same origin first ("exact"), then
   * other subdomains of the same site. Logins saved for https are never offered
   * on plain http.
   */
  forUrl(url) {
    let page;
    try { page = new URL(url); } catch { return []; }
    if (!/^https?:$/.test(page.protocol)) return [];
    const site = siteOf(page.hostname);
    const hits = [];
    for (const e of this.data.entries) {
      if (e.origin === page.origin) { hits.push({ ...e, exact: true }); continue; }
      let u;
      try { u = new URL(e.origin); } catch { continue; }
      if (!/^https?:$/.test(u.protocol) || siteOf(u.hostname) !== site) continue;
      if (u.protocol === "https:" && page.protocol === "http:") continue;
      hits.push({ ...e, exact: false });
    }
    return hits.sort((a, b) => b.exact - a.exact || a.username.localeCompare(b.username));
  }

  /** Adds a login, or updates the one with the same site and username. Returns { entry, created }. */
  save({ id, url, username = "", password, name, note }) {
    const origin = originOf(String(url ?? "").trim());
    if (!origin) throw new Error("Enter the site's address, like https://example.com.");
    if (!password) throw new Error("Enter a password.");
    const now = Date.now();
    const existing = (id && this.get(id)) || this.find(origin, username);
    const fields = { url: String(url).trim(), origin, username: String(username), password: String(password),
      name: String(name || "").trim() || (existing?.origin === origin ? existing.name : hostname(origin)),
      note: String(note ?? existing?.note ?? "") };
    if (existing) {
      // Editing one entry onto another entry's site and username replaces that one.
      const clash = this.find(origin, fields.username);
      if (clash && clash !== existing) this.data.entries = this.data.entries.filter((e) => e !== clash);
      Object.assign(existing, fields, { updated: now });
      this.#save();
      return { entry: existing, created: false };
    }
    const entry = { id: crypto.randomUUID(), ...fields, created: now, updated: now };
    this.data.entries.push(entry);
    this.#save();
    return { entry, created: true };
  }

  remove(id) {
    this.data.entries = this.data.entries.filter((e) => e.id !== id);
    this.#save();
  }

  removeAll() {
    this.data.entries = [];
    this.#save();
  }

  // ---------- "Never save" sites ----------

  isNever(origin) { return this.data.never.includes(origin); }

  addNever(origin) {
    if (!this.isNever(origin)) { this.data.never.push(origin); this.#save(); }
  }

  removeNever(origin) {
    this.data.never = this.data.never.filter((o) => o !== origin);
    this.#save();
  }

  // ---------- Google Password Manager CSV ----------

  /** Imports a passwords CSV. Same site and username as a saved login updates its password. */
  importCsv(text) {
    if (this.locked) throw new Error("The Vault is locked, so nothing was imported.");
    const result = { added: 0, updated: 0, skipped: 0 };
    const now = Date.now();
    for (const l of parseLogins(text)) {
      const origin = originOf(l.url);
      if (!origin || !l.password) { result.skipped++; continue; }
      const existing = this.find(origin, l.username);
      if (existing) {
        if (existing.password === l.password) { result.skipped++; continue; }
        Object.assign(existing, { password: l.password, note: l.note || existing.note, updated: now });
        result.updated++;
        continue;
      }
      this.data.entries.push({ id: crypto.randomUUID(), name: l.name || hostname(origin), url: l.url, origin, username: l.username, password: l.password, note: l.note, created: now, updated: now });
      result.added++;
    }
    if (result.added || result.updated) this.#save();
    return result;
  }

  exportCsv() {
    return toCsv(this.list());
  }
}
