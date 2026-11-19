import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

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

export class Profiles {
  constructor(base) {
    this.base = base;
    this.file = path.join(base, "profiles.json");
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    const list = Array.isArray(saved.profiles) ? saved.profiles.filter((p) => p && /^[\w-]{1,40}$/.test(p.id)) : [];
    if (!list.some((p) => p.id === "default")) list.unshift({ id: "default", name: "Personal", color: "crimson" });
    this.list = list.map((p) => ({ id: p.id, name: String(p.name || "Profile").slice(0, 30), color: PROFILE_COLORS.includes(p.color) ? p.color : "crimson" }));
    this.last = this.list.some((p) => p.id === saved.last) ? saved.last : "default";
  }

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
    const id = `p${crypto.randomBytes(4).toString("hex")}`;
    const used = new Set(this.list.map((p) => p.color));
    this.list.push({ id, name: String(name || "New profile").trim().slice(0, 30) || "New profile",
      color: PROFILE_COLORS.includes(color) ? color : PROFILE_COLORS.find((c) => !used.has(c)) ?? "cyan" });
    fs.mkdirSync(this.dir(id), { recursive: true });
    this.#save();
    return this.get(id);
  }

  update(id, { name, color } = {}) {
    const p = this.get(id);
    if (!p) return;
    if (typeof name === "string" && name.trim()) p.name = name.trim().slice(0, 30);
    if (PROFILE_COLORS.includes(color)) p.color = color;
    this.#save();
  }

  /** Deletes a profile and everything in it (not the default one, nor the one that's open). */
  remove(id) {
    if (id === "default" || id === this.current?.id || !this.get(id)) return false;
    this.list = this.list.filter((p) => p.id !== id);
    if (this.last === id) this.last = "default";
    this.#save();
    fs.rmSync(this.dir(id), { recursive: true, force: true });
    return true;
  }

  #save() {
    try {
      fs.mkdirSync(this.base, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ profiles: this.list, last: this.last }, null, 2));
    } catch {}
  }
}
