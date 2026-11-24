// Video wallpapers (electron/video-wallpaper.js): a saved video (or an animated GIF/APNG) played
// muted and looped behind the UI, drawn through a small WebGL shader that applies the chosen look
// ("effect"), at a reduced resolution (≤1280px wide) and ≤30 fps. The same file runs in the main
// window (behind the chrome), the new-tab page, the lock screen, ghost:// pages, the video settings
// page and the hidden probe window that makes thumbnails. Without WebGL it falls back to a 2D canvas
// with CSS filters. The main window also samples the drawn frames (after the effect) for the
// "Match wallpaper" accent: a 32×18 copy every ~2 s, k-means into 4 colours, the most vivid wins.
//
//   window.gpVideoWall.create(container, opts) → wall { set(cfg), destroy(), canvas, state }
//     opts: { maxWidth, fps, onColours({ accent, colors }), sampleMs, onError(message), onReady() }
//     cfg (main's videoWallPayload): { src, kind: "video"|"anim", effect, strength, blur, bright, dim,
//       animate, duo: [hex, hex], gradient ({ style, colors, angle, intensity }), blend, paused, pickup }
//     The system's reduced-motion setting shows a still frame.
//   window.gpVideoWall.EFFECTS, .dominant(rgba, n?), .probe(src, kind), .Renderer
(() => {
  if (window.gpVideoWall) return;
  const EFFECTS = [
    ["original", "Original"], ["crimson", "Crimson glow"], ["duotone", "Duotone"], ["neon", "Neon"], ["sunset", "Sunset"],
    ["ocean", "Ocean"], ["aurora", "Aurora"], ["vaporwave", "Vaporwave"], ["mono", "Mono"], ["nightdim", "Night dim"],
    ["glass", "Blur glass"], ["gradient", "Custom gradient"],
  ];
  const EFFECT_NUM = Object.fromEntries(EFFECTS.map(([id], i) => [id, i]));
  const BLENDS = ["soft-light", "overlay", "screen", "multiply", "color"];
  const GSTYLES = ["aurora", "mesh", "linear", "radial"];
  const rmq = matchMedia("(prefers-reduced-motion: reduce)");

  const hexRgb = (hex, d = [1, 0, 0.2]) => {
    if (!/^#[0-9a-f]{6}$/i.test(hex ?? "")) return d;
    const n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  };
  const toHex = (r, g, b) => `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;

  // ---------- The shader ----------
  const VERT = `attribute vec2 p; varying vec2 v; uniform vec4 uCover;
    void main() { v = (p * 0.5 + 0.5) * uCover.xy + uCover.zw; gl_Position = vec4(p, 0.0, 1.0); }`;
  const FRAG = `precision mediump float;
varying vec2 v;
uniform sampler2D uTex;
uniform vec2 uRes;
uniform float uTime, uEffect, uStrength, uBright, uDim, uHue, uBlur;
uniform vec3 uC1, uC2, uG0, uG1, uG2, uG3;
uniform float uGStyle, uGAngle, uGK, uBlend;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 sat(vec3 c, float s) { return mix(vec3(luma(c)), c, s); }
vec3 hueRot(vec3 c, float a) { vec3 k = vec3(0.57735); float ca = cos(a); return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca); }
vec3 bOverlay(vec3 a, vec3 b) { return mix(2.0 * a * b, 1.0 - 2.0 * (1.0 - a) * (1.0 - b), step(0.5, a)); }
vec3 bSoft(vec3 a, vec3 b) { return mix(2.0 * a * b + a * a * (1.0 - 2.0 * b), sqrt(a) * (2.0 * b - 1.0) + 2.0 * a * (1.0 - b), step(0.5, b)); }
vec3 bScreen(vec3 a, vec3 b) { return 1.0 - (1.0 - a) * (1.0 - b); }
vec3 blendM(vec3 a, vec3 b, float m) {
  if (m < 0.5) return bSoft(a, b);
  if (m < 1.5) return bOverlay(a, b);
  if (m < 2.5) return bScreen(a, b);
  if (m < 3.5) return a * b;
  return b * (0.25 + luma(a) * 1.5);
}
vec3 tap(vec2 uv) { return texture2D(uTex, clamp(uv, 0.001, 0.999)).rgb; }
vec3 blurred(vec2 uv, float r) {
  vec2 px = r / uRes; vec3 s = tap(uv) * 0.16;
  s += (tap(uv + vec2(px.x, 0.0)) + tap(uv - vec2(px.x, 0.0)) + tap(uv + vec2(0.0, px.y)) + tap(uv - vec2(0.0, px.y))) * 0.09;
  s += (tap(uv + px * 0.7) + tap(uv - px * 0.7) + tap(uv + vec2(px.x, -px.y) * 0.7) + tap(uv + vec2(-px.x, px.y) * 0.7)) * 0.075;
  s += (tap(uv + vec2(px.x * 2.0, 0.0)) + tap(uv - vec2(px.x * 2.0, 0.0)) + tap(uv + vec2(0.0, px.y * 2.0)) + tap(uv - vec2(0.0, px.y * 2.0))) * 0.045;
  return s;
}
vec3 gcol(float i) { if (i < 0.5) return uG0; if (i < 1.5) return uG1; if (i < 2.5) return uG2; return uG3; }
vec3 gradientAt(vec2 uv) {
  vec2 q = vec2(uv.x, 1.0 - uv.y);
  if (uGStyle > 1.5 && uGStyle < 2.5) { // linear, angle like CSS (0deg = up)
    float a = radians(uGAngle); vec2 d = vec2(sin(a), -cos(a));
    float t = clamp(dot(q - 0.5, d) / (abs(d.x) * 0.5 + abs(d.y) * 0.5) * 0.5 + 0.5, 0.0, 1.0) * 3.0;
    return t < 1.0 ? mix(uG0, uG1, t) : t < 2.0 ? mix(uG1, uG2, t - 1.0) : mix(uG2, uG3, t - 2.0);
  }
  if (uGStyle > 2.5) { // radial
    float t = clamp(length(q - vec2(0.5, 0.38)) / 0.75, 0.0, 1.0) * 3.0;
    return t < 1.0 ? mix(uG0, uG1, t) : t < 2.0 ? mix(uG1, uG2, t - 1.0) : mix(uG2, uG3, t - 2.0);
  }
  vec3 acc = mix(uG0, uG3, q.y) * 0.25; float w = 0.25;
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    vec2 c = uGStyle < 0.5 ? vec2(fi == 0.0 ? 0.2 : fi == 1.0 ? 0.82 : fi == 2.0 ? 0.72 : 0.14, fi == 0.0 ? 0.22 : fi == 1.0 ? 0.14 : fi == 2.0 ? 0.88 : 0.86)
                           : vec2(fi == 1.0 || fi == 2.0 ? 1.0 : 0.0, fi >= 2.0 ? 1.0 : 0.0);
    float k = exp(-pow(length(q - c) / (uGStyle < 0.5 ? 0.42 : 0.62), 2.0) * 2.0);
    acc += gcol(fi) * k; w += k;
  }
  return acc / w;
}
float vign(vec2 uv) { vec2 d = uv - 0.5; return smoothstep(0.95, 0.25, length(d * vec2(1.15, 1.0))); }
float rand(vec2 c) { return fract(sin(dot(c, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 uv = v;
  vec3 o = uBlur > 0.05 ? blurred(uv, uBlur) : tap(uv);
  vec3 c = o; float l = luma(o);
  float e = uEffect;
  if (e > 0.5 && e < 1.5) { // crimson glow: shadows into deep red, highlights hot, a red rim
    vec3 duo = mix(vec3(0.05, 0.0, 0.015), vec3(1.0, 0.1, 0.24), smoothstep(0.02, 0.85, l));
    duo = mix(duo, vec3(1.0, 0.82, 0.76), smoothstep(0.78, 1.0, l));
    c = mix(duo, sat(o, 0.6) * vec3(1.0, 0.55, 0.6), 0.28);
    c += vec3(0.55, 0.02, 0.08) * (1.0 - vign(uv)) * 0.45;
  } else if (e < 2.5 && e > 1.5) { // duotone
    c = mix(uC1, uC2, smoothstep(0.04, 0.96, l));
  } else if (e < 3.5 && e > 2.5) { // neon: saturated, punchy, magenta/cyan edges
    vec2 px = 1.5 / uRes;
    float edge = length(tap(uv + vec2(px.x, 0.0)) - tap(uv - vec2(px.x, 0.0))) + length(tap(uv + vec2(0.0, px.y)) - tap(uv - vec2(0.0, px.y)));
    c = pow(sat(o, 1.9), vec3(1.35)) * 1.15;
    c = mix(c, c * vec3(0.9, 0.35, 1.1) + vec3(0.0, 0.25, 0.35) * l, 0.45);
    c += mix(vec3(1.0, 0.1, 0.8), vec3(0.1, 0.95, 1.0), uv.x) * smoothstep(0.08, 0.5, edge) * 0.9;
  } else if (e < 4.5 && e > 3.5) { // sunset: violet sky down to orange
    vec3 g = mix(vec3(1.0, 0.5, 0.16), vec3(0.62, 0.12, 0.5), uv.y);
    c = bSoft(o, g) * 1.08 + vec3(0.06, 0.01, 0.0);
  } else if (e < 5.5 && e > 4.5) { // ocean
    vec3 g = mix(vec3(0.0, 0.3, 0.55), vec3(0.05, 0.78, 0.78), uv.y);
    c = bSoft(sat(o, 0.75), g) * vec3(0.85, 1.0, 1.1);
  } else if (e < 6.5 && e > 5.5) { // aurora: a sweeping green/violet band
    float sw = sin(uv.x * 3.2 + uTime * 0.35 + sin(uv.y * 2.4 - uTime * 0.2) * 1.6) * 0.5 + 0.5;
    vec3 ac = mix(vec3(0.1, 0.95, 0.62), vec3(0.58, 0.22, 1.0), sw);
    float band = smoothstep(0.15, 0.9, uv.y + sin(uv.x * 4.0 + uTime * 0.5) * 0.12);
    c = bScreen(o * 0.82, ac * (0.25 + 0.5 * band));
  } else if (e < 7.5 && e > 6.5) { // vaporwave
    vec3 duo = mix(vec3(0.16, 0.02, 0.36), mix(vec3(1.0, 0.36, 0.76), vec3(0.32, 0.95, 1.0), smoothstep(0.45, 0.95, l)), smoothstep(0.05, 0.6, l));
    c = duo * (0.9 + 0.1 * sin(uv.y * uRes.y * 2.2));
  } else if (e < 8.5 && e > 7.5) { // mono
    float m = clamp((l - 0.5) * 1.15 + 0.5, 0.0, 1.0); c = vec3(m);
  } else if (e < 9.5 && e > 8.5) { // night dim: dark, calm, vignette (for readability)
    c = sat(o, 0.8) * 0.5 * (0.35 + 0.65 * vign(uv));
  } else if (e < 10.5 && e > 9.5) { // blur glass: frosted
    c = sat(mix(o, vec3(1.0), 0.07), 1.18) + (rand(uv * uRes) - 0.5) * 0.035;
  } else if (e > 10.5) { // the user's own gradient over the video
    c = mix(o, blendM(o, gradientAt(uv), uBlend), uGK);
  }
  c = mix(o, c, e > 0.5 ? uStrength : 0.0);
  if (abs(uHue) > 0.001) c = hueRot(c, uHue);
  c = c * (1.0 + uBright) * (1.0 - uDim);
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

  // CSS-filter stand-ins when WebGL isn't available (the 2D canvas applies them while drawing).
  const FILTERS = {
    original: "none", crimson: "grayscale(1) sepia(1) hue-rotate(-38deg) saturate(4) contrast(1.1)", duotone: "grayscale(1) contrast(1.15)",
    neon: "saturate(2.4) contrast(1.35) hue-rotate(-20deg)", sunset: "sepia(.45) saturate(1.6) hue-rotate(-15deg)", ocean: "sepia(.3) hue-rotate(160deg) saturate(1.4)",
    aurora: "saturate(1.4) hue-rotate(80deg)", vaporwave: "sepia(.4) hue-rotate(250deg) saturate(2.2) contrast(1.1)", mono: "grayscale(1) contrast(1.15)",
    nightdim: "brightness(.5) saturate(.8)", glass: "blur(6px) saturate(1.2) brightness(1.05)", gradient: "saturate(1.1)",
  };

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false,
        preserveDrawingBuffer: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: false });
      this.gl = gl && this.#init(gl) ? gl : null;
      if (!this.gl) this.ctx = canvas.getContext("2d");
      this.webgl = !!this.gl;
    }
    #init(gl) {
      const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn("[video-wall]", gl.getShaderInfoLog(s)); return null; } return s; };
      const vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG);
      if (!vs || !fs) return false;
      const p = gl.createProgram();
      gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return false;
      gl.useProgram(p);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(p, "p");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      this.tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      this.u = {};
      for (const n of ["uTex", "uRes", "uTime", "uEffect", "uStrength", "uBright", "uDim", "uHue", "uBlur", "uC1", "uC2", "uG0", "uG1", "uG2", "uG3", "uGStyle", "uGAngle", "uGK", "uBlend", "uCover"]) this.u[n] = gl.getUniformLocation(p, n);
      return true;
    }
    /** Draws one frame of source (video, VideoFrame, ImageBitmap) with cfg at time t (s). */
    draw(source, sw, sh, cfg, t) {
      const { canvas } = this, W = canvas.width, H = canvas.height;
      if (!W || !H || !sw || !sh) return false;
      // Cover-fit: crop the source to the canvas's aspect.
      const sa = sw / sh, ca = W / H;
      const sx = sa > ca ? ca / sa : 1, sy = sa > ca ? 1 : sa / ca;
      const effect = EFFECT_NUM[cfg.effect] ?? 0;
      const strength = Math.max(0, Math.min(1, cfg.strength ?? 0.85));
      const blur = (cfg.blur ?? 0) + (cfg.effect === "glass" ? 6 : 0) + (cfg.extraBlur ?? 0);
      const hue = cfg.animate && !rmq.matches ?(t * 0.06) % (Math.PI * 2) : 0;
      const bright = (cfg.bright ?? 0), dim = Math.max(0, Math.min(0.9, (cfg.dim ?? 0) + (cfg.extraDim ?? 0)));
      if (this.gl) {
        const gl = this.gl, u = this.u;
        gl.viewport(0, 0, W, H);
        try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source); } catch { return false; }
        gl.uniform4f(u.uCover, sx, sy, (1 - sx) / 2, (1 - sy) / 2);
        gl.uniform2f(u.uRes, W, H);
        gl.uniform1f(u.uTime, t);
        gl.uniform1f(u.uEffect, effect);
        gl.uniform1f(u.uStrength, strength);
        gl.uniform1f(u.uBright, bright);
        gl.uniform1f(u.uDim, dim);
        gl.uniform1f(u.uHue, hue);
        gl.uniform1f(u.uBlur, blur * (W / 1280) * 2.2);
        const duo = cfg.duo ?? [];
        gl.uniform3fv(u.uC1, hexRgb(duo[0], [0.06, 0.02, 0.2]));
        gl.uniform3fv(u.uC2, hexRgb(duo[1], [1, 0.3, 0.45]));
        const gc = (cfg.gradient?.colors ?? ["#ff1a3c", "#6a2ae0"]).map((c) => hexRgb(c));
        for (let i = 0; i < 4; i++) gl.uniform3fv(u[`uG${i}`], gc[i % gc.length]);
        gl.uniform1f(u.uGStyle, Math.max(0, GSTYLES.indexOf(cfg.gradient?.style ?? "aurora")));
        gl.uniform1f(u.uGAngle, cfg.gradient?.angle ?? 135);
        gl.uniform1f(u.uGK, Math.max(0, Math.min(1, cfg.gradient?.intensity ?? 0.85)));
        gl.uniform1f(u.uBlend, Math.max(0, BLENDS.indexOf(cfg.blend ?? "soft-light")));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return true;
      }
      const ctx = this.ctx;
      ctx.filter = [FILTERS[cfg.effect] ?? "none", blur > 0.05 ? `blur(${blur * (W / 1280)}px)` : "", hue ? `hue-rotate(${hue}rad)` : "",
        bright || dim ? `brightness(${(1 + bright) * (1 - dim)})` : ""].filter((f) => f && f !== "none").join(" ") || "none";
      const cw = sw * sx, ch = sh * sy;
      ctx.drawImage(source, (sw - cw) / 2, (sh - ch) / 2, cw, ch, 0, 0, W, H);
      ctx.filter = "none";
      if (cfg.effect === "duotone" || cfg.effect === "gradient") {
        const cs = cfg.effect === "duotone" ? (cfg.duo ?? ["#100433", "#ff4d73"]) : (cfg.gradient?.colors ?? ["#ff1a3c", "#6a2ae0"]);
        const g = ctx.createLinearGradient(0, H, W, 0);
        cs.forEach((c, i) => g.addColorStop(i / Math.max(1, cs.length - 1), c));
        ctx.globalCompositeOperation = cfg.effect === "duotone" ? "color" : (cfg.blend ?? "soft-light");
        ctx.globalAlpha = strength;
        ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
      }
      return true;
    }
  }

  // ---------- Colours: k-means on a tiny frame ----------
  /** rgba: Uint8ClampedArray of a small frame. → { accent: hex|null, colors: [hex…] (by share), clusters } */
  function dominant(rgba, k = 4) {
    const pts = [];
    for (let i = 0; i + 3 < rgba.length; i += 4) pts.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
    if (!pts.length) return { accent: null, colors: [], clusters: [] };
    // Deterministic seeds: the darkest, the brightest, then whichever pixels are farthest from the seeds so far.
    const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
    const lum = (p) => p[0] * 0.2126 + p[1] * 0.7152 + p[2] * 0.0722;
    let cents = [pts.reduce((a, b) => (lum(b) < lum(a) ? b : a)).slice(), pts.reduce((a, b) => (lum(b) > lum(a) ? b : a)).slice()];
    while (cents.length < k) {
      let best = pts[0], bd = -1;
      for (const p of pts) { const d = Math.min(...cents.map((c) => d2(p, c))); if (d > bd) { bd = d; best = p; } }
      cents.push(best.slice());
    }
    const assign = new Uint8Array(pts.length);
    for (let it = 0; it < 8; it++) {
      const sums = cents.map(() => [0, 0, 0, 0]);
      pts.forEach((p, i) => {
        let bi = 0, bd = Infinity;
        cents.forEach((c, j) => { const d = d2(p, c); if (d < bd) { bd = d; bi = j; } });
        assign[i] = bi;
        const s = sums[bi]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
      });
      cents = cents.map((c, j) => (sums[j][3] ? [sums[j][0] / sums[j][3], sums[j][1] / sums[j][3], sums[j][2] / sums[j][3]] : c));
    }
    const counts = cents.map(() => 0);
    for (const a of assign) counts[a]++;
    const clusters = cents.map((c, j) => {
      const mx = Math.max(...c), mn = Math.min(...c);
      const C = (mx - mn) / 255, V = mx / 255;
      return { hex: toHex(...c), share: counts[j] / pts.length, C, V, vib: C * (0.45 + 0.55 * V) };
    }).filter((c) => c.share > 0).sort((a, b) => b.share - a.share);
    // The accent: the most vivid colour that covers a fair part of the frame. Greys and near-blacks don't count.
    const cand = clusters.filter((c) => c.C > 0.16 && c.V > 0.18 && c.share > 0.04);
    const accent = cand.sort((a, b) => b.share ** 0.55 * b.vib ** 1.6 - a.share ** 0.55 * a.vib ** 1.6)[0]?.hex ?? null;
    return { accent, colors: clusters.slice(0, 4).map((c) => c.hex), clusters };
  }
  const rgbDist = (a, b) => { const x = hexRgb(a, [0, 0, 0]), y = hexRgb(b, [0, 0, 0]); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) * 255; };

  // ---------- Sources ----------
  // A <video> element, or an animated image decoded frame by frame with WebCodecs' ImageDecoder.
  function videoSource(src, { onReady, onError }) {
    const v = document.createElement("video");
    Object.assign(v, { muted: true, loop: true, playsInline: true, autoplay: false, preload: "auto", disableRemotePlayback: true });
    v.defaultMuted = true;
    v.crossOrigin = "anonymous"; // the frames are read back for colour pickup
    v.setAttribute("aria-hidden", "true");
    v.dataset.gpWallpaper = "1"; // not "now playing" for the island (electron/media-preload.cjs)
    let failed = false;
    const fail = (msg) => { if (failed) return; failed = true; onError?.(msg); };
    v.addEventListener("loadeddata", () => onReady?.(), { once: true });
    v.addEventListener("error", () => fail(v.error?.message || `This video can't be played here (error ${v.error?.code ?? "?"}).`));
    const timer = setTimeout(() => { if (v.readyState < 2 && !document.hidden) fail("The video didn't start in time."); }, 15000);
    v.src = src;
    return {
      kind: "video", el: v,
      get ready() { return v.readyState >= 2; },
      get size() { return [v.videoWidth, v.videoHeight]; },
      frame: () => v,
      play: () => { if (v.paused) v.play().catch(() => {}); },
      pause: () => { if (!v.paused) v.pause(); },
      get playing() { return !v.paused && !v.ended; },
      destroy: () => { failed = true; clearTimeout(timer); v.pause(); v.removeAttribute("src"); v.load(); },
    };
  }
  function animSource(src, { onReady, onError, onFrame }) {
    let dec = null, frame = null, idx = 0, count = 1, timer = null, playing = false, dead = false, ready = false;
    const size = [0, 0];
    const next = async () => {
      if (dead || !dec) return;
      try {
        const r = await dec.decode({ frameIndex: idx });
        if (dead) { r.image.close(); return; }
        frame?.close();
        frame = r.image; size[0] = frame.displayWidth; size[1] = frame.displayHeight;
        if (!ready) { ready = true; onReady?.(); }
        onFrame?.();
        const ms = Math.max(20, (frame.duration ?? 100000) / 1000);
        idx = (idx + 1) % Math.max(1, count);
        if (playing && count > 1) timer = setTimeout(next, ms);
      } catch (e) { if (!dead) onError?.(`This animation can't be shown (${e.message}).`); }
    };
    (async () => {
      try {
        if (!("ImageDecoder" in window)) throw new Error("no ImageDecoder");
        const r = await fetch(src);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const type = r.headers.get("content-type") || "image/gif";
        dec = new ImageDecoder({ data: r.body, type });
        await dec.tracks.ready;
        await dec.completed.catch(() => {});
        count = dec.tracks.selectedTrack?.frameCount ?? 1;
        next();
      } catch (e) { if (!dead) onError?.(`This animation can't be shown (${e.message}).`); }
    })();
    return {
      kind: "anim",
      get ready() { return ready; },
      get size() { return size; },
      frame: () => frame,
      play: () => { if (playing) return; playing = true; clearTimeout(timer); if (ready) next(); },
      pause: () => { playing = false; clearTimeout(timer); },
      get playing() { return playing; },
      destroy: () => { dead = true; clearTimeout(timer); frame?.close(); frame = null; try { dec?.close(); } catch {} },
    };
  }

  // ---------- A wallpaper in a container ----------
  function create(container, opts = {}) {
    const o = { maxWidth: 1280, fps: 30, sampleMs: 2000, ...opts };
    const canvas = document.createElement("canvas");
    canvas.className = "gp-vw";
    canvas.setAttribute("aria-hidden", "true");
    container.append(canvas);
    const r = new Renderer(canvas);
    let cfg = null, src = null, source = null, raf = 0, lastDraw = 0, lastSample = -1e9, sampledSince = false, dirty = true, dead = false;
    let lastColours = null;
    const t0 = performance.now();
    const state = { webgl: r.webgl, frames: 0, samples: 0, playing: false, error: null, lastColours: null, effect: null };

    const resize = () => {
      const w = container.clientWidth || innerWidth, h = container.clientHeight || innerHeight;
      const scale = Math.min(1, o.maxWidth / Math.max(1, w), Math.min(devicePixelRatio || 1, 1));
      const W = Math.max(16, Math.round(w * scale)), H = Math.max(9, Math.round(h * scale));
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; dirty = true; kick(); }
    };
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const shouldPlay = () => !!cfg && !cfg.paused && !document.hidden && !rmq.matches;
    function sync() {
      if (!source) return;
      if (shouldPlay()) source.play(); else source.pause();
      state.playing = shouldPlay();
      kick();
    }
    function kick() { if (!raf && !dead) raf = requestAnimationFrame(frame); }
    function frame(now) {
      raf = 0;
      if (dead || !source) return;
      const playing = shouldPlay();
      if (!source.ready) { if (playing || dirty) setTimeout(kick, 100); return; }
      if (dirty || playing) {
        if (now - lastDraw >= 1000 / o.fps - 3 || dirty) {
          const [sw, sh] = source.size;
          const f = source.frame();
          if (f && r.draw(f, sw, sh, cfg, (now - t0) / 1000)) {
            lastDraw = now; dirty = false; state.frames++;
            // Colour pickup reads the drawn canvas right away (no preserveDrawingBuffer needed).
            if (o.onColours && cfg.pickup !== false && (now - lastSample >= o.sampleMs || !sampledSince)) { lastSample = now; sampledSince = true; sample(); }
          }
        }
      }
      if (playing) kick();
    }
    const sc = document.createElement("canvas");
    sc.width = 32; sc.height = 18;
    const sctx = sc.getContext("2d", { willReadFrequently: true });
    function sample() {
      try {
        sctx.drawImage(canvas, 0, 0, 32, 18);
        const d = dominant(sctx.getImageData(0, 0, 32, 18).data);
        state.samples++;
        // Barely changed: no update, so the app isn't re-skinned for nothing.
        if (lastColours && (d.accent === lastColours.accent || (d.accent && lastColours.accent && rgbDist(d.accent, lastColours.accent) < 14))) return;
        lastColours = d;
        state.lastColours = { accent: d.accent, colors: d.colors };
        o.onColours({ accent: d.accent, colors: d.colors });
      } catch (e) { state.error = `sample: ${e.message}`; }
    }
    function load(next) {
      source?.destroy();
      source = null;
      src = next?.src ?? null;
      lastColours = null; sampledSince = false; state.error = null;
      if (!src) return;
      const hooks = { onReady: () => { dirty = true; sync(); o.onReady?.(); }, onError: (m) => { state.error = m; o.onError?.(m); }, onFrame: () => { dirty = true; kick(); } };
      source = next.kind === "anim" ? animSource(src, hooks) : videoSource(src, hooks);
    }
    const onVis = () => sync();
    document.addEventListener("visibilitychange", onVis);
    rmq.addEventListener?.("change", onVis);
    resize();

    return {
      canvas, state,
      get video() { return source?.kind === "video" ? source.el : null; },
      set(next) {
        if (dead) return;
        if (!next?.src) { load(null); cfg = null; canvas.hidden = true; return; }
        canvas.hidden = false;
        if (next.src !== src || next.kind !== cfg?.kind) load(next);
        if (cfg?.pickup === false && next.pickup !== false) sampledSince = false;
        cfg = { ...next };
        state.effect = cfg.effect;
        dirty = true;
        sync();
      },
      redraw() { dirty = true; kick(); },
      sampleNow() { lastSample = -1e9; sampledSince = false; lastColours = null; dirty = true; kick(); },
      destroy() {
        dead = true; cancelAnimationFrame(raf); ro.disconnect();
        document.removeEventListener("visibilitychange", onVis);
        rmq.removeEventListener?.("change", onVis);
        source?.destroy(); canvas.remove();
      },
    };
  }

  // ---------- Probe: can it play, how big is it, and a thumbnail ----------
  function probe(src, kind = "video") {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); s?.destroy(); resolve(v); };
      const timer = setTimeout(() => finish({ ok: false, error: "The file didn't load in time." }), 20000);
      const thumb = (img, w, h) => {
        const c = document.createElement("canvas");
        c.width = 320; c.height = 180;
        const sa = w / h, ca = 320 / 180, sx = sa > ca ? ca / sa : 1, sy = sa > ca ? 1 : sa / ca;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, (w - w * sx) / 2, (h - h * sy) / 2, w * sx, h * sy, 0, 0, 320, 180);
        const d = dominant(ctx.getImageData(0, 0, 320, 180).data);
        return { thumb: c.toDataURL("image/jpeg", 0.82), colors: d.colors, accent: d.accent };
      };
      let s = null;
      if (kind === "anim") {
        s = animSource(src, {
          onReady: () => { const [w, h] = s.size; finish({ ok: true, width: w, height: h, duration: 0, ...thumb(s.frame(), w, h) }); },
          onError: (m) => finish({ ok: false, error: m }),
        });
        return;
      }
      s = videoSource(src, {
        onReady: () => {
          const v = s.el;
          if (!v.videoWidth) return finish({ ok: false, error: "That file has no video track Ghost-Prime can show." });
          const at = Number.isFinite(v.duration) ? Math.min(1, v.duration * 0.1) : 0;
          const grab = () => finish({ ok: true, width: v.videoWidth, height: v.videoHeight, duration: Number.isFinite(v.duration) ? v.duration : 0, ...thumb(v, v.videoWidth, v.videoHeight) });
          if (at > 0.05) { v.addEventListener("seeked", grab, { once: true }); v.currentTime = at; } else grab();
        },
        onError: (m) => finish({ ok: false, error: m }),
      });
    });
  }

  window.gpVideoWall = { create, probe, dominant, Renderer, EFFECTS, BLENDS, videoSource, animSource };
})();
