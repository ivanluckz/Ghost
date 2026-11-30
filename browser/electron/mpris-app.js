// The Spotify desktop app on Linux, for the now-playing player: it says what it plays over MPRIS (D-Bus), read here
// with busctl every second while it runs, and takes the player's controls the same way. Linux only; nothing runs
// where there's no busctl. Only one Ghost-Prime process watches it (each profile or incognito window is a process
// of its own and would otherwise show its own player for the app): the one holding a small lock file.
//   watchSpotifyApp({ every = 1000, enabled = true, lock = createOwnerLock() }) → EventEmitter "state" (null | state)
//     with .act(action, arg) → Promise<sent: boolean>, .raise(), .stop(). enabled may be a function, asked every tick.
//   state: { title, artist, artists, album, artwork, playing, position, duration (s), rate: 1, at (ms: when position
//     was read), host: "open.spotify.com", app: true, tabId: null, url, trackId, volume (0..1), shuffle, loop ("None" |
//     "Track" | "Playlist"), canSeek, canPrev, canNext }; trackId, volume, shuffle and loop are null when not known.
//   actions: toggle, play, pause, nexttrack, previoustrack, seekto (s), volume (0..1), shuffle (true/false),
//     repeat ("None" | "Track" | "Playlist"); anything else, or a bad argument, is ignored.
//   createOwnerLock({ file, pid }) → { owns(), release() }: which process watches.
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const NAME = "org.mpris.MediaPlayer2.spotify", PATH = "/org/mpris/MediaPlayer2", PLAYER = "org.mpris.MediaPlayer2.Player";
const NO_TRACK = "/org/mpris/MediaPlayer2/TrackList/NoTrack"; // MPRIS's id for "no track"
const LOOPS = ["None", "Track", "Playlist"];
const BUSCTL = ["/usr/bin/busctl", "/bin/busctl"].find((p) => fs.existsSync(p));
// What one read asks for, in this order: busctl prints a JSON line per property and parseMpris goes by position.
export const PROPS = ["Metadata", "PlaybackStatus", "Position", "Volume", "Shuffle", "LoopStatus", "CanSeek", "CanGoNext", "CanGoPrevious"];

// busctl --user …args → { ok, stdout, stderr }, within 2 s; never throws. No colours in its JSON whatever the env says.
function busctl(args) {
  return new Promise((resolve) => {
    if (!BUSCTL) return resolve({ ok: false, stdout: "", stderr: "no busctl" });
    try {
      execFile(BUSCTL, ["--user", ...args], { timeout: 2000, env: { ...process.env, SYSTEMD_COLORS: "0" } },
        (err, stdout, stderr) => resolve({ ok: !err, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }));
    } catch (err) { resolve({ ok: false, stdout: "", stderr: String(err?.message ?? err) }); }
  });
}

const str = (v) => (typeof v === "string" ? v : "");
const secs = (us) => (Number.isFinite(us) && us > 0 ? us / 1e6 : 0); // µs → s; nonsense → 0
const bool = (v, otherwise) => (typeof v === "boolean" ? v : otherwise);

/** A D-Bus object path: "/" alone, or "/"-led runs of A-Z a-z 0-9 _ ("/com/spotify/track/0AYMRvZbMZ5hkcX4NtFINU"). */
export const isObjectPath = (s) => typeof s === "string" && /^(\/|(\/[A-Za-z0-9_]+)+)$/.test(s);

/** busctl --json=short get-property output, a JSON line per property in PROPS order (the older 3-line read of
 *  Metadata, PlaybackStatus and Position works too; what's missing reads as unknown) → a state, or null. */
export function parseMpris(out) {
  const lines = String(out ?? "").trim().split("\n");
  const [meta, status, pos, volume, shuffle, loop, canSeek, canNext, canPrev] = PROPS.map((_, i) => { try { return JSON.parse(lines[i]).data; } catch { return undefined; } });
  if (!meta || typeof meta !== "object" || Array.isArray(meta) || !status || typeof status !== "string") return null;
  const v = (k) => meta[k]?.data;
  const title = str(v("xesam:title"));
  if (!title && status === "Stopped") return null;
  const a = v("xesam:artist"), artists = (Array.isArray(a) ? a : [a]).filter((x) => typeof x === "string" && x);
  const art = str(v("mpris:artUrl")), id = v("mpris:trackid"), duration = secs(v("mpris:length"));
  return {
    title, artist: artists.join(", "), artists, album: str(v("xesam:album")), artwork: /^https:\/\//.test(art) ? art : null,
    playing: status === "Playing", position: Math.min(secs(pos), duration || Infinity), duration, rate: 1, at: null,
    host: "open.spotify.com", app: true, tabId: null, url: str(v("xesam:url")) || null,
    trackId: isObjectPath(id) && id !== NO_TRACK ? id : null, // SetPosition needs it; older apps sent "spotify:track:…"
    volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : null,
    shuffle: bool(shuffle, null), loop: LOOPS.includes(loop) ? loop : null,
    canSeek: bool(canSeek, true), canPrev: bool(canPrev, true), canNext: bool(canNext, true),
  };
}

// The busctl argv (what follows `busctl --user`) for a method on the player, or for setting one of its properties.
const call = (method, ...args) => ["call", NAME, PATH, PLAYER, method, ...args];
const set = (prop, type, value) => ["set-property", NAME, PATH, PLAYER, prop, type, String(value)];

// Where the song is now: the position last read, moved on by the time since it was read if it's playing.
function projected(s, now) {
  const dur = Number(s.duration) > 0 ? Number(s.duration) : 0;
  const p = (Number(s.position) || 0) + (s.playing && Number.isFinite(s.at) ? (Math.max(0, now - s.at) / 1000) * (Number(s.rate) || 1) : 0);
  return dur ? Math.min(p, dur) : p;
}

/** The argv to go `sec` seconds into the song: SetPosition on the track's id, kept between 0 and half a second
 *  before the end (the very end would move on to the next song). With no usable id, Seek by the distance from where
 *  the song is now ("--" so a negative offset isn't read as an option). null when it can't, or there's nothing to do. */
export function seekArgs(state, sec, now = Date.now()) {
  if (!state || state.canSeek === false || typeof sec !== "number" || !Number.isFinite(sec)) return null;
  const dur = Number(state.duration) > 0 ? Number(state.duration) : 0;
  const to = Math.max(0, dur ? Math.min(sec, dur - 0.5) : sec);
  if (isObjectPath(state.trackId) && state.trackId !== NO_TRACK) {
    const us = Math.round(to * 1e6);
    return Number.isSafeInteger(us) ? call("SetPosition", "ox", state.trackId, String(us)) : null;
  }
  const off = Math.round((to - projected(state, now)) * 1e6);
  return off && Number.isSafeInteger(off) ? call("Seek", "x", "--", String(off)) : null;
}

/** The argv to set the app's volume (0..1), shuffle (true/false) or repeat ("None" | "Track" | "Playlist"); null for anything else. */
export const volumeArgs = (v) => (typeof v === "number" && v >= 0 && v <= 1 ? set("Volume", "d", v) : null);
export const shuffleArgs = (b) => (typeof b === "boolean" ? set("Shuffle", "b", b) : null);
export const repeatArgs = (mode) => (LOOPS.includes(mode) ? set("LoopStatus", "s", mode) : null);

const METHODS = { toggle: "PlayPause", play: "Play", pause: "Pause", nexttrack: "Next", previoustrack: "Previous" };
/** An action of the player (seekto works from `state`, the last one read) → its argv, or null to ignore it. */
export function actArgs(state, action, arg, now = Date.now()) {
  if (typeof action === "string" && Object.hasOwn(METHODS, action)) return call(METHODS[action]);
  if (action === "seekto") return seekArgs(state, arg, now);
  if (action === "volume") return volumeArgs(arg);
  if (action === "shuffle") return shuffleArgs(arg);
  if (action === "repeat") return repeatArgs(arg);
  return null;
}

/** The bus read: one busctl call for every property → its output in PROPS order, or null (no app, no answer).
 *  busctl stops at the first property the app refuses (an older Spotify may lack one) and fails the call; that
 *  property is then left out of later reads and reads as unknown, so the rest still shows. Once the app has gone
 *  (it may come back updated) every property is asked for again. exec is for tests. */
export function busReader(exec = busctl) {
  const skip = new Set();
  return async () => {
    const props = PROPS.filter((p) => !skip.has(p));
    const { ok, stdout, stderr } = (await exec(["--json=short", "get-property", NAME, PATH, PLAYER, ...props])) ?? {};
    const lines = String(stdout ?? "").split("\n").filter((l) => l.trim());
    if (!ok) {
      const at = props.indexOf(/Failed to get property (\w+) on interface/.exec(String(stderr ?? ""))?.[1]);
      if (at === 0) skip.clear(); // not even the first one: the app isn't there
      if (at < 2 || at !== lines.length) return null; // no answer, or no title or status: nothing to show
      skip.add(props[at]); // it answered everything before this one
    }
    if (lines.length < 2) return null;
    const got = new Map(props.map((p, i) => [p, lines[i]]));
    return PROPS.map((p) => got.get(p) ?? "{}").join("\n");
  };
}

// A process's state letter and when it started (clock ticks after boot: with the pid, that tells it apart from a
// later process given the same number), from /proc/<pid>/stat. null where there's no /proc.
function procStat(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const f = stat.slice(stat.lastIndexOf(")") + 2).split(" "); // after "pid (name) ": field 3 on
    return { state: f[0], start: /^\d+$/.test(f[19] ?? "") ? f[19] : null };
  } catch { return null; }
}

// The lock file says "<pid> <start>" (or just "<pid>") → { pid, start }, or null when it says anything else.
function readLock(text) {
  const m = /^\s*(\d{1,10})(?:[ \t]+(\d{1,20}))?\s*$/.exec(text);
  const pid = m ? Number(m[1]) : 0;
  return pid >= 1 && pid <= 2 ** 31 - 1 ? { pid, start: m[2] ?? null } : null;
}

// Still running? kill(pid, 0) sends nothing, it only asks: ESRCH is gone, EPERM is someone else's (so alive). A
// zombie has exited too, and the same pid with another start time is a newer process given the old one's number.
function alive({ pid, start }) {
  try { process.kill(pid, 0); } catch (err) { if (err.code === "ESRCH") return false; }
  const p = procStat(pid);
  return !p || (p.state !== "Z" && p.state !== "X" && !(start && p.start && p.start !== start));
}

/** Which Ghost-Prime process watches the app: the one whose pid is in `file`. owns() takes the file when it's
 *  missing, unreadable, ours, nonsense or left by a process that's gone (writing ours in it) and says whether this
 *  process holds it. release() deletes it, only if it's ours. Several processes deciding at once settle on one. */
// The lock's folder: the user's own runtime folder (XDG_RUNTIME_DIR, only they can write there), else ~/.cache: never
// the shared /tmp, where another user could plant a file (or a pipe) with that name first.
function lockDir() {
  const r = process.env.XDG_RUNTIME_DIR;
  try { if (r && fs.statSync(r).isDirectory()) return r; } catch {}
  return path.join(os.homedir(), ".cache");
}
// Reads the lock without following a link or blocking on a pipe; only a small regular file of ours counts (anything
// else throws, code "EFOREIGN", and the caller watches anyway).
function readOwn(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || (process.getuid && st.uid !== process.getuid()) || st.size > 128) throw Object.assign(new Error("not our lock file"), { code: "EFOREIGN" });
    const buf = Buffer.alloc(128);
    return buf.toString("utf8", 0, fs.readSync(fd, buf, 0, 128, 0));
  } finally { fs.closeSync(fd); }
}

export function createOwnerLock({ file = path.join(lockDir(), `ghost-prime-spotify-${process.getuid?.() ?? "user"}.lock`), pid = process.pid } = {}) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); } catch {}
  let mine = null;
  const text = () => { if (mine === null) { const s = procStat(pid)?.start; mine = s ? `${pid} ${s}\n` : `${pid}\n`; } return mine; };
  // Ours, only if there's no file ("wx": another process may have made one meanwhile) → "ok" | "taken" | "error".
  const create = () => {
    try { fs.writeFileSync(file, text(), { flag: "wx", mode: 0o600 }); return "ok"; }
    catch (err) { return err.code === "EEXIST" ? "taken" : "error"; }
  };
  const replace = () => { try { fs.unlinkSync(file); } catch (err) { if (err.code !== "ENOENT") return "error"; } return create(); };
  function owns() {
    for (let tries = 0; tries < 3; tries++) {
      let raw;
      try { raw = readOwn(file); } catch (err) {
        if (err.code !== "ENOENT") return true; // unreadable: a broken file mustn't stop the player
        if (create() !== "taken") return true; // ours now (or files can't be made there: watch anyway)
        continue; // another process made it first: read that
      }
      const held = readLock(raw);
      if (held && held.pid !== pid && alive(held)) return false; // another live process watches
      if (held?.pid === pid && raw === text()) return true;
      // Ours written another way, nonsense, or its process is gone: ours goes in (watching anyway if it can't).
      if (replace() !== "taken") return true;
    }
    return false;
  }
  function release() {
    try { if (readLock(readOwn(file))?.pid === pid) fs.unlinkSync(file); } catch {}
  }
  return { owns, release };
}

// What counts as a change worth sending: the position only by the whole second (it moves every read), the read time not at all.
const sigOf = (s) => JSON.stringify(s && { ...s, at: 0, position: Math.round(s.position), volume: s.volume == null ? null : Math.round(s.volume * 1000) / 1000 });

/** Polls the app (read, every `every` ms) while enabled and this process holds the lock. One read at a time (a tick
 *  is skipped while one is out); a failed read keeps what's shown, three in a row show nothing. After an action it
 *  reads again 150 ms on, so the player shows the change. read and run (argv → Promise) are for tests. */
export function watchSpotifyApp({ every = 1000, enabled = true, lock, read, run = busctl } = {}) {
  const em = new EventEmitter();
  em.act = async () => false; em.raise = async () => {}; em.stop = () => {};
  if (!read && (process.platform !== "linux" || !BUSCTL)) return em;
  lock ??= createOwnerLock();
  read ??= busReader();
  const on = () => { try { return (typeof enabled === "function" ? enabled() : enabled) !== false; } catch { return false; } };
  const send = (argv) => { try { return Promise.resolve(run(argv)).catch(() => null); } catch { return Promise.resolve(null); } };
  const letGo = () => { try { lock.release(); } catch {} };
  let last = sigOf(null), cur = null, fails = 0, busy = false, again = false, held = false, stopped = false, soon = null;
  const show = (s) => { const sig = sigOf(s); if (sig !== last) { last = sig; em.emit("state", s); } };
  const none = () => { cur = null; fails = 0; show(null); }; // sends null only if a state was showing

  async function poll() {
    if (!on()) { if (held) { held = false; letGo(); } return none(); }
    try { held = lock.owns(); } catch { held = true; } // a lock that breaks doesn't stop the player
    if (!held) return none(); // another Ghost-Prime process watches the app
    const t0 = Date.now();
    let out = null;
    try { out = await read(); } catch {}
    if (stopped || !on()) return;
    if (!out) { if (++fails >= 3) { cur = null; show(null); } return; } // one missed read keeps what's showing
    fails = 0;
    cur = parseMpris(out);
    if (cur) cur.at = Math.round((t0 + Date.now()) / 2); // when the position was read, for the lyrics' clock
    show(cur);
  }
  async function tick() {
    if (stopped || busy) return;
    busy = true;
    try { await poll(); } catch (err) { console.warn("[spotify app]", err?.message ?? err); }
    busy = false;
    if (again && !stopped) { again = false; tick(); }
  }
  const refresh = () => { if (busy) again = true; else tick(); }; // a read now, or right after the one that's out

  em.act = async (action, arg) => {
    if (stopped || !on()) return false;
    const argv = actArgs(cur, action, arg);
    if (!argv) return false;
    await send(argv);
    if (!stopped) { clearTimeout(soon); soon = setTimeout(refresh, 150); soon.unref?.(); }
    return true;
  };
  em.raise = () => (stopped || !on() ? Promise.resolve(null) : send(["call", NAME, PATH, "org.mpris.MediaPlayer2", "Raise"]));
  process.once("exit", letGo);
  const timer = setInterval(tick, every);
  timer.unref?.();
  em.stop = () => { stopped = true; clearInterval(timer); clearTimeout(soon); process.off("exit", letGo); letGo(); };
  tick();
  return em;
}
