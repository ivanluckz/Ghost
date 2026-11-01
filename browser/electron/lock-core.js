// The Ghost-Prime lock's pure parts (no Electron): the lock file, the password hash, the backoff
// and the greeting. electron/lock.js is the app side; test/lock.js tests this file.
//
// <userData>/lock.json holds everything about the lock:
//   { v: 1, startup, idleMinutes, onPcLock, keepTasks, greeting: { text, speak, random, timeOfDay },
//     password: { alg: "scrypt", N, r, p, salt, hash } | null, failures, nextTryAt }
// The password is never stored, only a salted scrypt hash, compared in constant time.
// Deleting lock.json (with Ghost-Prime closed) removes the lock completely: that is the recovery
// when the password is forgotten and Windows Hello isn't there to reset it.
//
// This is an app lock, not encryption: it keeps the browser's UI from casual use. The profile on
// disk is not encrypted by it (Vault passwords are, separately, with the OS keychain/safeStorage).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const LOCK_FILE = "lock.json";
export const DEFAULT_GREETING = "Welcome, strongest of today";
export const GREETING_ALTERNATIVES = [DEFAULT_GREETING, "Welcome back, legend", "The strongest has returned", "Back in action, champion", "The ghost missed you"];
export const IDLE_CHOICES = [0, 5, 10, 15, 30, 60];
export const DEFAULTS = Object.freeze({
  v: 1, startup: false, idleMinutes: 0, onPcLock: false, keepTasks: false,
  greeting: Object.freeze({ text: DEFAULT_GREETING, speak: true, random: false, timeOfDay: false }),
  password: null, failures: 0, nextTryAt: 0,
});

// scrypt: N=2^15, r=8, p=1 (≈32 MB, ~100 ms): slow for guessing, quick for one unlock.
const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 32 };
const maxmem = (o) => 256 * o.N * o.r; // twice what scrypt needs

/** Whether a new password/PIN is acceptable; an error message or null. */
export function checkNewSecret(secret) {
  const s = String(secret ?? "");
  if (s.length < 4) return "Use at least 4 characters (a PIN of 4+ digits is fine).";
  if (s.length > 256) return "That's too long (256 characters at most).";
  return null;
}

/** A salted scrypt hash of the secret: { alg, N, r, p, salt, hash } (base64). */
export function hashSecret(secret, { salt = crypto.randomBytes(16), N = SCRYPT.N, r = SCRYPT.r, p = SCRYPT.p } = {}) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(secret).normalize("NFC"), salt, SCRYPT.keylen, { N, r, p, maxmem: maxmem({ N, r }) }, (err, key) => {
      if (err) return reject(err);
      resolve({ alg: "scrypt", N, r, p, salt: Buffer.from(salt).toString("base64"), hash: key.toString("base64") });
    });
  });
}

/** Whether the secret matches a hashSecret() record. Constant-time on the derived key. */
export async function verifySecret(secret, rec) {
  if (!rec || rec.alg !== "scrypt" || !rec.salt || !rec.hash) return false;
  const N = Number(rec.N) || SCRYPT.N, r = Number(rec.r) || SCRYPT.r, p = Number(rec.p) || SCRYPT.p;
  if (N > 1 << 20 || r > 32 || p > 16) return false; // a tampered file can't make us burn memory
  let got;
  try { got = Buffer.from((await hashSecret(String(secret ?? ""), { salt: Buffer.from(rec.salt, "base64"), N, r, p })).hash, "base64"); } catch { return false; }
  const want = Buffer.from(rec.hash, "base64");
  return safeEqual(got, want);
}

/** Constant-time equality for two buffers (false, without leaking where, when lengths differ). */
export function safeEqual(a, b) {
  const A = Buffer.from(a), B = Buffer.from(b);
  if (A.length !== B.length) { crypto.timingSafeEqual(A, A); return false; }
  return crypto.timingSafeEqual(A, B);
}

/** How long to wait after this many wrong tries in a row: none for 3, then 2 s, 4 s, 8 s… up to 5 minutes. */
export function backoffMs(failures) {
  const n = Number(failures) || 0;
  if (n < 3) return 0;
  return Math.min(5 * 60_000, 2000 * 2 ** (n - 3));
}

/** The words to greet with: the custom text (or a random alternative), maybe with the time of day. */
export function greetingText(g = {}, date = new Date(), rand = Math.random) {
  const base = String(g.text ?? "").trim() || DEFAULT_GREETING;
  let text = g.random ? GREETING_ALTERNATIVES[Math.floor(rand() * GREETING_ALTERNATIVES.length) % GREETING_ALTERNATIVES.length] : base;
  if (g.timeOfDay) {
    const h = date.getHours();
    const part = h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
    // "Welcome, strongest of today" → "Good evening, strongest of today"; others get it in front.
    text = /^welcome( back)?,\s*/i.test(text) ? text.replace(/^welcome( back)?,\s*/i, `${part}, `) : `${part}. ${text}`;
  }
  return text.slice(0, 200);
}

const clean = (raw = {}) => {
  const g = raw.greeting && typeof raw.greeting === "object" ? raw.greeting : {};
  const idle = Number(raw.idleMinutes);
  return {
    v: 1,
    startup: !!raw.startup,
    idleMinutes: Number.isFinite(idle) && idle > 0 ? Math.min(24 * 60, Math.round(idle)) : 0,
    onPcLock: !!raw.onPcLock,
    keepTasks: !!raw.keepTasks,
    greeting: {
      text: String(g.text ?? DEFAULT_GREETING).slice(0, 200),
      speak: g.speak !== false,
      random: !!g.random,
      timeOfDay: !!g.timeOfDay,
    },
    password: raw.password && raw.password.alg === "scrypt" && raw.password.hash && raw.password.salt ? { ...raw.password } : null,
    failures: Math.max(0, Number(raw.failures) || 0),
    nextTryAt: Math.max(0, Number(raw.nextTryAt) || 0),
  };
};

/** The lock file. All writes go through a temp file and a rename. */
export class LockStore {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir;
    this.file = path.join(dir, LOCK_FILE);
    this.now = now;
    this.load();
  }

  load() {
    let raw = {};
    try { raw = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    this.data = clean(raw);
    return this.data;
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  /** The settings part, safe to show (no hash, no counters). */
  get config() {
    const { startup, idleMinutes, onPcLock, keepTasks, greeting } = this.data;
    return { startup, idleMinutes, onPcLock, keepTasks, greeting: { ...greeting }, hasPassword: this.hasPassword };
  }

  get hasPassword() { return !!this.data.password; }

  /** Changes settings (not the password); unknown keys are ignored. */
  set(patch = {}) {
    const next = { ...this.data };
    for (const k of ["startup", "idleMinutes", "onPcLock", "keepTasks"]) if (k in patch) next[k] = patch[k];
    if (patch.greeting) next.greeting = { ...this.data.greeting, ...patch.greeting };
    const password = this.data.password;
    this.data = { ...clean(next), password, failures: this.data.failures, nextTryAt: this.data.nextTryAt };
    this.save();
    return this.config;
  }

  async setPassword(secret) {
    const err = checkNewSecret(secret);
    if (err) throw new Error(err);
    this.data.password = await hashSecret(secret);
    this.data.failures = 0;
    this.data.nextTryAt = 0;
    this.save();
  }

  /** Forgets the password and turns every lock trigger off (Reset Ghost-Prime lock). */
  clearPassword() {
    this.data = { ...clean({ greeting: this.data.greeting }), password: null };
    this.save();
  }

  /** Milliseconds until the next try is allowed (0: now). */
  retryIn() { return Math.max(0, this.data.nextTryAt - this.now()); }

  /**
   * Checks a password, with the backoff: { ok, retryIn } — retryIn > 0 means this try wasn't
   * even checked (too soon after the last wrong ones). Counters survive restarts.
   */
  async checkPassword(secret) {
    const wait = this.retryIn();
    if (wait > 0) return { ok: false, retryIn: wait, throttled: true };
    if (!this.data.password) return { ok: false, retryIn: 0, error: "No password is set." };
    const ok = await verifySecret(secret, this.data.password);
    if (ok) {
      this.data.failures = 0;
      this.data.nextTryAt = 0;
    } else {
      this.data.failures += 1;
      this.data.nextTryAt = this.now() + backoffMs(this.data.failures);
    }
    try { this.save(); } catch {}
    return { ok, retryIn: ok ? 0 : this.retryIn(), failures: this.data.failures };
  }
}
