// Push-to-talk's global hold detection: runs electron/ptt-hook.cs (a low-level keyboard/mouse hook),
// compiled once with Windows' own .NET Framework compiler (csc.exe) into binDir, as a child process,
// and turns its lines into events.
//
//   const hook = new PttHook({ root, binDir, key: "RControl", suppress: false })
//   hook.on("down" | "up" | "combo" | "ready" | "fail" | "exit", fn); hook.start(); hook.stop(); hook.setKey(key, suppress)
//   hook.simulate("down" | "up" | "combo")   tests: the same path as a real line from the helper
//
// Why a helper: Electron's globalShortcut fires on press only, with no key-up, so "hold to talk"
// can't be done with it. No native module needed (uiohook-napi would need a build for Electron 44).
// The helper only reports the one configured key; it exits by itself when our stdin closes, and we
// only ever kill our own child. (Compiled into PowerShell with Add-Type instead, Windows' script
// scanning stops the process, so it's a small exe of our own.)

import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Compiles electron/ptt-hook.cs into binDir once per source version. → the exe's path (rejects without csc.exe). */
export async function ensureHelper(root, binDir = path.join(os.tmpdir(), "ghost-prime-bin")) {
  const src = path.join(root, "electron", "ptt-hook.cs");
  const hash = crypto.createHash("sha1").update(fs.readFileSync(src)).digest("hex").slice(0, 10);
  const exe = path.join(binDir, `ptt-hook-${hash}.exe`);
  if (fs.existsSync(exe)) return exe;
  fs.mkdirSync(binDir, { recursive: true });
  const win = process.env.SystemRoot || "C:\\Windows";
  const csc = [path.join(win, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), path.join(win, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe")].find((f) => fs.existsSync(f));
  if (!csc) throw new Error("The .NET Framework compiler (csc.exe) wasn't found.");
  const tmp = exe.replace(/\.exe$/,`.${process.pid}.tmp.exe`);
  await new Promise((resolve, reject) => {
    const c = spawn(csc, ["-nologo", "-optimize+", "-target:exe", `-out:${tmp}`, src], { windowsHide: true });
    let out = "";
    c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { out += d; });
    c.on("error", reject);
    c.on("exit", (code) => (code === 0 && fs.existsSync(tmp) ? resolve() : reject(new Error(`csc failed (${code}): ${out.trim().slice(0, 300)}`))));
  });
  try { fs.renameSync(tmp, exe); } catch { if (!fs.existsSync(exe)) throw new Error("Couldn't save the push-to-talk helper."); try { fs.rmSync(tmp, { force: true }); } catch {} }
  for (const f of fs.readdirSync(binDir)) if (/^ptt-hook-[0-9a-f]+\.exe$/.test(f) && f !== path.basename(exe)) { try { fs.rmSync(path.join(binDir, f), { force: true }); } catch {} } // older versions
  return exe;
}

export const PTT_KEYS = [
  ["RControl", "Right Ctrl"], ["XButton1", "Mouse back button (side)"], ["XButton2", "Mouse forward button (side)"], ["CapsLock", "Caps Lock (stops toggling)"],
  ["RMenu", "Right Alt"], ["MButton", "Mouse wheel click"], ["ScrollLock", "Scroll Lock"], ["Pause", "Pause"], ["F13", "F13"], ["F24", "F24"],
];
export const isPttKey = (k) => /^(RControl|LControl|RShift|LShift|RMenu|LMenu|CapsLock|ScrollLock|Pause|Insert|RWin|Apps|F([1-9]|1\d|2[0-4])|XButton[12]|MButton)$/.test(String(k));
/** Keys whose own effect we swallow while they're push-to-talk (Caps Lock's toggle, the side buttons' back/forward). */
export const suppressedByDefault = (k) => /^(CapsLock|XButton[12]|MButton|ScrollLock|F(1[3-9]|2[0-4]))$/.test(String(k));

/** One line from the helper → { type, key?, message? } or null. */
export function parseLine(line) {
  const s = String(line ?? "").trim();
  if (!s) return null;
  if (s === "down" || s === "up" || s === "combo") return { type: s };
  let m = s.match(/^ready\s+(\S+)/);
  if (m) return { type: "ready", key: m[1] };
  m = s.match(/^error\s*(.*)$/);
  if (m) return { type: "error", message: m[1] || "unknown error" };
  return null;
}

export class PttHook extends EventEmitter {
  constructor({ root, binDir, key = "RControl", suppress = null, spawnFn = spawn } = {}) {
    super();
    this.root = root;
    this.binDir = binDir;
    this.starting = null;
    this.key = isPttKey(key) ? key : "RControl";
    this.suppress = suppress ?? suppressedByDefault(this.key);
    this.spawnFn = spawnFn;
    this.child = null;
    this.isReady = false;
    this.held = false;
    this.restarts = 0;
    this.stopped = true;
  }

  start() {
    this.stopped = false;
    if (this.child || this.starting || process.platform !== "win32") return this;
    this.starting = ensureHelper(this.root, this.binDir).then((exe) => { this.starting = null; if (!this.stopped && !this.child) this.#run(exe); },
      (err) => { this.starting = null; this.emit("fail", { message: err.message }); });
    return this;
  }

  #run(exe) {
    const args = [this.key];
    if (this.suppress) args.push("--suppress");
    let child;
    try { child = this.spawnFn(exe, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }); }
    catch (err) { this.emit("fail", { message: err.message }); return; }
    this.child = child;
    this.isReady = false;
    let buf = "";
    child.stdout.setEncoding?.("utf8");
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); this.#line(line); }
    });
    child.stderr?.on("data", (d) => { const s = String(d).trim(); if (s) console.warn("[ptt] helper:", s.slice(0, 300)); });
    child.on("error", (err) => this.emit("fail", { message: err.message }));
    child.on("exit", (code) => {
      if (this.child !== child) return;
      this.child = null; this.isReady = false;
      if (this.held) { this.held = false; this.emit("up", { lost: true }); }
      this.emit("exit", { code });
      // It died on its own (not stop()): try again a few times, with a pause.
      if (!this.stopped && this.restarts < 3) { this.restarts++; setTimeout(() => { if (!this.stopped) this.start(); }, 1500 * this.restarts).unref?.(); }
    });
  }

  #line(line) {
    const ev = parseLine(line);
    if (!ev) return;
    if (ev.type === "ready") { this.isReady = true; this.restarts = 0; this.emit("ready", { key: ev.key }); return; }
    if (ev.type === "error") { this.emit("fail", { message: ev.message }); return; }
    this.simulate(ev.type);
  }

  /** A down/up/combo, as if from the helper (tests call this directly). */
  simulate(type) {
    if (type === "down") { if (this.held) return; this.held = true; this.emit("down", { key: this.key, at: Date.now() }); }
    else if (type === "up") { if (!this.held) return; this.held = false; this.emit("up", { key: this.key, at: Date.now() }); }
    else if (type === "combo") { if (this.held) this.emit("combo", { key: this.key }); }
  }

  stop() {
    this.stopped = true;
    const c = this.child;
    this.child = null; this.isReady = false;
    if (this.held) { this.held = false; this.emit("up", { lost: true }); }
    if (c) { try { c.stdin.end(); } catch {} setTimeout(() => { try { if (c.exitCode === null) c.kill(); } catch {} }, 1500).unref?.(); }
  }

  setKey(key, suppress = null) {
    const k = isPttKey(key) ? key : this.key, s = suppress ?? suppressedByDefault(k);
    if (k === this.key && s === this.suppress) return;
    this.key = k; this.suppress = s;
    if (this.child || this.starting) { this.stop(); this.start(); }
  }

  get running() { return !!this.child; }
}
