// The game sidekick's replay buffer (electron/sidekick.js): the game tab's capture (getDisplayMedia,
// answered by the main process with that tab; its sound keeps playing) is encoded as it comes in
// (WebCodecs: VP8 with a keyframe every 2 s, Opus), and the encoded chunks are kept in a ring that
// holds the last ?s= seconds (from a keyframe) and never more than ?mb= megabytes. "Clip that"
// muxes the ring into a webm file (a small EBML writer below) and hands it to the main process.
(() => {
  const q = new URLSearchParams(location.search);
  const SECONDS = Math.max(5, Number(q.get("s")) || 30);
  const CAP = Math.max(0.25, Number(q.get("mb")) || 64) * 1048576;
  const KBPS = Math.max(300, Number(q.get("kbps")) || 2500);
  const KEY_US = 2e6, FPS = 30;
  const nowUs = () => Math.round(performance.now() * 1000);

  let ring = [], bytes = 0, peak = 0, drops = 0;
  let venc = null, aenc = null, w = 0, h = 0, lastV = -1e12, lastKey = -1e12, needKey = true;
  let audio = null; // { rate, ch, desc }
  let aoff = null, streams = [], running = false;

  function push(e) {
    // After the ring starts over, nothing until the next keyframe.
    if (!ring.some((x) => x.t === "v" && x.key) && !(e.t === "v" && e.key)) return;
    ring.push(e);
    bytes += e.data.byteLength;
    prune();
  }
  function cut(n) { for (let i = 0; i < n; i++) bytes -= ring[i].data.byteLength; ring = ring.slice(n); }
  function prune() {
    const keep = nowUs() - SECONDS * 1e6;
    let at = -1;
    for (let i = 0; i < ring.length; i++) { const e = ring[i]; if (e.ts > keep) break; if (e.t === "v" && e.key) at = i; }
    if (at > 0) cut(at);
    // The memory cap: drop the oldest keyframe group; one group over the cap starts the ring over.
    while (bytes > CAP) {
      const next = ring.findIndex((e, i) => i > 0 && e.t === "v" && e.key);
      drops++;
      if (next < 0) { ring = []; bytes = 0; needKey = true; break; }
      cut(next);
    }
    if (bytes > peak) peak = bytes;
  }

  function configureVideo(fw, fh) {
    if (venc) { try { venc.close(); } catch {} }
    ring = []; bytes = 0; // a new size: start over
    w = fw; h = fh; needKey = true;
    venc = new VideoEncoder({
      output: (chunk) => { const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d); push({ t: "v", ts: chunk.timestamp, key: chunk.type === "key", data: d }); },
      error: (e) => window.gpClip.event({ kind: "error", message: `video: ${e.message}` }),
    });
    venc.configure({ codec: "vp8", width: w, height: h, bitrate: KBPS * 1000, framerate: FPS, latencyMode: "realtime" });
  }
  function onFrame(f) {
    const t = nowUs();
    // Throttled: at most FPS frames, and frames are dropped while the encoder is behind.
    if (t - lastV < 1e6 / FPS - 3000 || (venc && venc.encodeQueueSize > 2)) { f.close(); return; }
    const fw = Math.max(2, f.displayWidth & ~1), fh = Math.max(2, f.displayHeight & ~1);
    if (!venc || fw !== w || fh !== h) configureVideo(fw, fh);
    lastV = t;
    const key = needKey || t - lastKey >= KEY_US;
    if (key) { lastKey = t; needKey = false; }
    const vf = new VideoFrame(f, { timestamp: t });
    f.close();
    try { venc.encode(vf, { keyFrame: key }); } catch {}
    vf.close();
  }
  async function configureAudio(rate, ch) {
    const cfg = { codec: "opus", sampleRate: rate, numberOfChannels: Math.min(2, ch), bitrate: 96000 };
    const ok = await AudioEncoder.isConfigSupported(cfg).then((r) => r.supported, () => false);
    if (!ok) return null;
    audio = { rate, ch: cfg.numberOfChannels, desc: null };
    const enc = new AudioEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig?.description && !audio.desc) audio.desc = new Uint8Array(meta.decoderConfig.description.buffer ?? meta.decoderConfig.description);
        const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d);
        push({ t: "a", ts: chunk.timestamp + aoff, key: true, data: d });
      },
      error: (e) => window.gpClip.event({ kind: "error", message: `audio: ${e.message}` }),
    });
    enc.configure(cfg);
    return enc;
  }
  async function pump(track, fn) {
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    while (running) {
      const { value, done } = await reader.read();
      if (done) break;
      try { await fn(value); } catch { try { value.close(); } catch {} }
    }
  }

  window.startBuffer = async () => {
    try {
      if (!("VideoEncoder" in window) || !("MediaStreamTrackProcessor" in window)) throw new Error("this build can't encode video");
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { width: { max: 1280 }, height: { max: 720 }, frameRate: { max: FPS } }, audio: true });
      streams.push(s);
      running = true;
      const [v] = s.getVideoTracks(), [a] = s.getAudioTracks();
      if (!v) throw new Error("no picture from the tab");
      v.addEventListener("ended", () => window.gpClip.event({ kind: "ended" }));
      pump(v, onFrame);
      let audioP = null;
      if (a) pump(a, async (ad) => {
        if (aoff == null) aoff = nowUs() - ad.timestamp;
        if (!aenc) { audioP ??= configureAudio(ad.sampleRate, ad.numberOfChannels); aenc = (await audioP) ?? false; }
        if (aenc && aenc.encodeQueueSize < 20) aenc.encode(ad);
        ad.close();
      });
      return { ok: true };
    } catch (e) { return { error: e.message || String(e) }; }
  };
  window.stopBuffer = () => {
    running = false;
    for (const s of streams) for (const t of s.getTracks()) t.stop();
    streams = [];
    try { venc?.close(); } catch {}
    try { aenc?.close?.(); } catch {}
    ring = []; bytes = 0;
    return true;
  };
  window.bufferStats = () => {
    const vs = ring.filter((e) => e.t === "v");
    return { bytes, peak, cap: CAP, drops, items: ring.length, seconds: vs.length > 1 ? (vs.at(-1).ts - vs[0].ts) / 1e6 : 0, width: w, height: h, audio: !!audio };
  };
  window.clipNow = (id) => {
    const items = ring.slice().sort((x, y) => x.ts - y.ts);
    const first = items.findIndex((e) => e.t === "v" && e.key);
    if (first < 0) return { error: "Nothing to save yet: the buffer is empty." };
    const start = items[first].ts;
    const list = items.filter((e) => e.ts >= start && (e.t === "v" || audio));
    const file = mux(list, start);
    const seconds = (list.at(-1).ts - start) / 1e6;
    window.gpClip.save(id, file, seconds);
    return { ok: true, seconds, bytes: file.byteLength };
  };

  // ---------- A minimal webm (Matroska) writer ----------
  const te = new TextEncoder();
  function cat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const be = (n, len) => { const b = new Uint8Array(len); for (let i = len - 1; i >= 0; i--) { b[i] = n % 256; n = Math.floor(n / 256); } return b; };
  const idb = (id) => be(id, id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1);
  function vsize(n) { for (let len = 1; len <= 8; len++) if (n < 2 ** (7 * len) - 1) return be(n + 2 ** (7 * len), len); throw new Error("too big"); }
  const el = (id, ...parts) => { const body = cat(parts); return cat([idb(id), vsize(body.length), body]); };
  const uint = (id, n) => { let len = 1; while (n >= 2 ** (8 * len)) len++; return el(id, be(n, len)); };
  const flt = (id, x) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x); return el(id, b); };
  const str = (id, s) => el(id, te.encode(s));
  function opusHead(rate, ch) {
    const b = new Uint8Array(19), dv = new DataView(b.buffer);
    b.set(te.encode("OpusHead")); b[8] = 1; b[9] = ch; dv.setUint16(10, 312, true); dv.setUint32(12, rate, true); dv.setInt16(16, 0, true); b[18] = 0;
    return b;
  }
  function mux(list, start) {
    const ms = (ts) => Math.max(0, Math.round((ts - start) / 1000));
    const clusters = [];
    let cur = null;
    const close = () => { if (cur) clusters.push(el(0x1f43b675, uint(0xe7, cur.at), ...cur.blocks)); cur = null; };
    for (const e of list) {
      const t = ms(e.ts);
      if (!cur || (e.t === "v" && e.key) || t - cur.at > 30000) { close(); cur = { at: t, blocks: [] }; }
      const head = new Uint8Array(4);
      head[0] = e.t === "v" ? 0x81 : 0x82;
      new DataView(head.buffer).setInt16(1, t - cur.at);
      head[3] = e.key ? 0x80 : 0;
      cur.blocks.push(el(0xa3, head, e.data));
    }
    close();
    const duration = ms(list.at(-1).ts) + 33;
    const tracks = [el(0xae, uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), str(0x86, "V_VP8"), el(0xe0, uint(0xb0, w), uint(0xba, h)))];
    if (audio && list.some((e) => e.t === "a")) {
      const desc = audio.desc && te.encode("OpusHead").every((c, i) => audio.desc[i] === c) ? audio.desc : opusHead(audio.rate, audio.ch);
      tracks.push(el(0xae, uint(0xd7, 2), uint(0x73c5, 2), uint(0x83, 2), str(0x86, "A_OPUS"), el(0x63a2, desc), el(0xe1, flt(0xb5, audio.rate), uint(0x9f, audio.ch))));
    }
    const header = el(0x1a45dfa3, uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), str(0x4282, "webm"), uint(0x4287, 4), uint(0x4285, 2));
    const info = el(0x1549a966, uint(0x2ad7b1, 1000000), str(0x4d80, "Ghost-Prime"), str(0x5741, "Ghost-Prime"), flt(0x4489, duration));
    return cat([header, el(0x18538067, info, el(0x1654ae6b, ...tracks), ...clusters)]);
  }
})();
