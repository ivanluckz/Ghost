// The `ghost` CLI (cli/ in the monorepo) drives this browser's Studio (ghost://studio) and agent the same way
// it drives Ghost Studio: newline-delimited JSON frames over a private local socket (cli/src/frames.js).
//
//   socket    <XDG_RUNTIME_DIR or userData>/ghost-browser/ghost.sock (mode 0600; a named pipe on Windows).
//             Never TCP, so nothing on the network or in a web page can reach it.
//   token     <userData>/cli.token (0600), new on every start; the first frame must be hello{token}.
//   found by  <appData>/Ghost-Prime Link/browser-cli.json { sock, tokenFile, pid } (0600), beside the PC app's
//             bridge.json, removed on quit.
//   frames    hello → ready · ask → event… (the run) · answer (an approval card) · stop · open (a folder or
//             file in Studio) · browse (a tab) · status · layout ("code" shows Studio).
//
// Risky steps still show their approval card in the sidebar; the terminal can answer it too. Off with
// Settings → AI & agent → "Let the ghost CLI use this browser" (settings.cliServer, on by default).
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";

export const PROTOCOL = 1;
const MAX_LINE = 2_000_000;
export const cliFile = (appData) => path.join(appData, "Ghost-Prime Link", "browser-cli.json");

const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

/** Where a path should open in Studio: { root, file|null }. A file opens with its git root (or its folder). */
export function projectFor(target) {
  const abs = path.resolve(String(target ?? ""));
  const st = fs.statSync(abs); // throws for a missing path
  if (st.isDirectory()) return { root: abs, file: null };
  let dir = path.dirname(abs);
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) { dir = d; break; }
    if (path.dirname(d) === d) break;
  }
  return { root: dir, file: path.relative(dir, abs).split(path.sep).join("/") };
}

/** One agent event → the CLI's event frame fields (cli/src/frames.js describeEvent), or null to skip. */
export function toCliEvent(e) {
  switch (e.type) {
    case "text": return e.text ? { kind: "text", text: e.text.endsWith("\n") ? e.text : `${e.text}\n` } : null;
    case "tool_start": return ["ask_user", "request_approval"].includes(e.name) ? null : { kind: "tool_start", name: e.name, input: e.input ?? {} };
    case "tool_end": return e.isError ? { kind: "tool_end", id: e.name ?? e.id, isError: true, preview: String(e.preview ?? "") } : null;
    case "approval": return { kind: "approval", approvalId: e.id, req: { kind: e.perm?.category ?? (e.kind === "studio" ? "studio" : "approve"), title: String(e.action ?? "Approve this?"), detail: String(e.details ?? "") } };
    case "ask": return { kind: "text", text: `\n? ${e.question} (answer it in the browser's sidebar)\n` };
    case "auto-approved": return { kind: "text", text: `  ✓ Full mode approved: ${e.action}\n` };
    case "injection": return { kind: "injection", source: e.source, kinds: e.kinds ?? [] };
    case "result": return e.subtype === "success" || e.subtype === "stopped"
      ? { kind: "result", turns: e.num_turns ?? e.turns ?? 1, cost: e.total_cost_usd ?? null, stopped: e.subtype === "stopped" }
      : { kind: "error", message: `stopped early: ${String(e.subtype ?? "error").replace(/_/g, " ")}` };
    case "error": return { kind: "error", message: String(e.message ?? "error").split("\n")[0] };
    default: return null;
  }
}

export class CliServer {
  /**
   * host: { run(text) → bool (false: busy), stop(), answer(id, ok), running() → bool, studio: { root, open(dir) },
   *         showStudio({ file, line }), browse(url) → tab id, tabs() → count, version }
   */
  constructor({ userData, appData, host }) {
    Object.assign(this, { userData, appData, host });
    this.clients = new Set();
    this.server = null;
    this.run = null; // { id, client }: the run a CLI started, until its result
    this.approvals = new Set(); // approval cards waiting (their ids), so the terminal can answer them
  }

  get tokenFile() { return path.join(this.userData, "cli.token"); }
  get sockPath() {
    if (process.platform === "win32") return `\\\\.\\pipe\\ghost-browser-${process.env.USERNAME || "user"}`;
    // GP_CLI_SOCK_DIR: tests keep the socket out of the real runtime folder.
    const rt = process.env.GP_CLI_SOCK_DIR || (process.env.XDG_RUNTIME_DIR && fs.existsSync(process.env.XDG_RUNTIME_DIR) ? process.env.XDG_RUNTIME_DIR : this.userData);
    return path.join(rt, "ghost-browser", "ghost.sock");
  }
  get listening() { return !!this.server?.listening; }

  async start() {
    if (this.listening) return;
    this.token = randomBytes(24).toString("base64url");
    fs.mkdirSync(this.userData, { recursive: true });
    fs.writeFileSync(this.tokenFile, this.token + "\n", { mode: 0o600 });
    try { fs.chmodSync(this.tokenFile, 0o600); } catch {}
    const sock = this.sockPath;
    if (process.platform !== "win32") {
      fs.mkdirSync(path.dirname(sock), { recursive: true, mode: 0o700 });
      try { fs.chmodSync(path.dirname(sock), 0o700); } catch {}
      if (fs.existsSync(sock)) {
        // Another browser of this profile answering? Leave it be. A stale file from a crash: remove it.
        const alive = await new Promise((r) => { const c = net.connect(sock, () => { c.destroy(); r(true); }); c.on("error", () => r(false)); });
        if (alive) throw new Error("another Ghost-Prime Browser already serves the CLI");
        fs.rmSync(sock, { force: true });
      }
    }
    this.server = net.createServer((c) => this.#client(c));
    await new Promise((resolve, reject) => { this.server.once("error", reject); this.server.listen(sock, () => { this.server.off("error", reject); resolve(); }); });
    if (process.platform !== "win32") try { fs.chmodSync(sock, 0o600); } catch {}
    const file = cliFile(this.appData);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ name: "ghost-prime-browser", sock, tokenFile: this.tokenFile, pid: process.pid, protocol: PROTOCOL }, null, 2), { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch {}
  }

  async stop() {
    for (const c of this.clients) c.sock.destroy();
    this.clients.clear();
    const s = this.server;
    this.server = null;
    if (s) await new Promise((r) => s.close(() => r()));
    try { const file = cliFile(this.appData); if (JSON.parse(fs.readFileSync(file, "utf8")).pid === process.pid) fs.rmSync(file, { force: true }); } catch {}
    if (process.platform !== "win32") try { fs.rmSync(this.sockPath, { force: true }); } catch {}
  }

  #client(sock) {
    const c = { sock, ok: false, attached: false };
    this.clients.add(c);
    const send = (f) => { if (!sock.destroyed) sock.write(JSON.stringify(f) + "\n"); };
    c.send = send;
    let buf = "";
    const helloTimer = setTimeout(() => { if (!c.ok) sock.destroy(); }, 5000);
    sock.on("data", (chunk) => {
      buf += chunk;
      if (buf.length > MAX_LINE) { sock.destroy(); return; }
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let f;
        try { f = JSON.parse(line); } catch { continue; }
        if (!f || typeof f.type !== "string") continue;
        this.#frame(c, f).catch((e) => send({ type: "error", id: f.id ?? null, message: String(e?.message ?? e).split("\n")[0] }));
      }
    });
    sock.on("close", () => { clearTimeout(helloTimer); this.clients.delete(c); if (this.run?.client === c) this.run.client = null; });
    sock.on("error", () => {});
  }

  async #frame(c, f) {
    const h = this.host;
    if (!c.ok) {
      if (f.type !== "hello" || !this.token || !same(f.token, this.token)) { c.send({ type: "error", message: "bad token" }); c.sock.destroy(); return; }
      c.ok = true;
      c.attached = true; // every connection sees the browser's runs (ghost attach); `ask` marks its own run by id
      c.send({ type: "ready", protocol: PROTOCOL, app: "ghost-prime-browser", version: h.version, project: h.studio?.root ?? null });
      return;
    }
    const done = (extra = {}) => c.send({ type: "result", id: f.id, ...extra });
    switch (f.type) {
      case "ask": {
        const text = String(f.text ?? "").trim();
        if (!text) throw new Error("ask needs text");
        if (h.running()) throw new Error("Ghost-Prime is already working on something; `ghost stop` stops it.");
        if (f.cwd) { const p = projectFor(f.cwd); if (p.root !== h.studio?.root) await this.#switch(p.root); }
        this.run = { id: f.id, client: c };
        const where = h.studio?.root ? `\n\n(Asked from the ghost CLI in a terminal: the Studio project is ${h.studio.root}. Use the studio_* tools for its files; writing a file or running a command shows the user the change first.)` : "\n\n(Asked from the ghost CLI in a terminal.)";
        if (!h.run(text + where)) { this.run = null; throw new Error("Couldn't start: set up an AI in the browser first."); }
        return;
      }
      case "answer": {
        // The CLI answers with the event frame's id (the run's); the card it means is the one shown last.
        const id = this.approvals.has(String(f.approvalId)) ? String(f.approvalId) : [...this.approvals].at(-1);
        if (!id) throw new Error("No approval is waiting.");
        this.approvals.delete(id);
        h.answer(id, !!f.ok);
        return done();
      }
      case "stop": h.stop(); return done();
      case "open": {
        const p = projectFor(f.path);
        if (p.root !== h.studio?.root) await this.#switch(p.root);
        h.showStudio({ file: p.file, line: Number(f.line) || null });
        return done({ kind: p.file ? "file" : "folder", opened: p.file ? path.join(p.root, p.file) : p.root, project: p.root });
      }
      case "browse": {
        const url = String(f.url ?? "").trim();
        if (!url) throw new Error("browse needs a url");
        // localhost:5173 and example.com:8080 are a host and a port, not a scheme: check those first.
        const full = /^(localhost|127(?:\.\d+){3}|\[::1\])(:|[/?#]|$)/i.test(url) ? `http://${url}` : /^[\w.-]+:\d+([/?#]|$)/.test(url) ? `https://${url}`
          : /^[a-z][\w+.-]*:/i.test(url) ? url : `https://${url}`;
        return done({ tab: h.browse(full), url: full });
      }
      case "status": return done({ app: "ghost-prime-browser", version: h.version, project: h.studio?.root ?? null, tabs: h.tabs(), agent: { status: h.running() ? "working" : "idle", cost: 0 } });
      case "layout": {
        if (f.mode === "code") { h.showStudio({}); return done({ mode: "code" }); }
        return done({ mode: f.mode, note: "The browser has one layout: `ghost layout code` shows Studio." });
      }
      default: throw new Error(`unknown frame "${f.type}"`);
    }
  }

  // Another project in Studio, unless the open one has unsaved changes (they'd be lost).
  async #switch(root) {
    const n = await this.host.unsaved?.();
    if (n) throw new Error(`Studio has ${n} unsaved file${n === 1 ? "" : "s"} in ${this.host.studio?.root}; save or close them first.`);
    this.host.studio.open(root);
  }

  /** Every agent event of the sidebar: to the CLI that asked for the run (by its id) and to attached ones. */
  agentEvent(e) {
    if (e.type === "approval") this.approvals.add(e.id);
    if (e.type === "answered") this.approvals.delete(e.id); // answered in the sidebar (or here)
    if (!this.clients.size) return;
    const ev = toCliEvent(e);
    if (!ev) return;
    const id = this.run?.id ?? "sidebar";
    for (const c of this.clients) if (c.ok && c.attached) c.send({ type: "event", id, ...ev });
    if (ev.kind === "result" || ev.kind === "error") { this.run = null; this.approvals.clear(); }
  }
}
