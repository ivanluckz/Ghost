// The player for ChromeOS's own Chrome. Linux apps on a Chromebook can't stay on top or follow you across desks
// (ChromeOS ignores those requests from them), but Chrome's picture-in-picture window does both. So, on request
// ("Float in Chrome" on the desktop player), this serves the same player as a page on localhost (ChromeOS
// forwards it from the Linux container), opened in Chrome; one click there floats it in a PiP window.
// Only reachable from this computer, and every request needs the key in the link (settings.playerKey).
//   startPlayerServer({ root, settings, saveSettings, now: () → { state, look, lyricsOn }, lyrics(state), act(action), open() })
//     → { url, connected() }   connected: a floating player asked for news in the last few seconds
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";

const PORTS = [47320, 47321, 47322, 47323, 47324];
const FILES = new Map([["desktop-player.js", "application/javascript"], ["ghost-prime.css", "text/css"]]);
const HOSTS = /^(localhost|127\.0\.0\.1|penguin\.linux\.test)(:\d+)?$/i;

const OPENER = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Ghost-Prime player</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root { color-scheme: dark; } body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #120d0e; color: #f3eeee; font: 15px/1.5 system-ui, sans-serif; }
  main { max-width: 420px; padding: 24px; text-align: center; }
  button { font: 600 16px system-ui, sans-serif; padding: 12px 22px; border: 0; border-radius: 999px; background: #1db954; color: #04130a; cursor: pointer; }
  p { color: #b9aeb0; } iframe { border: 0; width: 340px; height: 98px; margin-top: 18px; }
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
  let pip = null;
  async function float() {
    if (!("documentPictureInPicture" in window)) { say("This Chrome can't float pages (it needs Chrome 116 or newer). Here's the player in the tab instead."); return inline(); }
    try {
      pip = await documentPictureInPicture.requestWindow({ width: 340, height: 98 });
    } catch (e) { say("Chrome didn't open the floating window: " + e.message); return; }
    const d = pip.document;
    d.body.style.cssText = "margin:0;background:#120d0e;overflow:hidden";
    const f = d.createElement("iframe");
    f.src = frameUrl; f.style.cssText = "border:0;width:100vw;height:100vh;display:block";
    d.body.append(f);
    pip.addEventListener("message", (e) => {
      if (e.source !== f.contentWindow) return;
      if (e.data?.size) { try { pip.resizeTo(340, e.data.size === "big" ? 360 : 98); } catch {} }
      if (e.data?.close) pip.close();
    });
    pip.addEventListener("pagehide", () => { pip = null; say("Closed. Float it again any time."); });
    say("Floating. You can leave this tab; closing it closes the player.");
  }
  function inline() { const f = document.createElement("iframe"); f.src = frameUrl; document.getElementById("inline").replaceChildren(f); }
  document.getElementById("go").onclick = float;
</script></body></html>`;

// window.dp for the player page (ui/desktop-player.js), over HTTP instead of Electron's IPC.
const SHIM = `(() => {
  const key = location.hash.slice(1);
  const api = (p, body) => fetch(p, { method: body ? "POST" : "GET", headers: { "x-gp-key": key, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, cache: "no-store" }).then((r) => (r.ok ? r.json() : null));
  const subs = { state: [], lyrics: [] };
  let lastState = "", lastLyrics = "", got = { state: null, lyrics: null }; // a late subscriber still gets the latest
  async function poll() {
    const r = await api("/np/state").catch(() => null);
    if (r?.state) { const s = JSON.stringify(r.state); if (s !== lastState) { lastState = s; got.state = r.state; subs.state.forEach((cb) => cb(r.state)); } }
    if (r?.lyrics) { const l = JSON.stringify(r.lyrics); if (l !== lastLyrics) { lastLyrics = l; got.lyrics = r.lyrics; subs.lyrics.forEach((cb) => cb(r.lyrics)); } }
    setTimeout(poll, r ? 1000 : 3000);
  }
  window.dp = {
    act: (action) => api("/np/act", { action }),
    open: () => api("/np/act", { action: "open" }),
    size: (big) => parent.postMessage({ size: big ? "big" : "small" }, "*"),
    hide: () => parent.postMessage({ close: true }, "*"),
    onState: (cb) => { subs.state.push(cb); if (got.state) cb(got.state); },
    onLyrics: (cb) => { subs.lyrics.push(cb); if (got.lyrics) cb(got.lyrics); },
  };
  setTimeout(poll, 0);
})();`;

export async function startPlayerServer({ root, settings, saveSettings, now, lyrics, act, open }) {
  if (!settings.playerKey) { settings.playerKey = randomBytes(18).toString("base64url"); saveSettings(); }
  const key = Buffer.from(settings.playerKey);
  const okKey = (k) => { const b = Buffer.from(String(k ?? "")); return b.length === key.length && timingSafeEqual(b, key); };
  let seen = 0;
  const frame = () => fs.readFileSync(path.join(root, "ui/desktop-player.html"), "utf8")
    .replace('<script src="desktop-player.js"></script>', '<script src="/player/shim.js"></script><script src="/player/desktop-player.js"></script>')
    .replace('href="ghost-prime.css"', 'href="/player/ghost-prime.css"').replace(/<link rel="stylesheet" href="fonts\/fonts.css">/, "");
  const server = http.createServer(async (req, res) => {
    const send = (code, type, body) => { res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }); res.end(body); };
    if (!HOSTS.test(req.headers.host ?? "")) return send(403, "text/plain", "no"); // a page elsewhere pointing a name at this port
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/player") return send(200, "text/html; charset=utf-8", OPENER);
    if (u.pathname === "/player/frame") return send(200, "text/html; charset=utf-8", frame());
    if (u.pathname === "/player/shim.js") return send(200, "application/javascript", SHIM);
    const file = u.pathname.startsWith("/player/") && u.pathname.slice(8);
    if (file && FILES.has(file)) return send(200, FILES.get(file), fs.readFileSync(path.join(root, "ui", file)));
    if (!u.pathname.startsWith("/np/")) return send(404, "text/plain", "not found");
    if (!okKey(req.headers["x-gp-key"])) return send(403, "application/json", "{}");
    if (req.method === "GET" && u.pathname === "/np/state") {
      seen = Date.now();
      const n = now();
      const l = n.lyricsOn && n.state?.title ? await lyrics(n.state) : null;
      return send(200, "application/json", JSON.stringify({ state: n.state ? { ...n.state, look: n.look, lyricsOn: n.lyricsOn, web: true } : { title: "Nothing playing", playing: false, web: true }, lyrics: n.lyricsOn && n.state?.title ? { key: `${n.state.title}|${n.state.artist}`, ...(l ?? { none: true }) } : null }));
    }
    if (req.method === "POST" && u.pathname === "/np/act") {
      let body = ""; for await (const c of req) { body += c; if (body.length > 1000) break; }
      let action; try { ({ action } = JSON.parse(body)); } catch { return send(400, "application/json", "{}"); }
      if (["toggle", "nexttrack", "previoustrack"].includes(action)) act(action);
      else if (action === "open") open();
      else return send(400, "application/json", "{}");
      return send(200, "application/json", "{}");
    }
    return send(404, "application/json", "{}");
  });
  let port = null;
  for (const p of PORTS) {
    try { await new Promise((resolve, reject) => { server.once("error", reject); server.listen(p, "127.0.0.1", () => { server.off("error", reject); resolve(); }); }); port = p; break; } catch {}
  }
  if (!port) throw new Error("No free port for the player");
  return { url: `http://localhost:${port}/player#${settings.playerKey}`, connected: () => Date.now() - seen < 4000, close: () => server.close() };
}
