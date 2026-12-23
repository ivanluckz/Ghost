import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { readJson, writeJsonAtomic } from "./json-file.js";

/**
 * Browser profiles, like Chrome's: each is a data folder of its own, so its logins, cookies,
 * history, bookmarks, Vault, extensions, open tabs, wallpaper, web panels and settings are its
 * own, and so are its sidebar chats (electron/chats.js). Each opens in a window (and process) of its
 * own. Ghost-Prime's AI account, memory and skills live in the shared base folder, so it's the same
 * assistant in every profile.
 *
 * The first profile is the base folder itself ("default"), so existing data stays where it was;
 * others live in <base>/Profiles/<id>. The list is <base>/profiles.json.
 */
export const PROFILE_COLORS = ["sage", "crimson", "cyan", "mint", "amber", "violet", "rose"];
const PICTURE = /^[\w-]{1,40}-[a-z0-9]{1,16}\.png$/; // a profile picture's file name in <base>/profile-pictures

export class Profiles {
  constructor(base) {
    this.base = base;
    this.file = path.join(base, "profiles.json");
    this.pictures = path.join(base, "profile-pictures"); // <id>-<stamp>.png, 128 px squares (setImage)
    this.#load();
  }

  // Every profile window is a process of its own with its own copy of the list, so each change reads
  // the file again first: one window's new picture or name isn't lost when another one saves.
  #load() {
    const saved = readJson(this.file, {}) ?? {}; // a damaged file is set aside, never overwritten (electron/json-file.js)
    const list = Array.isArray(saved.profiles) ? saved.profiles.filter((p) => p && /^[\w-]{1,40}$/.test(p.id)) : [];
    if (!list.some((p) => p.id === "default")) list.unshift({ id: "default", name: "Personal", color: "crimson" });
    this.list = list.map((p) => ({ id: p.id, name: String(p.name || "Profile").slice(0, 30), color: PROFILE_COLORS.includes(p.color) ? p.color : "crimson",
      ...(PICTURE.test(p.image ?? "") && p.image.startsWith(`${p.id}-`) && fs.existsSync(path.join(this.pictures, p.image)) ? { image: p.image } : {}) }));
    this.last = this.list.some((p) => p.id === saved.last) ? saved.last : "default";
  }
  /** Reads the list again (another window may have changed it), e.g. before showing it. */
  reload() { this.#load(); return this.list; }

  dir(id) { return id === "default" ? this.base : path.join(this.base, "Profiles", id); }
  get(id) { return this.list.find((p) => p.id === id) ?? null; }

  /** Which profile this process runs: --profile=<id>, else GP_PROFILE, else the last one used. */
  pick(argv = process.argv, env = process.env.GP_PROFILE) {
    const arg = argv.find((a) => a.startsWith("--profile="))?.slice(10);
    const id = [arg, env, this.last].find((x) => x && this.get(x)) ?? "default";
    this.current = this.get(id);
    this.last = id;
    this.#save();
    return { ...this.current, dir: this.dir(id) };
  }

  add(name, color) {
    this.#load();
    const id = `p${crypto.randomBytes(4).toString("hex")}`;
    const used = new Set(this.list.map((p) => p.color));
    this.list.push({ id, name: String(name || "New profile").trim().slice(0, 30) || "New profile",
      color: PROFILE_COLORS.includes(color) ? color : PROFILE_COLORS.find((c) => !used.has(c)) ?? "cyan" });
    fs.mkdirSync(this.dir(id), { recursive: true });
    this.#save();
    return this.get(id);
  }

  update(id, { name, color } = {}) {
    this.#load();
    const p = this.get(id);
    if (!p) return;
    if (typeof name === "string" && name.trim()) p.name = name.trim().slice(0, 30);
    if (PROFILE_COLORS.includes(color)) p.color = color;
    this.#save();
  }

  /**
   * A profile's own picture instead of its coloured letter: png is a square PNG already cropped and
   * scaled (main.js pickProfilePicture). A new name each time, so pages never show a cached old one.
   */
  setImage(id, png) {
    this.#load();
    const p = this.get(id);
    if (!p || !Buffer.isBuffer(png) || !png.length || png.length > 2_000_000) return false;
    fs.mkdirSync(this.pictures, { recursive: true });
    const name = `${id}-${Date.now().toString(36)}.png`;
    fs.writeFileSync(path.join(this.pictures, name), png);
    this.#dropImage(p);
    p.image = name;
    this.#save();
    return true;
  }
  clearImage(id) { this.#load(); const p = this.get(id); if (p?.image) { this.#dropImage(p); delete p.image; this.#save(); } }
  /** The picture as a data: URL (for the chip, menus and ghost://profiles), or null. */
  imageUrl(id) {
    const p = this.get(id);
    if (!p?.image) return null;
    try { return `data:image/png;base64,${fs.readFileSync(path.join(this.pictures, p.image)).toString("base64")}`; } catch { return null; }
  }
  imagePath(id) { const p = this.get(id); return p?.image ? path.join(this.pictures, p.image) : null; }
  #dropImage(p) { if (p.image) fs.rmSync(path.join(this.pictures, p.image), { force: true }); }

  /** Deletes a profile and everything in it (not the default one, nor the one that's open). */
  remove(id) {
    this.#load();
    if (id === "default" || id === this.current?.id || !this.get(id)) return false;
    this.#dropImage(this.get(id));
    this.list = this.list.filter((p) => p.id !== id);
    if (this.last === id) this.last = "default";
    this.#save();
    fs.rmSync(this.dir(id), { recursive: true, force: true });
    return true;
  }

  #save() {
    try {
      fs.mkdirSync(this.base, { recursive: true });
      writeJsonAtomic(this.file, { profiles: this.list, last: this.last }, 2);
    } catch {}
  }
}
