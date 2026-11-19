// ghost://studio: a code editor inside the browser. Open a folder, browse and search its files, edit
// them in Monaco, run a real shell in a terminal, see git's status, and ask Ghost-Prime about the code.
// Ideas from Ghost Studio (the separate IDE); written for this browser's plain-JS pages.
//
//   page       ui/studio.html (+ .js, .css), Monaco's AMD build and xterm, served from ghost://studio/…
//   requests   the page fetches ghost://studio/<action> with the per-launch token (like ghost://settings),
//              so no web page can read or write files through it
//   files      every path is resolved against the open project and must stay inside it (symlinks too);
//              deleting goes to the system trash
//   terminal   a real pty from a small Python helper (resizable); without Python, plain pipes
//   agent      src/studio-tools.js: the sidebar agent can list, read and search the open project, and
//              write a file or run a command only after the user approves that exact change
//
// Settings: settings.studio = { recent: [folder…], last: folder }.
import { overlayGradient } from "./browser-colours.js";
import { dialog, shell } from "electron";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn, execFile } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

const MAX_READ = 2_000_000; // bytes the editor opens
const SKIP = new Set([".git", "node_modules", "dist", "build", "out", ".next", ".cache", "__pycache__", ".venv", "vendor"]);
const UI_FILES = new Set(["studio.html", "studio.js", "studio.css", "ghost-prime.css", "fx-accent.css"]);
const TYPES = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html; charset=utf-8", ".json": "application/json", ".ttf": "font/ttf", ".svg": "image/svg+xml", ".map": "application/json" };

// The pty helper: forks a shell on a pseudo-terminal, copies bytes both ways, and takes "cols rows"
// lines on fd 3 to resize it.
const PTY_PY = `
import os, pty, sys, select, fcntl, termios, struct, signal
cols, rows, sh = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sh, [sh, "-i"])
def size(c, r): fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
size(cols, rows)
ctl = b""
while True:
    try: r, _, _ = select.select([fd, 0, 3], [], [])
    except InterruptedError: continue
    if fd in r:
        try: d = os.read(fd, 65536)
        except OSError: break
        if not d: break
        os.write(1, d)
    if 0 in r:
        d = os.read(0, 65536)
        if not d: break
        os.write(fd, d)
    if 3 in r:
        d = os.read(3, 1024)
        if not d: continue
        ctl += d
        while b"\\n" in ctl:
            line, ctl = ctl.split(b"\\n", 1)
            try:
                c, rr = map(int, line.split()); size(c, rr); os.kill(pid, signal.SIGWINCH)
            except Exception: pass
try: os.kill(pid, signal.SIGHUP)
except Exception: pass
`;

const hasPython = () => new Promise((resolve) => execFile("python3", ["-c", "import pty"], (err) => resolve(!err)));

/** A path inside root, or null. Resolves symlinks so a link can't point the editor outside the project. */
export function inside(root, rel = "") {
  if (!root) return null;
  const abs = path.resolve(root, String(rel ?? "").replace(/^[/\\]+/, ""));
  const within = (p, r) => p === r || p.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
  if (!within(abs, root)) return null;
  try {
    const realRoot = fs.realpathSync(root);
    // A symlink at the path itself must resolve inside the project; a dangling one (existsSync is false
    // for it) would otherwise be written through to wherever it points.
    const link = (() => { try { return fs.lstatSync(abs).isSymbolicLink(); } catch { return false; } })();
    if (link && !within(fs.realpathSync(abs), realRoot)) return null; // realpathSync throws for a dangling link: refused too
    let probe = abs; // the nearest part that exists (a new file's folder)
    while (!fs.existsSync(probe) && probe !== root) probe = path.dirname(probe);
    if (!within(fs.realpathSync(probe), realRoot)) return null;
  } catch { return null; }
  return abs;
}

const relOf = (root, abs) => path.relative(root, abs).split(path.sep).join("/");
const looksBinary = (buf) => buf.subarray(0, 8000).includes(0);

/** Matching lines in the project: plain text or /regex/ (case-insensitive unless it has capitals). */
export async function searchFiles(root, query, { maxHits = 300, maxFiles = 6000 } = {}) {
  const q = String(query ?? "").trim();
  if (!q) return { hits: [], files: 0, truncated: false };
  let re;
  const m = /^\/(.+)\/([a-z]*)$/.exec(q);
  try { re = m ? new RegExp(m[1], m[2].includes("i") ? "i" : "") : new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), /[A-Z]/.test(q) ? "" : "i"); }
  catch { throw new Error("That pattern isn't a valid regular expression."); }
  const hits = [];
  let files = 0, truncated = false;
  const walk = async (dir) => {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (hits.length >= maxHits || files >= maxFiles) { truncated = true; return; }
      if (e.name.startsWith(".") && e.name !== ".github") { if (e.isDirectory()) continue; }
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name)) await walk(abs); continue; }
      if (!e.isFile()) continue;
      files++;
      let buf;
      try { const st = await fsp.stat(abs); if (st.size > 1_000_000) continue; buf = await fsp.readFile(abs); } catch { continue; }
      if (looksBinary(buf)) continue;
      const lines = buf.toString("utf8").split("\n");
      for (let i = 0; i < lines.length && hits.length < maxHits; i++) {
        const col = lines[i].search(re);
        if (col >= 0) hits.push({ path: relOf(root, abs), line: i + 1, col: col + 1, text: lines[i].slice(0, 240) });
      }
    }
  };
  await walk(root);
  return { hits, files, truncated: truncated || hits.length >= maxHits };
}

export function setupStudio({ settings, saveSettings, kit, uiDir, nodeModules, win, ask, theme }) {
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  const st = () => (settings.studio ??= { recent: [], last: null });
  let root = (() => { const l = st().last; try { return l && fs.statSync(l).isDirectory() ? l : null; } catch { return null; } })();
  const terms = new Map(); // id → { proc, buf: [{ seq, data }], seq, waiters, exited }
  let termSeq = 0;

  function openProject(dir) {
    const abs = path.resolve(String(dir ?? ""));
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error("That folder doesn't exist.");
    if (abs === path.parse(abs).root || abs === os.homedir()) throw new Error("Open a project folder, not your whole home folder or drive.");
    root = abs;
    const s = st();
    s.recent = [abs, ...(s.recent ?? []).filter((p) => p !== abs)].slice(0, 8);
    s.last = abs;
    saveSettings();
    for (const id of [...terms.keys()]) killTerm(id); // terminals belong to the project they started in
    return info();
  }
  const info = () => ({ root, name: root ? path.basename(root) : null, recent: (st().recent ?? []).filter((p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } }) });

  async function list(rel = "") {
    const abs = inside(root, rel);
    if (!abs) throw new Error("Not in the project.");
    const entries = await fsp.readdir(abs, { withFileTypes: true });
    return entries.filter((e) => e.name !== ".git" && (e.isDirectory() || e.isFile()))
      .map((e) => ({ name: e.name, path: relOf(root, path.join(abs, e.name)), dir: e.isDirectory(), heavy: e.isDirectory() && SKIP.has(e.name) }))
      .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.dir ? -1 : 1));
  }

  async function read(rel) {
    const abs = inside(root, rel);
    if (!abs) throw new Error("Not in the project.");
    const stat = await fsp.stat(abs);
    if (!stat.isFile()) throw new Error("Not a file.");
    if (stat.size > MAX_READ) return { path: relOf(root, abs), tooBig: true, size: stat.size };
    const buf = await fsp.readFile(abs);
    if (looksBinary(buf)) return { path: relOf(root, abs), binary: true, size: stat.size };
    return { path: relOf(root, abs), text: buf.toString("utf8"), size: stat.size, mtime: stat.mtimeMs };
  }

  async function write(rel, text) {
    const abs = inside(root, rel);
    if (!abs) throw new Error("Not in the project.");
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, String(text ?? ""));
    const stat = await fsp.stat(abs);
    return { path: relOf(root, abs), size: stat.size, mtime: stat.mtimeMs };
  }

  async function create(rel, dir) {
    const abs = inside(root, rel);
    if (!abs) throw new Error("Not in the project.");
    if (fs.existsSync(abs)) throw new Error("Something with that name is already there.");
    if (dir) await fsp.mkdir(abs, { recursive: true });
    else { await fsp.mkdir(path.dirname(abs), { recursive: true }); await fsp.writeFile(abs, ""); }
    return { path: relOf(root, abs) };
  }

  async function rename(from, to) {
    const a = inside(root, from), b = inside(root, to);
    if (!a || !b || a === root) throw new Error("Not in the project.");
    if (fs.existsSync(b)) throw new Error("Something with that name is already there.");
    await fsp.mkdir(path.dirname(b), { recursive: true });
    await fsp.rename(a, b);
    return { path: relOf(root, b) };
  }

  async function remove(rel) {
    const abs = inside(root, rel);
    if (!abs || abs === root) throw new Error("Not in the project.");
    await shell.trashItem(abs); // to the trash, so it can be put back
    return { ok: true };
  }

  const git = (args) => new Promise((resolve) => execFile("git", ["-C", root, ...args], { timeout: 8000, maxBuffer: 4_000_000 }, (err, out) => resolve(err ? null : out)));
  async function gitStatus() {
    if (!root) return { repo: false };
    const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branch == null) return { repo: false };
    const out = (await git(["status", "--porcelain=v1", "-uall"])) ?? "";
    const files = out.split("\n").filter(Boolean).slice(0, 500).map((l) => ({ code: l.slice(0, 2).trim() || "?", path: l.slice(3).replace(/^"|"$/g, "").split(" -> ").pop() }));
    return { repo: true, branch: branch.trim(), files };
  }
  async function gitDiff(rel) {
    const abs = inside(root, rel);
    if (!abs) throw new Error("Not in the project.");
    const head = await git(["show", `HEAD:${relOf(root, abs)}`]);
    return { path: relOf(root, abs), head: head ?? "" };
  }

  // ---------- Terminals ----------
  async function startTerm({ cols = 100, rows = 28 } = {}) {
    if (!root) throw new Error("Open a project first.");
    const id = `t${++termSeq}`;
    const sh = process.env.SHELL || (process.platform === "win32" ? "powershell.exe" : "/bin/bash");
    const env = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", GHOST_STUDIO: "1" };
    for (const k of Object.keys(env)) if (/^(ELECTRON_|GP_|CLAUDECODE|CLAUDE_CODE_)/.test(k)) delete env[k]; // the browser's own switches stay out of the user's shell
    const pty = process.platform !== "win32" && (await hasPython());
    const proc = pty
      ? spawn("python3", ["-c", PTY_PY, String(cols | 0), String(rows | 0), sh], { cwd: root, env, stdio: ["pipe", "pipe", "pipe", "pipe"] })
      : spawn(sh, [], { cwd: root, env, stdio: "pipe" });
    const t = { id, proc, pty, buf: [], seq: 0, size: 0, waiters: new Set(), exited: null, dec: new StringDecoder("utf8") };
    const push = (data) => {
      if (!data) return;
      t.buf.push({ seq: ++t.seq, data });
      t.size += data.length;
      while (t.size > 400_000 && t.buf.length > 1) t.size -= t.buf.shift().data.length; // keep the last ~400 kB
      for (const w of t.waiters) w();
    };
    proc.stdout.on("data", (d) => push(t.dec.write(d)));
    proc.stderr.on("data", (d) => push(d.toString("utf8")));
    proc.on("exit", (code) => { t.exited = code ?? 0; push(`\r\n[process exited${code ? ` with code ${code}` : ""}]\r\n`); });
    proc.on("error", (e) => { t.exited = -1; push(`\r\n[could not start the shell: ${e.message}]\r\n`); });
    terms.set(id, t);
    if (!pty) push("[no Python pty on this computer: a plain shell without line editing]\r\n");
    return { id, pty };
  }
  const term = (id) => { const t = terms.get(id); if (!t) throw new Error("That terminal has closed."); return t; };
  function termWrite(id, data) { const t = term(id); if (t.exited == null) t.proc.stdin.write(t.pty ? data : String(data).replace(/\r/g, "\n")); return { ok: true }; }
  function termResize(id, cols, rows) { const t = term(id); if (t.pty && t.exited == null) t.proc.stdio[3]?.write(`${cols | 0} ${rows | 0}\n`); return { ok: true }; }
  async function termRead(id, since = 0) {
    const t = term(id);
    const fresh = () => t.buf.filter((c) => c.seq > since);
    if (!fresh().length && t.exited == null) {
      await new Promise((resolve) => { const done = () => { t.waiters.delete(done); clearTimeout(timer); resolve(); }; const timer = setTimeout(done, 20_000); t.waiters.add(done); });
    }
    const chunks = fresh();
    return { data: chunks.map((c) => c.data).join(""), seq: chunks.at(-1)?.seq ?? Math.max(since, t.seq), exited: t.exited };
  }
  function killTerm(id) {
    const t = terms.get(id);
    if (!t) return { ok: true };
    terms.delete(id);
    try { t.proc.kill("SIGHUP"); } catch {}
    for (const w of t.waiters) w();
    return { ok: true };
  }

  /** Runs one command for the agent (after its approval): output and exit code, at most 2 minutes. */
  function run(command, { timeoutMs = 120_000 } = {}) {
    if (!root) return Promise.reject(new Error("No Studio project is open."));
    return new Promise((resolve) => {
      const sh = process.platform === "win32" ? "cmd.exe" : "/bin/bash";
      const args = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-lc", command];
      const env = { ...process.env };
      for (const k of Object.keys(env)) if (/^(ELECTRON_|GP_|CLAUDECODE|CLAUDE_CODE_)/.test(k)) delete env[k];
      const p = spawn(sh, args, { cwd: root, env });
      let out = "";
      const add = (d) => { out += d; if (out.length > 60_000) out = out.slice(-60_000); };
      p.stdout.on("data", add); p.stderr.on("data", add);
      const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch {} add("\n[stopped after 2 minutes]"); }, timeoutMs);
      p.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? -1, output: out }); });
      p.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, output: e.message }); });
    });
  }

  // ---------- ghost://studio ----------
  const file = (abs) => {
    try { return new Response(fs.readFileSync(abs), { headers: { "content-type": TYPES[path.extname(abs)] ?? "application/octet-stream", "cache-control": "max-age=3600" } }); }
    catch { return new Response("Not found", { status: 404 }); }
  };
  // Static parts of the page, no token needed (they're the browser's own read-only files).
  function asset(url) {
    const p = decodeURIComponent(url.pathname);
    let m;
    if ((m = /^\/ui\/([\w.-]+)$/.exec(p)) && UI_FILES.has(m[1])) return file(path.join(uiDir, m[1]));
    if ((m = /^\/vs\/(.+)$/.exec(p))) {
      const base = path.join(nodeModules, "monaco-editor", "min", "vs");
      const abs = path.resolve(base, m[1]);
      return abs.startsWith(base + path.sep) ? file(abs) : new Response("Not found", { status: 404 });
    }
    if ((m = /^\/xterm\/(xterm\.js|xterm\.css|addon-fit\.js)$/.exec(p))) {
      const where = { "xterm.js": "@xterm/xterm/lib/xterm.js", "xterm.css": "@xterm/xterm/css/xterm.css", "addon-fit.js": "@xterm/addon-fit/lib/addon-fit.js" }[m[1]];
      return file(path.join(nodeModules, ...where.split("/")));
    }
    return null;
  }

  async function page(url, { action, form }) {
    if (url.host !== "studio") return null;
    if (action === "ui" || action === "vs" || action === "xterm") return asset(url);
    const P = (k) => (form ? form.get(k) : null) ?? url.searchParams.get(k) ?? "";
    if (!action) {
      // (A ?dir= parameter used to switch the project here on a plain GET: any web page could do it with an
      // <img>. Opening a project is a tokened POST to /open, from the page or the CLI.)
      let htmlText = fs.readFileSync(path.join(uiDir, "studio.html"), "utf8");
      const boot = { token: kit.token, theme: theme() === "day" ? "day" : "night", grad: overlayGradient(), ...info() }; // grad: the browser gradient (electron/browser-colours.js)
      htmlText = htmlText.replace("/*BOOT*/null", JSON.stringify(boot).replace(/</g, "\\u003c"));
      return new Response(htmlText, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY" } });
    }
    try {
      switch (action) {
        case "info": return json(info());
        case "pick": {
          const r = await dialog.showOpenDialog(win(), { title: "Open a project folder", properties: ["openDirectory"] });
          if (r.canceled || !r.filePaths[0]) return json({ canceled: true });
          return json(openProject(r.filePaths[0]));
        }
        case "open": return json(openProject(P("dir")));
        case "list": return json({ entries: await list(P("path")) });
        case "read": return json(await read(P("path")));
        case "write": return json(await write(P("path"), P("text")));
        case "create": return json(await create(P("path"), P("dir") === "1"));
        case "rename": return json(await rename(P("from"), P("to")));
        case "delete": return json(await remove(P("path")));
        case "search": if (!root) throw new Error("Open a project first."); return json(await searchFiles(root, P("q")));
        case "git": return json(await gitStatus());
        case "head": return json(await gitDiff(P("path")));
        case "term-start": return json(await startTerm({ cols: Number(P("cols")) || 100, rows: Number(P("rows")) || 28 }));
        case "term-write": return json(termWrite(P("id"), P("data")));
        case "term-resize": return json(termResize(P("id"), Number(P("cols")), Number(P("rows"))));
        case "term-read": return json(await termRead(P("id"), Number(P("since")) || 0));
        case "term-kill": return json(killTerm(P("id")));
        case "ask": {
          const q = P("q").trim();
          if (!q) throw new Error("Ask something first.");
          const where = P("path") ? ` The open file is ${P("path")}${P("sel") ? ` (selected: lines ${P("sel")})` : ""}.` : "";
          ask(`${q}\n\n(Asked from Ghost Studio: the project is ${root}.${where} Use the studio_* tools to look at the code; writing a file or running a command shows me the change first.)`);
          return json({ ok: true });
        }
        default: return json({ error: "Unknown action." }, 404);
      }
    } catch (e) {
      return json({ error: String(e?.message ?? e).split("\n")[0] }, 400);
    }
  }

  return {
    page,
    get root() { return root; },
    info, list, read, write, run, open: openProject,
    search: (q, o) => (root ? searchFiles(root, q, o) : Promise.reject(new Error("No Studio project is open."))),
    stop() { for (const id of [...terms.keys()]) killTerm(id); },
  };
}
