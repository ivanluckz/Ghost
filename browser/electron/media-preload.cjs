// Media island support, registered as a session preload for every tab (electron/media.js).
// It puts a small hook into the page's own world before the page's scripts run, so the
// browser can read what's playing (the Media Session metadata sites like Spotify and
// YouTube publish) and press the site's own play / pause / next / previous / seek
// handlers, the same ones a keyboard's media keys would reach. Nothing here talks to the
// main process: main reads and drives it with webContents.executeJavaScript.
const { webFrame } = require("electron");

const HOOK = `(() => {
  if (window.__gpMediaHook || !navigator.mediaSession) return;
  const ms = navigator.mediaSession;
  const handlers = {};
  let pos = null;
  const els = new Set(); // media elements that ever played, attached to the page or not (Spotify keeps its own)
  const setHandler = ms.setActionHandler.bind(ms);
  ms.setActionHandler = (action, fn) => { handlers[action] = fn; return setHandler(action, fn); };
  if (ms.setPositionState) {
    const setPos = ms.setPositionState.bind(ms);
    ms.setPositionState = (s) => { pos = s && s.duration ? { ...s, at: Date.now() } : null; return setPos(s); };
  }
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { els.add(this); scale(this); return play.apply(this, arguments); };
  document.addEventListener("play", (e) => { if (e.target instanceof HTMLMediaElement) { els.add(e.target); scale(e.target); } }, true);

  // data-gp-wallpaper: the video wallpaper on our own pages (ui/fx-video-wall.js) isn't "now playing".
  const all = () => [...new Set([...els, ...document.querySelectorAll("video, audio")])].filter((m) => (m.isConnected || els.has(m)) && !m.dataset?.gpWallpaper);
  const main = () => {
    const list = all();
    return list.find((m) => !m.paused && !m.ended) || list.find((m) => m.currentTime > 0) || list[0] || null;
  };
  const bigVideo = () => [...document.querySelectorAll("video")].filter((v) => v.videoWidth > 0)
    .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] || null;
  // Per-tab volume (electron/tab-volume.js). Chromium has no per-tab volume, so every
  // media element and Web Audio graph in the page is scaled here. The page still reads
  // back the volume it set, so its own volume slider doesn't jump.
  let vol = 1;
  const pageVol = new WeakMap();
  const vd = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "volume");
  const scale = (m) => {
    if (!pageVol.has(m)) { if (vol === 1) return; pageVol.set(m, vd.get.call(m)); }
    try { vd.set.call(m, pageVol.get(m) * vol); } catch {}
  };
  Object.defineProperty(HTMLMediaElement.prototype, "volume", { configurable: true, enumerable: vd.enumerable,
    get() { return pageVol.has(this) ? pageVol.get(this) : vd.get.call(this); },
    set(v) { vd.set.call(this, v); pageVol.set(this, vd.get.call(this)); scale(this); } });
  // Web Audio: whatever connects to a context's speakers goes through one gain node per context.
  const gains = new Set();
  if (window.AudioNode && window.AudioDestinationNode) {
    const AN = AudioNode.prototype;
    const connect = AN.connect, disconnect = AN.disconnect;
    const masters = new WeakMap();
    const master = (dest) => {
      if (window.OfflineAudioContext && dest.context instanceof OfflineAudioContext) return dest; // rendering to a buffer, not the speakers
      let g = masters.get(dest);
      if (!g) {
        g = dest.context.createGain();
        g.gain.value = vol;
        connect.call(g, dest);
        masters.set(dest, g);
        gains.add(new WeakRef(g));
      }
      return g;
    };
    AN.connect = function (dest, ...rest) {
      if (!(dest instanceof AudioDestinationNode)) return connect.call(this, dest, ...rest);
      connect.call(this, master(dest), ...rest);
      return dest;
    };
    AN.disconnect = function (dest, ...rest) {
      return disconnect.call(this, dest instanceof AudioDestinationNode ? master(dest) : dest, ...rest);
    };
  }

  const art = (list) => {
    const a = [...(list || [])].sort((x, y) => (parseInt(y.sizes) || 0) - (parseInt(x.sizes) || 0))[0];
    return a && /^https?:|^data:image\\//.test(a.src) ? a.src : "";
  };

  const hook = {
    state() {
      const m = main();
      const md = ms.metadata;
      let position = null, duration = null, rate = 1;
      if (pos) {
        rate = pos.playbackRate || 1;
        const playing = ms.playbackState === "playing" || (m && !m.paused);
        position = Math.min(pos.duration, (pos.position || 0) + (playing ? ((Date.now() - pos.at) / 1000) * rate : 0));
        duration = pos.duration;
      } else if (m && isFinite(m.duration) && m.duration > 0) {
        position = m.currentTime; duration = m.duration; rate = m.playbackRate || 1;
      }
      const playing = ms.playbackState === "playing" ? true : ms.playbackState === "paused" ? false : !!(m && !m.paused && !m.ended);
      return {
        title: md?.title || "", artist: md?.artist || "", album: md?.album || "", artwork: art(md?.artwork),
        playing, position, duration, rate,
        canPrev: !!handlers.previoustrack, canNext: !!handlers.nexttrack, canSeek: !!handlers.seekto || !!m,
        hasMedia: !!m || !!md, hasVideo: !!bigVideo(), inPip: !!document.pictureInPictureElement,
      };
    },
    act(action, arg) {
      const m = main();
      if (action === "toggle") action = hook.state().playing ? "pause" : "play";
      const fn = handlers[action];
      if (fn) { try { fn(action === "seekto" ? { action, seekTime: arg } : { action }); return true; } catch {} }
      if (!m) return false;
      if (action === "play") m.play();
      else if (action === "pause") m.pause();
      else if (action === "seekto") m.currentTime = arg;
      else return false;
      return true;
    },
    async pip() {
      if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return "closed"; }
      const v = bigVideo();
      if (!v) return "no-video";
      v.disablePictureInPicture = false;
      await v.requestPictureInPicture();
      return "opened";
    },
    setVolume(v) {
      vol = Math.min(1, Math.max(0, Number(v) || 0));
      for (const m of new Set([...els, ...document.querySelectorAll("video, audio")])) scale(m);
      for (const ref of gains) { const g = ref.deref(); if (g) g.gain.value = vol; else gains.delete(ref); }
      return vol;
    },
  };
  Object.defineProperty(window, "__gpMediaHook", { value: hook });
})();`;

// Runs in the page's main world, ahead of the page's own scripts.
webFrame.executeJavaScript(HOOK).catch(() => {});
