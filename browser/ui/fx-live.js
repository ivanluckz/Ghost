// Live wallpapers: animated scenes drawn on a canvas (no video files). Used by the
// new-tab page (full motion) and behind the window chrome (a still frame, redrawn now
// and then: animating under the blurred glass would cost a lot of battery).
//   window.gpLive.mount(el, id, { still })   id: live-hills | live-stars | live-embers | live-rain
//   window.gpLive.unmount(el)
// Colours follow the theme (.theme-day on an ancestor or <body>) and the accent (--gp-accent).
(() => {
  const TAU = Math.PI * 2;
  const rand = (a, b) => a + Math.random() * (b - a);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function hexToRgb(c) {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (m) return m[1].split(",").slice(0, 3).map(Number);
    const h = c.replace("#", "").trim();
    const n = parseInt(h.length === 3 ? h.split("").map((x) => x + x).join("") : h.slice(0, 6), 16);
    return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [255, 26, 60];
  }
  const rgba = ([r, g, b], a) => `rgba(${r},${g},${b},${a})`;
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

  // ---------- Scenes: each is { init(w, h), frame(ctx, w, h, t, dt, look) } ----------

  // Kigali hills: the sky follows the local time of day.
  function skyFor(hour, day) {
    if (day) return { top: [120, 170, 230], bottom: [250, 214, 190], sun: true, stars: 0, lights: 0 };
    if (hour >= 5 && hour < 7) return { top: [40, 50, 110], bottom: [250, 140, 110], sun: true, stars: .2, lights: .4 };
    if (hour >= 7 && hour < 17) return { top: [70, 130, 210], bottom: [230, 200, 190], sun: true, stars: 0, lights: 0 };
    if (hour >= 17 && hour < 19) return { top: [60, 30, 90], bottom: [255, 120, 70], sun: true, stars: .2, lights: .6 };
    return { top: [6, 8, 24], bottom: [40, 20, 50], sun: false, stars: 1, lights: 1 };
  }
  const hills = {
    init(w, h) {
      this.layers = [0, 1, 2, 3].map((i) => ({ seed: rand(0, 1000), y: h * (0.52 + i * 0.1), amp: h * (0.07 - i * 0.008), speed: 2 + i * 4 }));
      this.clouds = Array.from({ length: 6 }, () => ({ x: rand(0, w), y: rand(h * 0.08, h * 0.35), s: rand(0.6, 1.4), v: rand(4, 10) }));
      this.stars = Array.from({ length: 140 }, () => ({ x: rand(0, w), y: rand(0, h * 0.5), r: rand(0.4, 1.3), p: rand(0, TAU) }));
      this.lights = Array.from({ length: 90 }, () => ({ x: rand(0, w), layer: Math.random() < 0.6 ? 1 : 2, d: rand(0, 1), p: rand(0, TAU) }));
    },
    ridge(l, x, t) {
      return l.y - l.amp * (Math.sin((x + l.seed + t * l.speed) * 0.004) * 0.6 + Math.sin((x + l.seed * 2 + t * l.speed) * 0.011) * 0.3 + Math.sin((x + l.seed) * 0.023) * 0.1);
    },
    frame(ctx, w, h, t, dt, look) {
      const sky = skyFor(new Date().getHours() + new Date().getMinutes() / 60, look.day);
      const g = ctx.createLinearGradient(0, 0, 0, h * 0.75);
      g.addColorStop(0, rgba(sky.top, 1));
      g.addColorStop(1, rgba(mix(sky.bottom, look.accent, 0.25), 1));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      for (const s of this.stars) {
        const a = sky.stars * (0.4 + 0.6 * Math.abs(Math.sin(t * 0.8 + s.p)));
        if (a <= 0.02) continue;
        ctx.fillStyle = `rgba(255,255,255,${a})`;
        ctx.fillRect(s.x, s.y, s.r, s.r);
      }
      // Sun or moon, with a soft glow.
      const cx = w * 0.72, cy = h * 0.3;
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, h * 0.35);
      const body = sky.sun ? mix([255, 210, 150], look.accent, 0.2) : [235, 235, 255];
      glow.addColorStop(0, rgba(body, sky.sun ? 0.55 : 0.25));
      glow.addColorStop(1, rgba(body, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = rgba(body, 0.95);
      ctx.beginPath(); ctx.arc(cx, cy, h * 0.045, 0, TAU); ctx.fill();
      // Clouds drift right and wrap.
      for (const c of this.clouds) {
        c.x += c.v * dt;
        if (c.x > w + 200) c.x = -200;
        ctx.fillStyle = look.day || sky.sun ? "rgba(255,255,255,.22)" : "rgba(180,170,220,.08)";
        for (let k = 0; k < 4; k++) { ctx.beginPath(); ctx.ellipse(c.x + k * 34 * c.s, c.y + Math.sin(k) * 6, 52 * c.s, 16 * c.s, 0, 0, TAU); ctx.fill(); }
      }
      // Hills, far to near: each nearer layer darker and moving a touch faster (parallax).
      const far = look.day ? [120, 150, 120] : mix([30, 22, 40], sky.bottom, 0.25);
      const near = look.day ? [40, 70, 50] : [6, 5, 10];
      this.layers.forEach((l, i) => {
        ctx.fillStyle = rgba(mix(far, near, i / (this.layers.length - 1)), 1);
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w + 8; x += 8) ctx.lineTo(x, this.ridge(l, x, t));
        ctx.lineTo(w, h);
        ctx.fill();
        // Mist resting in the valley in front of each far layer.
        if (i < 2) {
          const m = ctx.createLinearGradient(0, l.y - l.amp, 0, l.y + h * 0.08);
          m.addColorStop(0, "rgba(255,255,255,0)");
          m.addColorStop(1, `rgba(255,255,255,${look.day ? 0.12 : 0.04})`);
          ctx.fillStyle = m;
          ctx.fillRect(0, l.y - l.amp, w, h * 0.12);
        }
        // City lights twinkling on the middle hills after dark.
        if (sky.lights && (i === 1 || i === 2)) {
          for (const p of this.lights) {
            if (p.layer !== i) continue;
            const y = this.ridge(l, p.x, t) + p.d * h * 0.08 + 3;
            const a = sky.lights * (0.5 + 0.5 * Math.sin(t * 2 + p.p));
            ctx.fillStyle = `rgba(255,${190 + (p.p * 10) % 50},120,${a})`;
            ctx.fillRect(p.x, y, 1.6, 1.6);
          }
        }
      });
    },
  };

  // Starfield: twinkling stars drifting slowly, a nebula in the accent, and shooting stars.
  const stars = {
    init(w, h) {
      this.stars = Array.from({ length: Math.round((w * h) / 2600) }, () => ({ x: rand(0, w), y: rand(0, h), z: rand(0.2, 1), p: rand(0, TAU) }));
      this.shot = null;
      this.next = rand(3, 8);
    },
    frame(ctx, w, h, t, dt, look) {
      ctx.fillStyle = look.day ? "#1b2140" : "#03030a";
      ctx.fillRect(0, 0, w, h);
      for (const [x, y, r, c] of [[w * 0.25, h * 0.35, h * 0.6, look.accent], [w * 0.8, h * 0.7, h * 0.5, [80, 90, 255]]]) {
        const g = ctx.createRadialGradient(x + Math.sin(t * 0.05) * 40, y, 0, x, y, r);
        g.addColorStop(0, rgba(c, 0.22));
        g.addColorStop(1, rgba(c, 0));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }
      for (const s of this.stars) {
        s.x -= s.z * 6 * dt;
        if (s.x < 0) s.x += w;
        const a = (0.35 + 0.65 * Math.abs(Math.sin(t * (0.5 + s.z) + s.p))) * s.z;
        ctx.fillStyle = `rgba(255,255,255,${a})`;
        const r = s.z * 1.6;
        ctx.fillRect(s.x, s.y, r, r);
      }
      this.next -= dt;
      if (!this.shot && this.next <= 0) this.shot = { x: rand(w * 0.3, w), y: rand(0, h * 0.4), life: 1 };
      if (this.shot) {
        const s = this.shot;
        s.x -= 520 * dt; s.y += 220 * dt; s.life -= dt * 1.2;
        const g = ctx.createLinearGradient(s.x, s.y, s.x + 120, s.y - 50);
        g.addColorStop(0, `rgba(255,255,255,${Math.max(0, s.life)})`);
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.strokeStyle = g; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x + 120, s.y - 50); ctx.stroke();
        if (s.life <= 0) { this.shot = null; this.next = rand(4, 10); }
      }
    },
  };

  // Embers: glowing sparks rising and swaying, in the accent colour.
  const embers = {
    init(w, h) {
      this.ps = Array.from({ length: 120 }, () => this.spawn(w, h, true));
    },
    spawn(w, h, anywhere) {
      return { x: rand(0, w), y: anywhere ? rand(0, h) : h + 10, r: rand(0.8, 3.2), v: rand(18, 60), sway: rand(0.5, 2), p: rand(0, TAU), life: rand(0.6, 1) };
    },
    frame(ctx, w, h, t, dt, look) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, look.day ? "#2a1418" : "#050303");
      g.addColorStop(1, rgba(mix(look.accent, [20, 4, 4], 0.75), 1));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "lighter";
      for (const p of this.ps) {
        p.y -= p.v * dt;
        p.x += Math.sin(t * p.sway + p.p) * 12 * dt;
        if (p.y < -10) Object.assign(p, this.spawn(w, h, false));
        const fade = Math.min(1, p.y / h + 0.15) * p.life;
        const c = mix(look.accent, [255, 200, 120], 0.35);
        const rg = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 5);
        rg.addColorStop(0, rgba(c, 0.9 * fade));
        rg.addColorStop(1, rgba(c, 0));
        ctx.fillStyle = rg;
        ctx.fillRect(p.x - p.r * 5, p.y - p.r * 5, p.r * 10, p.r * 10);
      }
      ctx.globalCompositeOperation = "source-over";
    },
  };

  // Rain on glass: blurry city lights behind, drops sliding down with short trails.
  const rain = {
    init(w, h) {
      this.bokeh = Array.from({ length: 34 }, () => ({ x: rand(0, w), y: rand(h * 0.35, h), r: rand(18, 60), c: Math.random(), p: rand(0, TAU) }));
      this.drops = Array.from({ length: 70 }, () => this.drop(w, h, true));
    },
    drop(w, h, anywhere) {
      return { x: rand(0, w), y: anywhere ? rand(0, h) : rand(-h * 0.3, 0), r: rand(1.5, 4), v: rand(20, 140), hold: rand(0, 2) };
    },
    frame(ctx, w, h, t, dt, look) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, look.day ? "#55607a" : "#07080d");
      g.addColorStop(1, look.day ? "#8a8fa3" : "#140c12");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      for (const b of this.bokeh) {
        const c = b.c < 0.4 ? look.accent : b.c < 0.7 ? [255, 190, 110] : [120, 170, 255];
        const a = 0.18 + 0.08 * Math.sin(t * 0.7 + b.p);
        const rg = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
        rg.addColorStop(0, rgba(c, a));
        rg.addColorStop(1, rgba(c, 0));
        ctx.fillStyle = rg;
        ctx.fillRect(b.x - b.r, b.y - b.r, b.r * 2, b.r * 2);
      }
      for (const d of this.drops) {
        if (d.hold > 0) d.hold -= dt; else d.y += d.v * dt;
        if (d.y > h + 10) Object.assign(d, this.drop(w, h, false));
        ctx.strokeStyle = `rgba(255,255,255,${look.day ? 0.25 : 0.12})`;
        ctx.lineWidth = d.r * 0.6;
        if (d.hold <= 0) { ctx.beginPath(); ctx.moveTo(d.x, d.y - d.r * 8); ctx.lineTo(d.x, d.y); ctx.stroke(); }
        ctx.fillStyle = `rgba(255,255,255,${look.day ? 0.4 : 0.22})`;
        ctx.beginPath(); ctx.ellipse(d.x, d.y, d.r, d.r * 1.25, 0, 0, TAU); ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,.55)";
        ctx.fillRect(d.x - d.r * 0.3, d.y - d.r * 0.5, d.r * 0.35, d.r * 0.35);
      }
    },
  };

  const SCENES = { "live-hills": hills, "live-stars": stars, "live-embers": embers, "live-rain": rain };
  const mounted = new Map(); // element -> { canvas, scene, raf, timer, still }

  function look(el) {
    const day = !!el.closest(".theme-day") || document.body.classList.contains("theme-day");
    const accent = hexToRgb(getComputedStyle(el).getPropertyValue("--gp-accent") || "#ff1a3c");
    return { day, accent };
  }

  function unmount(el) {
    const m = mounted.get(el);
    if (!m) return;
    cancelAnimationFrame(m.raf);
    clearInterval(m.timer);
    m.ro?.disconnect();
    m.canvas.remove();
    mounted.delete(el);
  }

  function mount(el, id, { still = false } = {}) {
    unmount(el);
    const proto = SCENES[id];
    if (!proto) return false;
    const scene = Object.create(proto);
    const canvas = document.createElement("canvas");
    canvas.className = "gp-live";
    el.append(canvas);
    const ctx = canvas.getContext("2d");
    const m = { canvas, scene, raf: 0, timer: 0, w: 0, h: 0 };
    mounted.set(el, m);
    const size = () => {
      const dpr = Math.min(devicePixelRatio || 1, 1.5);
      const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight);
      if (w === m.w && h === m.h) return false;
      m.w = w; m.h = h;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      scene.init(w, h);
      return true;
    };
    size();
    const t0 = performance.now();
    let last = t0;
    const draw = (now, dt) => scene.frame(ctx, m.w, m.h, (now - t0) / 1000, dt, look(el));
    if (still || reduced) {
      // One frame, refreshed every minute (the hills follow the time of day).
      draw(t0 + 30000, 0);
      m.timer = setInterval(() => { size(); draw(performance.now(), 0); }, 60000);
      m.ro = new ResizeObserver(() => { if (size()) draw(performance.now(), 0); });
      m.ro.observe(el);
      return true;
    }
    // About 30 fps, and nothing while the page is hidden or the window is in the background.
    const loop = (now) => {
      m.raf = requestAnimationFrame(loop);
      if (document.hidden || window.__gpAsleep || now - last < 32) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      size();
      draw(now, dt);
    };
    m.raf = requestAnimationFrame(loop);
    return true;
  }

  window.gpLive = { mount, unmount, ids: Object.keys(SCENES) };
})();
