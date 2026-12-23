// The player for ChromeOS's own Chrome. Linux apps on a Chromebook can't stay on top or follow you across desks
// (ChromeOS ignores those requests from them), but Chrome's picture-in-picture window does both. So, on request
// ("Float in Chrome" on the desktop player), this serves the same player page (ui/desktop-player.html) on
// localhost (ChromeOS forwards it from the Linux container), opened in Chrome; one click there floats it in a PiP
// window. Only reachable from this computer, every request needs the key in the link (settings.playerKey), and
// requests for another host name are refused (a web page can't point a name of its own at this port).
//   startPlayerServer({ root, settings, saveSettings, snapshot: () → { state, lyrics }, act(action, arg) })
//     → { url, connected(), close() }   connected: a floating player asked for news in the last few seconds
// The page polls GET /np/state (never waits on anything slow: lyrics arrive in a later poll once they're found)
// and sends POST /np/act { action, arg }.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";

const PORTS = [47320, 47321, 47322, 47323, 47324];
// The files of ui/ the page needs, and all of ui/ that is served here.
const FILES = new Map([...["overlay-look.js", "overlay-glass.js", "player-core.js", "desktop-player.js"].map((f) => [f, "application/javascript"]),
  ...["ghost-prime.css", "fx-accent.css", "liquid-glass.css", "overlay-glass.css"].map((f) => [f, "text/css"])]);
const HOSTS = /^(localhost|127\.0\.0\.1|penguin\.linux\.test)(:\d+)?$/i;
const SIZES = { compact: 124, bare: 100, open: 400 }; // electron/desktop-player.js HEIGHTS

// What the page may ask for, and what each takes.
const ACTIONS = {
  toggle: null, nexttrack: null, previoustrack: null, retry: null, open: null, hide: null,
  seekto: (v) => Number.isFinite(v) && v >= 0 && v < 86_400,
  volume: (v) => typeof v === "number" && v >= 0 && v <= 1,
  shuffle: (v) => typeof v === "boolean",
  repeat: (v) => ["None", "Track", "Playlist"].includes(v),
  offset: (v) => Number.isFinite(v) && Math.abs(v) <= 10,
};
export const validAction = (action, arg) => Object.hasOwn(ACTIONS, action) && (ACTIONS[action] === null ? arg === undefined || arg === null : ACTIONS[action](arg));

const OPENER = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Ghost-Prime player</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root { color-scheme: dark; } body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #120d0e; color: #f3eeee; font: 15px/1.5 system-ui, sans-serif; }
  main { max-width: 420px; padding: 24px; text-align: center; }
  button { font: 600 16px system-ui, sans-serif; padding: 12px 22px; border: 0; border-radius: 999px; background: #1db954; color: #04130a; cursor: pointer; }
  p { color: #b9aeb0; } iframe { border: 0; width: 340px; height: ${SIZES.compact}px; margin-top: 18px; border-radius: 14px; }
</style></head><body><main>
  <h1 style="font-size:20px;margin:0 0 6px">Float the player</h1>
  <p id="say">It floats over every app and follows you to every desk. Keep this tab open (it can sit in the background).</p>
  <button id="go" type="button">Float the player</button>
  <div id="inline"></div>
</main><script>
  const key = location.hash.slice(1) || sessionStorage.getItem("gpk") || "";
  if (key) { sessionStorage.setItem("gpk", key); history.replaceState(null, "", location.pathname); }
  const frameUrl = "/player/frame#" + key;
  const say = (t) => (document.getElementById("say").textContent = t);
  let pip = null, inlineFrame = null;
  // The frame asks for a height (compact, without the lyrics line, or open); the floating window's frame around
  // the page is added on top, so the page gets exactly that much room.
  function fit(win, frame, h) {
    if (!(h > 60 && h < 900)) return;
    if (frame === inlineFrame) { frame.style.height = h + "px"; return; }
    const chrome = Math.max(0, win.outerHeight - win.innerHeight), wide = Math.max(0, win.outerWidth - win.innerWidth);
    if (Math.abs(win.innerHeight - h) < 2) return;
    try { win.resizeTo(340 + wide, h + chrome); } catch {}
  }
  function listen(win, frame, onClose) {
    win.addEventListener("message", (e) => {
      if (e.source !== frame.contentWindow) return;
      if (e.data?.fit) fit(win, frame, Number(e.data.fit));
      if (e.data?.close) onClose();
    });
  }
  async function float() {
    if (pip) { pip.focus?.(); return; }
    if (!("documentPictureInPicture" in window)) { say("This Chrome can't float pages (it needs Chrome 116 or newer). Here's the player in the tab instead."); return inline(); }
    try {
      pip = await documentPictureInPicture.requestWindow({ width: 340, height: ${SIZES.compact} });
    } catch (e) { say("Chrome didn't open the floating window: " + e.message); return; }
    const d = pip.document;
    d.title = "Now playing";
    d.body.style.cssText = "margin:0;background:#120d0e;overflow:hidden";
    const f = d.createElement("iframe");
    f.src = frameUrl; f.allow = "autoplay"; f.style.cssText = "border:0;width:100vw;height:100vh;display:block";
    d.body.append(f);
    const w = pip;
    listen(w, f, () => w.close());
    w.addEventListener("pagehide", () => { if (pip === w) pip = null; say("Closed. Float it again any time."); });
    inlineFrame?.remove(); inlineFrame = null;
    say("Floating. You can leave this tab; closing it closes the player.");
  }
  function inline() {
    const f = document.createElement("iframe");
    f.src = frameUrl;
    inlineFrame = f;
    listen(window, f, () => { f.remove(); inlineFrame = null; say("Hidden until the next song. Float it again any time."); });
    document.getElementById("inline").replaceChildren(f);
  }
  document.getElementById("go").onclick = float;
</script></body></html>`;

// window.dp for the player page (ui/desktop-player.js), over HTTP instead of Electron's IPC.
const SHIM = `(() => {
  const key = location.hash.slice(1);
  const api = (p, body) => fetch(p, { method: body ? "POST" : "GET", headers: { "x-gp-key": key, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined, cache: "no-store", signal: AbortSignal.timeout(4000) }).then((r) => (r.ok ? r.json() : null));
  const subs = { state: [], lyrics: [] };
  let lastState = "", lastLyrics = "", got = { state: null, lyrics: null }; // a late subscriber still gets the latest
  let bestRtt = Infinity, skew = null; // this page's clock minus the browser's, from the quickest round trip seen
  let fails = 0;
  const emit = (kind, v) => { got[kind] = v; subs[kind].forEach((cb) => cb(v)); };
  async function poll() {
    let r = null;
    try {
      const t0 = Date.now();
      r = await api("/np/state");
      const t1 = Date.now();
      if (r?.now) { const sk = (t0 + t1) / 2 - r.now; if (skew === null || t1 - t0 < bestRtt) { skew = sk; bestRtt = t1 - t0; } }
      if (r?.state?.at && skew !== null) r.state.at += skew; // in this page's clock
      if (r?.state) { fails = 0; const s = JSON.stringify(r.state); if (s !== lastState) { lastState = s; emit("state", r.state); } }
      if (r && "lyrics" in r) { const l = JSON.stringify(r.lyrics); if (l !== lastLyrics) { lastLyrics = l; emit("lyrics", r.lyrics ?? { status: "off" }); } }
    } catch (err) { console.warn("[player]", err); window.__playerError = String(err?.stack ?? err); }
    // Ghost-Prime closed (or not answering): say so instead of showing a song that's no longer playing.
    if (!r?.state && ++fails === 3) { lastState = ""; emit("state", { key: "", title: "Ghost-Prime isn't running", artist: "Open it to see what's playing", playing: false, idle: true, web: true, theme: "night" }); emit("lyrics", { status: "off" }); lastLyrics = ""; }
    setTimeout(poll, r?.state ? 700 : 3000);
  }
  window.dp = {
    act: (action, arg) => api("/np/act", { action, arg }).catch(() => null),
    open: () => api("/np/act", { action: "open" }).catch(() => null),
    size: () => {},
    fit: (h) => parent.postMessage({ fit: h }, "*"),
    hide: () => { api("/np/act", { action: "hide" }).catch(() => null); parent.postMessage({ close: true }, "*"); },
    onState: (cb) => { subs.state.push(cb); if (got.state) cb(got.state); },
    onLyrics: (cb) => { subs.lyrics.push(cb); if (got.lyrics) cb(got.lyrics); },
  };
  setTimeout(poll, 0);
})();`;

export async function startPlayerServer({ root, settings, saveSettings, snapshot, act }) {
  if (!settings.playerKey) { settings.playerKey = randomBytes(18).toString("base64url"); saveSettings(); }
  const key = Buffer.from(settings.playerKey);
  const okKey = (k) => { const b = Buffer.from(String(k ?? "")); return b.length === key.length && timingSafeEqual(b, key); };
  let seen = 0;
  const frame = () => fs.readFileSync(path.join(root, "ui/desktop-player.html"), "utf8")
    .replace('<script src="player-core.js"></script>', '<script src="/player/shim.js"></script><script src="player-core.js"></script>')
    .replace(/<link rel="stylesheet" href="fonts\/fonts.css">/, "")
    .replace(/\b(href|src)="([\w-]+\.(?:css|js))"/g, (all, how, file) => (FILES.has(file) ? `${how}="/player/${file}"` : all))
    .replace(/^<body>$/m, '<body class="web">');
  const server = http.createServer(async (req, res) => {
    const send = (code, type, body) => { res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }); res.end(body); };
    try {
      if (!HOSTS.test(req.headers.host ?? "")) return send(403, "text/plain", "no");
      const u = new URL(req.url, "http://localhost");
      if (req.method === "GET" && u.pathname === "/player") return send(200, "text/html; charset=utf-8", OPENER);
      if (req.method === "GET" && u.pathname === "/player/frame") return send(200, "text/html; charset=utf-8", frame());
      if (req.method === "GET" && u.pathname === "/player/shim.js") return send(200, "application/javascript", SHIM);
      const file = req.method === "GET" && u.pathname.startsWith("/player/") && u.pathname.slice(8);
      if (file && FILES.has(file)) return send(200, FILES.get(file), fs.readFileSync(path.join(root, "ui", file)));
      if (!u.pathname.startsWith("/np/")) return send(404, "text/plain", "not found");
      if (!okKey(req.headers["x-gp-key"])) return send(403, "application/json", "{}");
      if (req.method === "GET" && u.pathname === "/np/state") {
        seen = Date.now();
        const { state, lyrics } = snapshot();
        const out = state
          ? { ...state, web: true, chromeos: false, down: false, open: undefined }
          : { key: "", title: "Nothing playing", artist: "", playing: false, idle: true, web: true, theme: "night" };
        return send(200, "application/json", JSON.stringify({ now: Date.now(), state: out, lyrics: state ? lyrics ?? { status: "off" } : { status: "off" } }));
      }
      if (req.method === "POST" && u.pathname === "/np/act") {
        let body = "";
        for await (const c of req) { body += c; if (body.length > 1000) return send(413, "application/json", "{}"); }
        let msg; try { msg = JSON.parse(body); } catch { return send(400, "application/json", "{}"); }
        if (!msg || typeof msg !== "object" || !validAction(msg.action, msg.arg)) return send(400, "application/json", "{}");
        act(msg.action, msg.arg ?? undefined);
        return send(200, "application/json", "{}");
      }
      return send(404, "application/json", "{}");
    } catch (err) {
      try { send(500, "text/plain", "error"); } catch {}
      console.warn("[player-server]", err?.message ?? err);
    }
  });
  let port = null;
  for (const p of PORTS) {
    try { await new Promise((resolve, reject) => { server.once("error", reject); server.listen(p, "127.0.0.1", () => { server.off("error", reject); resolve(); }); }); port = p; break; } catch {}
  }
  if (!port) throw new Error("No free port for the player");
  return { url: `http://localhost:${port}/player#${settings.playerKey}`, connected: () => Date.now() - seen < 4000, close: () => server.close() };
}
