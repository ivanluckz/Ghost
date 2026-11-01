// Quiet UI sounds, synthesised with Web Audio (no audio files). Off by default;
// app menu → Sounds turns them on (settings.json `sounds`).
(() => {
  const ipc = window.api;
  let enabled = false;
  let ctx = null;
  let master = null;

  ipc.on("fx:settings", (s) => { enabled = !!s?.sounds; });

  function out() {
    if (!ctx) {
      ctx = new AudioContext();
      master = ctx.createGain();
      master.gain.value = 0.05; // very quiet: these sit under whatever else is playing
      master.connect(ctx.destination);
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  // One soft note: a sine (plus a faint octave) with a fast attack and an exponential tail.
  function note(freq, at, dur = 0.16, { type = "sine", gain = 1, glide = 0 } = {}) {
    const c = out();
    const t = c.currentTime + at;
    for (const [mult, g] of [[1, 1], [2, 0.18]]) {
      const osc = c.createOscillator();
      const env = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq * mult, t);
      if (glide) osc.frequency.exponentialRampToValueAtTime(freq * mult * glide, t + dur);
      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(gain * g, t + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(env).connect(master);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  }

  const SOUNDS = {
    tab: () => note(880, 0, 0.09, { gain: 0.6, glide: 1.25 }),
    approve: () => { note(660, 0, 0.12, { gain: 0.8 }); note(990, 0.075, 0.18, { gain: 0.7 }); },
    done: () => { note(784, 0, 0.2, { gain: 0.6 }); note(988, 0.09, 0.22, { gain: 0.55 }); note(1319, 0.18, 0.34, { gain: 0.5 }); },
    error: () => { note(330, 0, 0.16, { type: "triangle", gain: 0.9, glide: 0.85 }); note(247, 0.13, 0.24, { type: "triangle", gain: 0.8, glide: 0.85 }); },
  };
  function play(name) {
    if (!enabled) return;
    try { SOUNDS[name]?.(); } catch {}
  }
  window.gpSound = play;

  // New tab: a tab count that grew, ignoring the burst of tabs a restored session opens.
  let tabCount = null;
  const quietUntil = Date.now() + 2500;
  ipc.on("tabs", ({ list }) => {
    const n = list?.length ?? 0;
    if (tabCount != null && n > tabCount && Date.now() > quietUntil) play("tab");
    tabCount = n;
  });

  ipc.on("agent:event", (e) => {
    if (e.type === "answered" && e.value === true) play("approve");
    else if (e.type === "result") play(e.subtype === "success" ? "done" : e.subtype === "stopped" ? null : "error");
    else if (e.type === "error") play("error");
  });
})();
