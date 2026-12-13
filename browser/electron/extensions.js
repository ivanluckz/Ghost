import * as electron from "electron"; // net, for Web Store downloads (a namespace import, so tests can load this in Node)
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { buildExtension, describeExtension, writeExtension, versionIn, slugOf, ExtensionSpecError } from "./extensions-make.js";

/**
 * Chrome extensions, loaded into the tabs' session. Electron only loads unpacked extensions
 * (and forgets them on quit), so this keeps the list in settings.extensions and loads them
 * again on every start:
 *   { id, path, enabled, source: "unpacked" | "file" | "store" | "made", added }
 * Packed ones (.crx, .zip, or straight from the Chrome Web Store) are unpacked into
 * <userData>/extensions/<id>. An unpacked folder you pick stays where it is, like Chrome's
 * "Load unpacked", so editing it and pressing Reload picks up the changes.
 * Ones the agent wrote (make_extension, extensions-make.js) are in <userData>/extensions/made-<name>.
 *
 * Electron supports part of the extension APIs (content scripts, storage, runtime messaging,
 * i18n, scripting, webRequest, part of tabs). Extensions built on those work; ones that need
 * the rest load, but parts of them won't do anything.
 */
// Popular extensions that should work fully now (ghost://extensions lists them): Electron 44.10 delivers Manifest V3 background (service worker)
// events, which these rely on. One click adds each from the Chrome Web Store (ext.addFromStore).
export const RECOMMENDED_EXTENSIONS = [
  { id: "ddkjiahejlhfcafbddmgiahcphecmpfh", name: "uBlock Origin Lite", what: "Blocks ads and trackers" },
  { id: "eimadpbcbfnmbkopoojfekhnkhdbieeh", name: "Dark Reader", what: "Dark mode for every site" },
  { id: "nngceckbapebfimnlniiiahkandclblb", name: "Bitwarden", what: "Password manager" },
  { id: "kbfnbcaeplbcioakkpcpgfkobkghlhen", name: "Grammarly", what: "Writing and grammar help" },
  { id: "aapbdbdomjkkjkaonfhkkikfgjllcleb", name: "Google Translate", what: "Translate words and pages" },
  { id: "mnjggcdmjocbbbhaepdhchncahnbgone", name: "SponsorBlock", what: "Skips sponsor segments on YouTube" },
];
export class Extensions extends EventEmitter {
  constructor({ ses, dir, settings, saveSettings }) {
    super();
    this.ses = ses;
    this.dir = path.join(dir, "extensions");
    this.settings = settings;
    this.saveSettings = saveSettings;
    this.errors = new Map(); // path -> why it didn't load
    settings.extensions ??= [];
    fs.mkdirSync(this.dir, { recursive: true });
  }

  get api() { return this.ses.extensions ?? this.ses; } // session.extensions since Electron 35

  #entry(id) { return this.settings.extensions.find((e) => e.id === id); }
  #save() { this.saveSettings(); this.emit("change"); }

  async loadAll() {
    let moved = false;
    for (const e of this.settings.extensions) {
      if (!e.enabled) continue;
      const ext = await this.#load(e.path).catch(() => null);
      // Unpacked extensions without a "key" get their id from the folder's path.
      if (ext && ext.id !== e.id) { e.id = ext.id; moved = true; }
    }
    if (moved) this.saveSettings();
    this.emit("change");
  }

  async #load(dir) {
    try {
      const ext = await this.api.loadExtension(dir, { allowFileAccess: false });
      this.errors.delete(dir);
      return ext;
    } catch (err) {
      this.errors.set(dir, String(err?.message ?? err).split("\n")[0]);
      throw err;
    }
  }

  /** Everything known, loaded or not, for ghost://extensions and the toolbar menu. */
  list() {
    return this.settings.extensions.map((e) => {
      const loaded = this.api.getExtension(e.id);
      const manifest = loaded?.manifest ?? readManifest(e.path) ?? {};
      const action = manifest.action ?? manifest.browser_action ?? {};
      return {
        ...e,
        loaded: !!loaded,
        name: localize(e.path, manifest, manifest.name) || path.basename(e.path),
        description: localize(e.path, manifest, manifest.description) ?? "",
        version: manifest.version ?? "",
        mv: manifest.manifest_version ?? null,
        popup: action.default_popup || null,
        options: manifest.options_page || manifest.options_ui?.page || null,
        icon: iconFile(e.path, manifest),
        error: e.enabled ? this.errors.get(e.path) ?? (loaded ? null : "Not loaded") : null,
        missing: !fs.existsSync(path.join(e.path, "manifest.json")),
      };
    });
  }

  /** "Load unpacked": a folder with a manifest.json, loaded where it is. */
  async addUnpacked(folder) {
    if (!readManifest(folder)) throw new Error("That folder has no manifest.json. Pick the extension's own folder (the one with manifest.json in it).");
    return this.#add(folder, "unpacked");
  }

  /**
   * An extension the agent wrote (the make_extension tool). `approve` shows the user what it is, where
   * it runs and what it may use before anything is written; the same name again updates it.
   * Returns a line for the agent.
   */
  async fromAgent(spec, { approve } = {}) {
    try {
      const dir = path.join(this.dir, `made-${slugOf(spec?.name)}`);
      const previous = this.settings.extensions.find((e) => e.path === dir);
      const built = buildExtension({ ...spec, previousVersion: previous ? versionIn(dir) : null });
      const what = describeExtension(built);
      if (approve && !(await approve({ action: `${previous ? "Update" : "Install"} the extension "${built.name}"`, details: what }))) {
        return `The user declined the extension "${built.name}". Nothing was installed.`;
      }
      writeExtension(dir, built);
      const r = await this.#add(dir, "made");
      return `${previous ? "Updated" : "Installed"} the extension "${r.name}" (version ${built.manifest.version}): ${what}. `
        + `${built.manifest.content_scripts ? "It runs on matching pages from their next load: reload a tab that is already open. " : ""}`
        + `${built.manifest.action ? "Its popup opens from the extensions button in the toolbar. " : ""}`
        + "The user can switch it off or remove it on ghost://extensions.";
    } catch (err) {
      if (err instanceof ExtensionSpecError) return `Can't make that extension: ${err.message}`;
      return `The extension was written but didn't load: ${String(err?.message ?? err).split("\n")[0]}`;
    }
  }

  /** The extensions the agent made, for it to see before changing one. */
  made() {
    return this.list().filter((e) => e.source === "made").map((e) => ({ name: e.name, version: e.version, enabled: e.enabled, description: e.description, error: e.error }));
  }

  /** A .crx or .zip file. */
  async addFile(file) {
    return this.#addPacked(fs.readFileSync(file), "file");
  }

  /** From the Chrome Web Store, by its id or any of its store page addresses. */
  async addFromStore(input) {
    const id = storeId(input);
    if (!id) throw new Error("That isn't a Chrome Web Store extension. Paste its store address (chromewebstore.google.com/detail/…) or its 32-letter id.");
    const prod = process.versions.chrome || "140.0.0.0";
    const url = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=${prod}&acceptformat=crx2,crx3&x=id%3D${id}%26uc`;
    let r;
    try {
      r = await electron.net.fetch(url, { signal: AbortSignal.timeout(60000) });
    } catch {
      throw new Error("Couldn't reach the Chrome Web Store. Are you online?");
    }
    const buf = Buffer.from(await r.arrayBuffer());
    if (!r.ok || buf.length < 100) throw new Error("The Chrome Web Store didn't send that extension. It may have been removed, or only work in Chrome itself.");
    return this.#addPacked(buf, "store", id);
  }

  async #addPacked(buf, source, storeIdHint) {
    const zip = crxToZip(buf);
    const tmp = path.join(this.dir, `.new-${crypto.randomUUID()}`);
    try {
      unzip(zip, tmp);
      // Chrome's store signature folder: Electron refuses names starting with "_" it doesn't know.
      fs.rmSync(path.join(tmp, "_metadata"), { recursive: true, force: true });
      const manifest = readManifest(tmp);
      if (!manifest) throw new Error("That file has no manifest.json, so it isn't an extension.");
      // Keep the id Chrome gives it (from the .crx's key) rather than one from our folder's path,
      // so the extension's own pages, storage and website messaging line up with Chrome's.
      const key = !manifest.key && crxPublicKey(buf, storeIdHint);
      if (key) fs.writeFileSync(path.join(tmp, "manifest.json"), JSON.stringify({ ...manifest, key }, null, 2));
      const final = path.join(this.dir, storeIdHint ?? `file-${crypto.createHash("sha1").update(zip).digest("hex").slice(0, 16)}`);
      const old = this.settings.extensions.find((e) => e.path === final);
      if (old) this.#unload(old.id);
      fs.rmSync(final, { recursive: true, force: true });
      fs.renameSync(tmp, final);
      try {
        return await this.#add(final, source, storeIdHint);
      } catch (err) {
        if (!old) fs.rmSync(final, { recursive: true, force: true });
        throw err;
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  async #add(dir, source, storeIdHint) {
    // The same folder again (an update): replace it.
    const same = this.settings.extensions.find((e) => e.path === dir);
    if (same) this.#unload(same.id);
    let ext;
    try {
      ext = await this.#load(dir);
    } catch (err) {
      throw new Error(`Electron couldn't load it: ${String(err?.message ?? err).split("\n")[0]}`);
    }
    this.settings.extensions = this.settings.extensions.filter((e) => e.id !== ext.id && e.path !== dir);
    this.settings.extensions.push({ id: ext.id, path: dir, enabled: true, source, ...(storeIdHint ? { storeId: storeIdHint } : {}), added: Date.now() });
    this.#save();
    return { id: ext.id, name: localize(dir, ext.manifest, ext.name) || ext.name };
  }

  #unload(id) {
    try { if (this.api.getExtension(id)) this.api.removeExtension(id); } catch {}
  }

  async setEnabled(id, on) {
    const e = this.#entry(id);
    if (!e) return;
    e.enabled = !!on;
    if (on) await this.#load(e.path).catch(() => {}); else this.#unload(id);
    this.#save();
  }

  async reload(id) {
    const e = this.#entry(id);
    if (!e) return;
    this.#unload(id);
    if (e.enabled) await this.#load(e.path).catch(() => {});
    this.#save();
  }

  remove(id) {
    const e = this.#entry(id);
    if (!e) return;
    this.#unload(id);
    // Only delete what we unpacked ourselves; a folder you loaded unpacked is yours.
    if (e.source !== "unpacked" && path.dirname(e.path) === this.dir) fs.rmSync(e.path, { recursive: true, force: true });
    this.settings.extensions = this.settings.extensions.filter((x) => x.id !== id);
    this.errors.delete(e.path);
    this.#save();
  }

  /** The chrome-extension:// address of one of an extension's pages. */
  url(id, page) {
    return `chrome-extension://${id}/${String(page).replace(/^\/+/, "")}`;
  }
}

// ---------- Helpers ----------

function readManifest(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8").replace(/^﻿/, "")); } catch { return null; }
}

// "__MSG_appName__" → the extension's own English (or default) string.
function localize(dir, manifest, value) {
  const m = /^__MSG_(\w+)__$/.exec(value ?? "");
  if (!m) return value;
  for (const loc of [...new Set(["en", "en_US", "en_GB", manifest?.default_locale].filter(Boolean))]) {
    try {
      const msgs = JSON.parse(fs.readFileSync(path.join(dir, "_locales", loc, "messages.json"), "utf8").replace(/^﻿/, ""));
      const key = Object.keys(msgs).find((k) => k.toLowerCase() === m[1].toLowerCase());
      if (key) return msgs[key].message;
    } catch {}
  }
  return value;
}

// The largest icon up to 128px, from icons or the toolbar button's icon.
function iconFile(dir, manifest) {
  const action = manifest.action ?? manifest.browser_action ?? {};
  const sets = [manifest.icons, typeof action.default_icon === "object" ? action.default_icon : null].filter(Boolean);
  let best = null;
  for (const set of sets) {
    for (const [size, file] of Object.entries(set)) {
      if (Number(size) <= 128 && (!best || Number(size) > best.size)) best = { size: Number(size), file };
    }
  }
  const file = best?.file ?? (typeof action.default_icon === "string" ? action.default_icon : null);
  if (!file) return null;
  const abs = path.resolve(dir, String(file).replace(/^\/+/, ""));
  return abs.startsWith(path.resolve(dir) + path.sep) && fs.existsSync(abs) ? abs : null;
}

/** A Chrome Web Store id (32 letters a–p) from an id or a store address. */
export function storeId(input) {
  const s = String(input ?? "").trim();
  if (/^[a-p]{32}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (!/(^|\.)chromewebstore\.google\.com$|^chrome\.google\.com$/.test(u.hostname)) return null;
    return u.pathname.split("/").find((part) => /^[a-p]{32}$/.test(part)) ?? null;
  } catch { return null; }
}

// Chrome's extension id: the first 16 bytes of the key's SHA-256, written with the letters a–p.
export const idForKey = (der) => [...crypto.createHash("sha256").update(der).digest().subarray(0, 16)]
  .map((b) => String.fromCharCode(97 + (b >> 4), 97 + (b & 15))).join("");

// The public key in a .crx (base64, as manifest.json's "key" wants it): CRX3's header is a small
// protobuf (CrxFileHeader: 2 = sha256_with_rsa proofs, each 1 = public_key); CRX2 has it raw.
// With several keys (the developer's and the store's), the one whose id matches wins.
export function crxPublicKey(buf, wantedId) {
  try {
    if (buf.toString("latin1", 0, 4) !== "Cr24") return null;
    const version = buf.readUInt32LE(4);
    if (version === 2) return buf.subarray(16, 16 + buf.readUInt32LE(8)).toString("base64");
    if (version !== 3) return null;
    const header = buf.subarray(12, 12 + buf.readUInt32LE(8));
    const keys = [];
    for (const [field, proof] of protoFields(header)) {
      if (field !== 2 && field !== 3) continue; // sha256_with_rsa, sha256_with_ecdsa
      for (const [f, v] of protoFields(proof)) if (f === 1) keys.push(v);
    }
    const pick = keys.find((k) => !wantedId || idForKey(k) === wantedId) ?? (wantedId ? null : keys[0]);
    return pick ? pick.toString("base64") : null;
  } catch { return null; }
}

// Length-delimited fields of a protobuf message, as [field number, bytes].
function protoFields(buf) {
  const out = [];
  let i = 0;
  const varint = () => { let v = 0, shift = 0, b; do { b = buf[i++]; v += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80); return v; };
  while (i < buf.length) {
    const tag = varint();
    const wire = tag & 7;
    if (wire === 2) { const len = varint(); out.push([Math.floor(tag / 8), buf.subarray(i, i + len)]); i += len; }
    else if (wire === 0) varint();
    else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else break;
  }
  return out;
}

/** The zip inside a .crx (versions 2 and 3); a plain .zip comes back as it is. */
export function crxToZip(buf) {
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) return buf; // "PK\3\4": already a zip
  if (buf.length < 16 || buf.toString("latin1", 0, 4) !== "Cr24") throw new Error("That isn't a .crx or .zip file.");
  const version = buf.readUInt32LE(4);
  if (version === 3) return buf.subarray(12 + buf.readUInt32LE(8));
  if (version === 2) return buf.subarray(16 + buf.readUInt32LE(8) + buf.readUInt32LE(12));
  throw new Error(`Unknown .crx version ${version}.`);
}

/** Unpacks a zip (stored or deflated entries) into dir, refusing paths that leave it. */
export function unzip(zip, dir) {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("The extension's archive is damaged.");
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  const root = path.resolve(dir);
  fs.mkdirSync(root, { recursive: true });
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error("The extension's archive is damaged.");
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.toString("utf8", p + 46, p + 46 + nameLen).replace(/\\/g, "/");
    p += 46 + nameLen + extraLen + commentLen;
    const out = path.resolve(root, name);
    if (out !== root && !out.startsWith(root + path.sep)) throw new Error("The extension's archive tries to write outside its folder.");
    if (name.endsWith("/")) { fs.mkdirSync(out, { recursive: true }); continue; }
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + size);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data) throw new Error("The extension's archive uses a compression this can't open.");
    total += data.length;
    if (total > 500 * 1024 * 1024) throw new Error("The extension is too big to unpack.");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
}
