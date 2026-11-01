import crypto from "node:crypto";
import { readerScript, readingMinutes } from "../src/reader.js";

// Reader mode: the page's article (src/reader.js, Mozilla's Readability) shown on its own at
// ghost://reader?k=<key>, in the same tab, so Back returns to the page. The key is random and
// lives only in memory. The article's HTML is cleaned by Readability, and the page also gets a
// Content-Security-Policy that lets no script run except its own few lines (font size, typeface,
// width), so nothing from the article can execute.

const WORLD = 1001; // an isolated world: the page's own scripts never see Readability

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };

export class Reader {
  articles = new Map(); // key -> { article, url }

  /** Whether the tab's page looks like an article (cheap; run after each load). */
  async check(wc) {
    if (wc.isDestroyed() || !/^https?:/i.test(wc.getURL())) return false;
    return !!(await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: readerScript("check") }]).catch(() => false));
  }

  /** Parses the tab's article and returns the reader address for it, or null. */
  async open(wc) {
    const url = wc.getURL();
    const article = await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: readerScript("parse") }]).catch(() => null);
    if (!article?.content) return null;
    const key = crypto.randomUUID();
    this.articles.set(key, { article, url });
    while (this.articles.size > 30) this.articles.delete(this.articles.keys().next().value);
    return `ghost://reader?k=${key}`;
  }

  /** The original page of a reader address. */
  sourceOf(readerUrl) {
    try { return this.articles.get(new URL(readerUrl).searchParams.get("k"))?.url ?? null; } catch { return null; }
  }

  /** The ghost://reader response. look: { theme, accent } */
  response(url, look = {}) {
    const entry = this.articles.get(url.searchParams.get("k"));
    if (!entry) return new Response("<!doctype html><title>Reader</title><p style='font:15px sans-serif;padding:40px'>This article is no longer open in reader mode. Go back to the page and open it again.</p>", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
    const nonce = crypto.randomBytes(12).toString("base64");
    const csp = [
      "default-src 'none'", "img-src * data: blob:", "media-src *",
      `style-src 'unsafe-inline' ghost: https://fonts.googleapis.com`, "font-src https://fonts.gstatic.com",
      `script-src 'nonce-${nonce}'`, "frame-src 'none'", "form-action 'none'", "base-uri 'none'",
    ].join("; ");
    return new Response(this.#html(entry, look, nonce), { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": csp } });
  }

  #html({ article: a, url }, { theme = "night", accent = "crimson" }, nonce) {
    const site = a.siteName || hostOf(url);
    const mins = readingMinutes(a.text);
    return `<!doctype html><html lang="${esc(a.lang || "en")}" dir="${a.dir === "rtl" ? "rtl" : "ltr"}"><head><meta charset="utf-8">
<title>${esc(a.title)}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bodoni+Moda:ital,opsz,wght@0,6..96,400..900;1,6..96,400..900&family=Geist:wght@300..700&family=Literata:ital,opsz,wght@0,7..72,300..700;1,7..72,300..700&display=swap">
<link rel="stylesheet" href="ghost://assets/ghost-prime.css">
<link rel="stylesheet" href="ghost://assets/fx-accent.css">
<style>
  html, body { margin: 0; }
  body.gp { background: var(--gp-au-base); color: var(--gp-text-1); --rd-size: 19px; --rd-width: 680px; --rd-font: "Literata", Georgia, serif; }
  body.sans { --rd-font: var(--gp-ui); }
  .bar { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 6px; padding: 10px 16px; justify-content: flex-end;
    background: linear-gradient(var(--gp-au-base) 60%, transparent); }
  .bar button, .bar a { height: 30px; min-width: 30px; padding: 0 10px; border: 0; border-radius: 9px; display: inline-grid; place-items: center; cursor: pointer;
    font: 600 12.5px var(--gp-ui); color: var(--gp-text-2); text-decoration: none; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .bar button:hover, .bar a:hover { color: var(--gp-text-1); background: var(--gp-hover); }
  .bar .src { margin-right: auto; }
  main { max-width: var(--rd-width); margin: 0 auto; padding: 10px 28px 120px; animation: rd-in .6s cubic-bezier(.2,.8,.25,1) both; }
  @keyframes rd-in { from { opacity: 0; transform: translateY(12px); filter: blur(3px); } }
  @media (prefers-reduced-motion: reduce) { main { animation: none; } }
  .meta { font: 600 11.5px/1 var(--gp-ui); letter-spacing: .1em; text-transform: uppercase; color: var(--gp-accent-ink); margin: 18px 0 14px; }
  h1.title { margin: 0 0 12px; font: 600 clamp(30px, 4.6vw, 46px)/1.12 "Bodoni Moda", Georgia, serif; letter-spacing: -.01em; }
  .byline { margin: 0 0 30px; color: var(--gp-text-3); font: 400 14px var(--gp-ui); }
  article { font: 400 var(--rd-size)/1.7 var(--rd-font); color: var(--gp-text-1); overflow-wrap: break-word; }
  article p { margin: 0 0 1.1em; }
  article h1, article h2, article h3, article h4 { font-family: var(--gp-ui); line-height: 1.3; margin: 1.6em 0 .6em; }
  article a { color: var(--gp-accent-ink); text-decoration-thickness: 1px; text-underline-offset: 3px; }
  article img, article video, article figure { max-width: 100%; height: auto; border-radius: 12px; }
  article figure { margin: 1.6em 0; } article figcaption { font: 400 13px/1.5 var(--gp-ui); color: var(--gp-text-3); margin-top: 8px; }
  article blockquote { margin: 1.4em 0; padding: .2em 0 .2em 1.1em; border-left: 3px solid var(--gp-accent); color: var(--gp-text-2); font-style: italic; }
  article pre, article code { font-family: var(--gp-mono); font-size: .82em; } article pre { padding: 14px 16px; border-radius: 12px; overflow: auto; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  article table { border-collapse: collapse; width: 100%; font: 400 15px var(--gp-ui); } article td, article th { padding: 6px 10px; border-bottom: 1px solid var(--gp-line-2); text-align: left; }
  article hr { border: 0; height: 1px; background: var(--gp-line-2); margin: 2em 0; }
  .end { margin-top: 48px; padding-top: 18px; border-top: 1px solid var(--gp-line-2); font: 400 13px var(--gp-ui); color: var(--gp-text-3); }
  .end a { color: var(--gp-accent-ink); }
</style></head>
<body class="gp${theme === "day" ? " theme-day" : ""}${accent && accent !== "crimson" && /^[a-z]+$/.test(accent) ? ` accent-${esc(accent)}` : ""}">
<div class="bar" role="toolbar" aria-label="Reader settings">
  <a class="src" href="${esc(url)}" title="Show the original page">← Original page</a>
  <button id="smaller" type="button" title="Smaller text" aria-label="Smaller text">A−</button>
  <button id="bigger" type="button" title="Bigger text" aria-label="Bigger text">A+</button>
  <button id="face" type="button" title="Switch typeface">Serif</button>
  <button id="width" type="button" title="Switch line length">Narrow</button>
</div>
<main>
  <p class="meta">${esc(site)} · ${mins} min read</p>
  <h1 class="title">${esc(a.title)}</h1>
  ${a.byline ? `<p class="byline">${esc(a.byline)}</p>` : ""}
  <article>${a.content}</article>
  <p class="end">From <a href="${esc(url)}">${esc(hostOf(url))}</a>, in Ghost-Prime's reader mode.</p>
</main>
<script nonce="${nonce}">
  (() => {
    const b = document.body;
    let prefs = { size: 19, sans: false, wide: false };
    try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem("reader") || "{}") }; } catch {}
    const apply = () => {
      b.style.setProperty("--rd-size", prefs.size + "px");
      b.style.setProperty("--rd-width", prefs.wide ? "860px" : "680px");
      b.classList.toggle("sans", prefs.sans);
      document.getElementById("face").textContent = prefs.sans ? "Sans" : "Serif";
      document.getElementById("width").textContent = prefs.wide ? "Wide" : "Narrow";
      try { localStorage.setItem("reader", JSON.stringify(prefs)); } catch {}
    };
    document.getElementById("smaller").onclick = () => { prefs.size = Math.max(14, prefs.size - 1); apply(); };
    document.getElementById("bigger").onclick = () => { prefs.size = Math.min(28, prefs.size + 1); apply(); };
    document.getElementById("face").onclick = () => { prefs.sans = !prefs.sans; apply(); };
    document.getElementById("width").onclick = () => { prefs.wide = !prefs.wide; apply(); };
    apply();
  })();
</script>
</body></html>`;
  }
}
