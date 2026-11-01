// Watch-along's page side (electron/watchalong.js runs these with executeJavaScript in the tab's
// main world, where YouTube's player and its caption list live). Nothing stays installed in the
// page: each call is a self-contained expression. What comes back is page data (untrusted): main
// only reads numbers, strings and caption cues out of it.

// The main video (or audio) element: playing first, then the biggest visible one.
const MAIN = `(() => {
  const list = [...document.querySelectorAll("video, audio")];
  const area = (m) => { const r = m.getBoundingClientRect(); return r.width * r.height; };
  return list.find((m) => !m.paused && !m.ended && m.readyState > 1) || list.sort((a, b) => area(b) - area(a))[0] || null;
})()`;

/** What's playing: { title, url, has, position, duration, paused, ended, rate, rect, yt, vw, vh }. */
export const INFO = `(() => {
  const m = ${MAIN};
  const yt = /(^|\\.)youtube\\.com$/.test(location.hostname);
  let title = "";
  try { const p = document.getElementById("movie_player"); title = p?.getVideoData?.()?.title || ""; } catch {}
  title = title || navigator.mediaSession?.metadata?.title || document.title.replace(/\\s*[-–|]\\s*YouTube\\s*$/, "") || location.hostname;
  let rect = null;
  if (m && m.tagName === "VIDEO") { const r = m.getBoundingClientRect(); if (r.width > 40 && r.height > 30) rect = { x: r.left, y: r.top, w: r.width, h: r.height }; }
  return { title: String(title).slice(0, 300), url: location.href, has: !!m, yt,
    position: m ? m.currentTime : 0, duration: m && isFinite(m.duration) ? m.duration : 0,
    paused: m ? m.paused : true, ended: m ? m.ended : false, rate: m ? m.playbackRate : 1, rect, vw: innerWidth, vh: innerHeight };
})()`;

/** Pauses, plays or seeks the main element (the site's own Media Session handlers when it has them). */
export const act = (action, arg = 0) => `(() => {
  const a = ${JSON.stringify(action)}, v = ${Number.isFinite(arg) ? arg : 0};
  const m = ${MAIN};
  if (a === "seekto" && document.getElementById("movie_player")?.seekTo) { try { document.getElementById("movie_player").seekTo(v, true); return true; } catch {} }
  if (window.__gpMediaHook?.act?.(a, v)) return true;
  if (!m) return false;
  if (a === "play") m.play(); else if (a === "pause") m.pause(); else if (a === "seekto") m.currentTime = v;
  return true;
})()`;

/**
 * The captions, as cues [{ t, d, text }]: YouTube's caption tracks (the player response's
 * captionTracks, fetched as json3, else the XML), or the element's own text tracks (WebVTT).
 * → { source: "youtube" | "track", lang, cues } or { source: null, why }
 */
export const CAPTIONS = `(async () => {
  const want = (navigator.language || "en").slice(0, 2).toLowerCase();
  const clean = (s) => String(s || "").replace(/<[^>]+>/g, "").replace(/\\s+/g, " ").trim();
  // YouTube: the player knows its caption tracks (no API key: the same URLs the player uses).
  try {
    let pr = null;
    try { pr = document.getElementById("movie_player")?.getPlayerResponse?.() || null; } catch {}
    pr = pr || window.ytInitialPlayerResponse || null;
    const tracks = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    if (tracks.length) {
      const score = (t) => (String(t.languageCode || "").slice(0, 2).toLowerCase() === want ? 4 : String(t.languageCode || "").startsWith("en") ? 2 : 0) + (t.kind === "asr" ? 0 : 1);
      const tr = [...tracks].sort((a, b) => score(b) - score(a))[0];
      const base = new URL(tr.baseUrl, location.href);
      const cues = [];
      try {
        const u = new URL(base); u.searchParams.set("fmt", "json3");
        const r = await fetch(u.href, { credentials: "include" });
        const j = r.ok ? JSON.parse((await r.text()) || "{}") : {};
        for (const e of j.events || []) {
          const text = clean((e.segs || []).map((s) => s.utf8 || "").join(""));
          if (text) cues.push({ t: (e.tStartMs || 0) / 1000, d: (e.dDurationMs || 0) / 1000, text });
        }
      } catch {}
      if (!cues.length) {
        try {
          const r = await fetch(base.href, { credentials: "include" });
          const x = new DOMParser().parseFromString(await r.text(), "text/xml");
          for (const n of x.querySelectorAll("text")) {
            const d = document.createElement("textarea"); d.innerHTML = n.textContent; // entities
            const text = clean(d.value);
            if (text) cues.push({ t: Number(n.getAttribute("start")) || 0, d: Number(n.getAttribute("dur")) || 0, text });
          }
        } catch {}
      }
      if (cues.length) return { source: "youtube", lang: tr.languageCode || "", cues };
    }
  } catch {}
  // Any HTML5 video: its caption / subtitle tracks (a WebVTT <track>, or ones the site added).
  const m = ${MAIN};
  if (m && m.textTracks && m.textTracks.length) {
    const tracks = [...m.textTracks].filter((t) => t.kind === "captions" || t.kind === "subtitles");
    const tr = tracks.find((t) => String(t.language).slice(0, 2).toLowerCase() === want) || tracks[0];
    if (tr) {
      if (tr.mode === "disabled") tr.mode = "hidden"; // loads its cues without showing them
      for (let i = 0; i < 40 && !(tr.cues && tr.cues.length); i++) await new Promise((r) => setTimeout(r, 100));
      const cues = [...(tr.cues || [])].map((c) => ({ t: c.startTime, d: Math.max(0, c.endTime - c.startTime), text: clean(c.text) })).filter((c) => c.text);
      if (cues.length) return { source: "track", lang: tr.language || "", cues };
    }
  }
  return { source: null, why: m ? "no captions" : "no media" };
})()`;
