import { EventEmitter } from "node:events";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { qrSvg } from "./qr.js";

/**
 * Drop: send tabs, links, text, images and files to your phone, and get them back, over your own
 * Wi-Fi. Off by default. When on, a small HTTP server listens on the PC's LAN address (random port,
 * kept between runs); the phone scans a QR code on ghost://drop holding a one-time pairing code,
 * gets a device token in a cookie, and then uses the page this server serves (ui/drop-mobile.*).
 * Nothing leaves the local network, and every request needs a paired phone's token.
 *
 * Emits "change" (history, devices or on/off changed) and "received" (an item from the phone).
 */

const MAX_ITEMS = 100; // history kept
const MAX_TEXT = 20_000; // characters in a text item
const MAX_JSON = 64 * 1024; // bytes in a JSON request
const MAX_UPLOAD = (Number(process.env.GP_DROP_MAX_MB) || 200) * 1024 * 1024; // one file from the phone
const MAX_IMAGE = 50 * 1024 * 1024; // an image sent from a page
const PAIR_TTL = 10 * 60_000; // a pairing code lasts ten minutes, and only once
const COOKIE = "gpdrop";
const MOBILE = { "/": ["drop-mobile.html", "text/html; charset=utf-8"], "/app.js": ["drop-mobile.js", "text/javascript; charset=utf-8"], "/app.css": ["drop-mobile.css", "text/css; charset=utf-8"] };
const INLINE = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
const token = (n = 32) => crypto.randomBytes(n).toString("base64url");
// Constant-time comparison of two secrets of any length.
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b)) && String(a).length === String(b).length;
const isUrl = (s) => /^https?:\/\/[^\s]+$/i.test(String(s).trim());

/** A file name safe to create in the Downloads folder: no folders, no reserved or hidden names. */
export function safeName(name, fallback = "file") {
  let n = String(name ?? "").normalize("NFC").split(/[\\/]/).pop();
  n = n.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/^[.\s]+/, "").replace(/[.\s]+$/, "").slice(0, 120);
  if (!n || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = n ? `_${n}` : fallback;
  return n;
}

// The PC's address on the local network: a private IPv4 on a real adapter, Wi-Fi or Ethernet first.
function lanAddress() {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) => (list ?? []).map((a) => ({ name, ...a })))
    .filter((a) => a.family === "IPv4" && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address));
  const virtual = /vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|loopback|tailscale|zerotier/i;
  return (all.find((a) => /wi-?fi|wlan|wireless/i.test(a.name)) ?? all.find((a) => !virtual.test(a.name)) ?? all[0])?.address ?? null;
}

const deviceName = (ua = "") => (/iphone/i.test(ua) ? "iPhone" : /ipad/i.test(ua) ? "iPad" : /android/i.test(ua) ? (/mobile/i.test(ua) ? "Android phone" : "Android tablet") : "Phone");

export class Drop extends EventEmitter {
  #server = null;
  #pair = null; // { code, expires }
  #fails = new Map(); // ip -> { n, since }: refused requests, to slow down guessing
  #saveTimer = null;

  /** ctx: { dir (userData), downloadsDir() } */
  constructor(ctx) {
    super();
    this.ctx = ctx;
    this.file = path.join(ctx.dir, "drop.json");
    this.outbox = path.join(ctx.dir, "drop-outbox");
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    this.state = { enabled: false, port: 0, devices: [], items: [], ...saved };
  }

  get enabled() { return !!this.state.enabled; }
  get running() { return !!this.#server?.listening; }
  get devices() { return this.state.devices; }
  get items() { return this.state.items; }
  get address() { return this.running ? `http://${this.host}:${this.port}` : null; }

  #save(now = true) {
    clearTimeout(this.#saveTimer);
    const write = () => { try { fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2)); } catch {} };
    if (now) write(); else this.#saveTimer = setTimeout(write, 2000);
  }
  #changed() { this.#save(); this.emit("change"); }

  /** Turns Drop on or off (remembered). */
  async setEnabled(on) {
    if (on) await this.start(); else this.stop();
    this.state.enabled = !!on;
    this.#save();
    this.emit("change");
  }

  async start() {
    if (this.running) return;
    this.host = process.env.GP_DROP_HOST || lanAddress() || "127.0.0.1";
    const server = http.createServer((req, res) => this.#handle(req, res).catch((err) => {
      if (!res.headersSent) this.#json(res, 500, { error: "Something went wrong." });
      else res.destroy();
      console.warn("[drop]", err.message);
    }));
    server.requestTimeout = 10 * 60_000; // a big file over slow Wi-Fi
    const listen = (port) => new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, this.host, () => { server.off("error", reject); resolve(); });
    });
    try { await listen(this.state.port || 0); }
    catch { await listen(0); } // the remembered port is taken
    this.#server = server;
    this.port = server.address().port;
    if (this.state.port !== this.port) { this.state.port = this.port; this.#save(); }
  }

  stop() {
    this.#server?.close();
    this.#server?.closeAllConnections?.();
    this.#server = null;
    this.#pair = null;
  }

  /** The link the phone's camera opens (a fresh one-time code once the last was used or expired). */
  pairLink() {
    if (!this.running) return null;
    if (!this.#pair || this.#pair.expires < Date.now()) this.#pair = { code: token(16), expires: Date.now() + PAIR_TTL };
    return `${this.address}/pair?c=${this.#pair.code}`;
  }
  newPairCode() { this.#pair = null; }
  pairQr() { const link = this.pairLink(); return link ? qrSvg(link, { label: "Scan with your phone's camera to pair it with Drop" }) : ""; }

  revoke(id) { this.state.devices = this.devices.filter((d) => d.id !== id); this.#changed(); }
  revokeAll() { this.state.devices = []; this.#changed(); }
  remove(id) { this.state.items = this.items.filter((i) => i.id !== id); this.#changed(); }
  clearHistory() { this.state.items = []; this.#changed(); }
  item(id) { return this.items.find((i) => i.id === id) ?? null; }

  #add(item) {
    const it = { id: token(9), at: Date.now(), ...item };
    this.state.items = [it, ...this.items].slice(0, MAX_ITEMS);
    this.#changed();
    return it;
  }

  // ---------- Sending to the phone ----------

  sendLink(url, title = "") { return this.#add({ dir: "out", kind: "link", url: String(url), title: String(title || url).slice(0, 300) }); }
  sendText(text, from = "") { return this.#add({ dir: "out", kind: "text", text: String(text).slice(0, MAX_TEXT), url: from || undefined }); }
  sendFile(file) {
    const st = fs.statSync(file);
    if (!st.isFile()) throw new Error("not a file");
    return this.#add({ dir: "out", kind: "file", name: safeName(path.basename(file)), file, size: st.size });
  }
  /** An image from a page: fetched (with the tab's cookies) into Drop's outbox, then offered to the phone. */
  async sendImage(src, fetcher) {
    let buf, type = "";
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(src);
    if (m) { type = m[1] ?? ""; buf = m[2] ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3])); }
    else {
      const r = await fetcher(src);
      if (!r.ok) throw new Error(`the image didn't load (${r.status})`);
      type = r.headers.get("content-type") ?? "";
      buf = Buffer.from(await r.arrayBuffer());
    }
    if (buf.length > MAX_IMAGE) throw new Error("the image is too big");
    const ext = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/svg+xml": ".svg", "image/avif": ".avif" }[type.split(";")[0].trim()] ?? "";
    let name = m ? "image" : safeName(decodeURIComponent(new URL(src).pathname.split("/").pop() || ""), "image");
    if (ext && !path.extname(name)) name += ext;
    fs.mkdirSync(this.outbox, { recursive: true });
    const file = path.join(this.outbox, `${token(6)}-${safeName(name)}`);
    fs.writeFileSync(file, buf);
    return this.#add({ dir: "out", kind: "image", name: safeName(name), file, size: buf.length });
  }

  // ---------- The phone's side: the HTTP server ----------

  #refuse(req, res, status, error) {
    const ip = req.socket.remoteAddress ?? "?";
    const f = this.#fails.get(ip);
    if (!f || Date.now() - f.since > 60_000) this.#fails.set(ip, { n: 1, since: Date.now() }); else f.n++;
    if (req.url.startsWith("/api/")) return this.#json(res, status, { error });
    this.#send(res, status, "text/html; charset=utf-8", `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ghost-Prime Drop</title>
<body style="font:16px system-ui;margin:40px 24px;background:#0b0b10;color:#eee"><h1 style="font-size:22px">Ghost-Prime Drop</h1><p>${error}</p></body>`);
  }

  #headers(res, type) {
    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
  }
  #send(res, status, type, body) { this.#headers(res, type); res.writeHead(status); res.end(body); }
  #json(res, status, obj) { this.#send(res, status, "application/json; charset=utf-8", JSON.stringify(obj)); }

  // The paired phone a request comes from: its token, as a cookie or "Authorization: Bearer".
  #device(req) {
    const auth = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
    const cookie = (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    const tok = auth || cookie;
    if (!tok || tok.length > 200) return null;
    const h = sha(tok);
    let found = null;
    for (const d of this.devices) if (crypto.timingSafeEqual(h, Buffer.from(d.hash, "hex"))) found = d;
    return found;
  }

  async #body(req, limit) {
    const chunks = [];
    let n = 0;
    for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error("too big"), { status: 413 }); chunks.push(c); }
    return Buffer.concat(chunks);
  }

  async #handle(req, res) {
    const ip = req.socket.remoteAddress ?? "?";
    const f = this.#fails.get(ip);
    if (f && f.n >= 30 && Date.now() - f.since < 60_000) return this.#json(res, 429, { error: "Too many tries. Wait a minute." });
    // Only our own address: a web page can't reach the server through a DNS name pointed at it.
    if (req.headers.host !== `${this.host}:${this.port}`) return this.#refuse(req, res, 421, "Wrong address.");
    const url = new URL(req.url, this.address);

    if (req.method === "GET" && url.pathname === "/pair") {
      const code = url.searchParams.get("c") ?? "";
      const p = this.#pair;
      if (!p || p.expires < Date.now() || !same(code, p.code)) return this.#refuse(req, res, 403, "This pairing code has expired or was already used. Open <b>ghost://drop</b> in Ghost-Prime Browser and scan the new code.");
      this.#pair = null; // one phone per code
      const tok = token(32);
      const name = deviceName(req.headers["user-agent"]);
      const n = this.devices.filter((d) => d.name.startsWith(name)).length;
      const dev = { id: token(6), name: n ? `${name} ${n + 1}` : name, hash: sha(tok).toString("hex"), paired: Date.now(), seen: Date.now() };
      this.state.devices = [...this.devices, dev];
      this.#changed();
      this.emit("paired", dev);
      res.setHeader("Set-Cookie", `${COOKIE}=${tok}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`);
      res.setHeader("Location", "/");
      this.#headers(res, "text/plain");
      res.writeHead(303);
      return res.end();
    }

    const dev = this.#device(req);
    if (!dev) return this.#refuse(req, res, 401, "This phone isn't paired with Ghost-Prime Browser. Open <b>ghost://drop</b> on the PC, turn Drop on and scan the code with your camera.");
    this.#fails.delete(ip);
    if (Date.now() - dev.seen > 30_000) { dev.seen = Date.now(); this.#save(false); }
    // Changes need our own header (a page elsewhere can't add it without a preflight we never allow) and our own origin.
    if (req.method === "POST" && (req.headers["x-gp-drop"] !== "1" || (req.headers.origin && req.headers.origin !== this.address))) return this.#json(res, 403, { error: "Refused." });

    if (req.method === "GET" && MOBILE[url.pathname]) {
      const [file, type] = MOBILE[url.pathname];
      return this.#send(res, 200, type, fs.readFileSync(path.join(this.ctx.uiDir, file)));
    }
    if (req.method === "GET" && url.pathname === "/api/items") {
      return this.#json(res, 200, { device: dev.name, items: this.items.slice(0, 60).map(({ file, ...it }) => ({ ...it, hasFile: !!file && fs.existsSync(file), from: it.device ?? null })) });
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/file/")) {
      const it = this.item(url.pathname.slice(10));
      if (!it?.file || !fs.existsSync(it.file)) return this.#json(res, 404, { error: "That file isn't there any more." });
      const ext = path.extname(it.name ?? "").toLowerCase();
      const inline = url.searchParams.has("inline") && INLINE[ext];
      this.#headers(res, inline || "application/octet-stream");
      res.setHeader("Content-Length", fs.statSync(it.file).size);
      res.setHeader("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${safeName(it.name).replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(safeName(it.name))}`);
      res.writeHead(200);
      return fs.createReadStream(it.file).pipe(res);
    }
    if (req.method === "POST" && url.pathname === "/api/send") {
      let body;
      try { body = JSON.parse((await this.#body(req, MAX_JSON)).toString("utf8")); }
      catch (e) { return this.#json(res, e.status ?? 400, { error: e.status ? "Too long." : "Bad request." }); }
      const text = String(body?.text ?? "").trim().slice(0, MAX_TEXT);
      if (!text) return this.#json(res, 400, { error: "Nothing to send." });
      const it = isUrl(text) ? this.#add({ dir: "in", kind: "link", url: text, title: String(body?.title ?? "").slice(0, 300) || text, device: dev.name })
        : this.#add({ dir: "in", kind: "text", text, device: dev.name });
      this.emit("received", it);
      return this.#json(res, 200, { ok: true, id: it.id });
    }
    if (req.method === "POST" && url.pathname === "/api/upload") {
      if (Number(req.headers["content-length"]) > MAX_UPLOAD) return this.#json(res, 413, { error: `Files can be up to ${MAX_UPLOAD / 1048576} MB.` });
      const it = await this.#saveUpload(req, url.searchParams.get("name"), dev);
      if (it.error) return this.#json(res, it.status, { error: it.error });
      this.emit("received", it);
      return this.#json(res, 200, { ok: true, id: it.id, name: it.name });
    }
    return this.#json(res, 404, { error: "Not found." });
  }

  // Streams a file from the phone into Downloads (a .part file, renamed when it's complete).
  async #saveUpload(req, rawName, dev) {
    const dir = path.resolve(this.ctx.downloadsDir());
    fs.mkdirSync(dir, { recursive: true });
    const name = safeName(rawName, "from-phone");
    const part = path.join(dir, `.gp-drop-${token(6)}.part`);
    const out = fs.createWriteStream(part, { flags: "wx" });
    let n = 0, over = false;
    try {
      await new Promise((resolve, reject) => {
        req.on("data", (c) => {
          n += c.length;
          if (n > MAX_UPLOAD) { over = true; req.pause(); reject(new Error("too big")); return; }
          if (!out.write(c)) { req.pause(); out.once("drain", () => req.resume()); }
        });
        req.on("end", resolve);
        req.on("error", reject);
        req.on("aborted", () => reject(new Error("aborted")));
      });
      await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    } catch (e) {
      out.destroy();
      fs.rmSync(part, { force: true });
      return over ? { status: 413, error: `Files can be up to ${MAX_UPLOAD / 1048576} MB.` } : { status: 400, error: "The upload didn't finish." };
    }
    if (!n) { fs.rmSync(part, { force: true }); return { status: 400, error: "That file was empty." }; }
    const ext = path.extname(name), base = path.basename(name, ext);
    let file = path.join(dir, name);
    for (let i = 1; fs.existsSync(file); i++) file = path.join(dir, `${base} (${i})${ext}`);
    if (path.dirname(path.resolve(file)) !== dir) { fs.rmSync(part, { force: true }); return { status: 400, error: "Bad file name." }; }
    fs.renameSync(part, file);
    const image = !!INLINE[ext.toLowerCase()] || /^image\//.test(req.headers["content-type"] ?? "");
    return this.#add({ dir: "in", kind: image ? "image" : "file", name: path.basename(file), file, size: n, device: dev.name });
  }
}
