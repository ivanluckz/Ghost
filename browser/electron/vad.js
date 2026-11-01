// Voice activity detection: energy-based, on 16 kHz mono Float32 audio, for conversation mode.
// Plain JS (no Electron, no model), so test/stt.js checks it on synthetic audio.
//
//   const vad = createVad({ sampleRate: 16000 })
//   for (const ev of vad.push(samples)) …   // any length; framed internally (30 ms)
//     { type: "calibrated", floor }          after the first calibrateMs: the room's noise floor (RMS)
//     { type: "level", rms, level }          every frame; level 0..1 for a meter (log scale)
//     { type: "speech-start", at }           speech began (about startMs of loud frames; at = ms since start)
//     { type: "speech-end", pcm, ms, at }    the utterance (with preRollMs before it) once endMs of quiet follow
//     { type: "discard", ms }                too short to be speech (a click, a cough)
//   vad.setStrict(true)  → harder to trigger (while Ghost-Prime itself is speaking: barge-in must be you)
//   vad.reset() / vad.speaking / vad.floor
//
// The threshold is max(minRms, floor × ratio). The floor follows the room slowly while nobody speaks,
// and a frame counts as loud only above the threshold; ending uses a lower one (hysteresis).

export function createVad(o = {}) {
  const sr = o.sampleRate ?? 16000;
  const frame = Math.round((sr * (o.frameMs ?? 30)) / 1000);
  const frameMs = (frame / sr) * 1000;
  const cfg = {
    calibrateMs: o.calibrateMs ?? 450, ratio: o.ratio ?? 3.2, minRms: o.minRms ?? 0.006, startMs: o.startMs ?? 120, endMs: o.endMs ?? 750,
    minSpeechMs: o.minSpeechMs ?? 280, maxSpeechMs: o.maxSpeechMs ?? 30_000, preRollMs: o.preRollMs ?? 500, strictRatio: o.strictRatio ?? 2.2, strictStartMs: o.strictStartMs ?? 260,
  };
  let buf = new Float32Array(0), t = 0;
  let floor = null, calib = [], strict = false;
  let speaking = false, loudAt = 0, loudRun = 0, quietRun = 0, seg = [], segFrames = 0, segPre = 0;
  const pre = []; // recent frames, for the pre-roll
  const preFrames = Math.ceil(cfg.preRollMs / frameMs);

  const threshold = () => Math.max(cfg.minRms, (floor ?? cfg.minRms) * cfg.ratio) * (strict ? cfg.strictRatio : 1);
  const level = (rms) => Math.max(0, Math.min(1, (20 * Math.log10(rms + 1e-9) + 60) / 50)); // -60 dB → 0, -10 dB → 1

  function onFrame(f, out) {
    let sum = 0;
    for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
    const rms = Math.sqrt(sum / f.length);
    t += frameMs;
    out.push({ type: "level", rms, level: level(rms) });
    if (floor === null) {
      calib.push(rms);
      if (calib.length * frameMs >= cfg.calibrateMs) {
        const s = [...calib].sort((a, b) => a - b);
        floor = Math.max(1e-4, s[Math.floor(s.length * 0.6)]); // a loud blip during calibration doesn't count
        calib = [];
        out.push({ type: "calibrated", floor });
      }
      remember(f);
      return;
    }
    const th = threshold();
    if (!speaking) {
      // Loud frames build up, quiet ones wear it down (faster): the dips between syllables don't reset it.
      if (rms > th) { loudRun++; if (!loudAt) loudAt = t - frameMs; } else { loudRun = Math.max(0, loudRun - 1.5); if (!loudRun) loudAt = 0; if (rms < floor * 2.5) floor = floor * 0.97 + rms * 0.03; }
      remember(f);
      if (loudRun * frameMs >= (strict ? cfg.strictStartMs : cfg.startMs)) {
        speaking = true; quietRun = 0;
        seg = pre.splice(0); segFrames = segPre = seg.length;
        out.push({ type: "speech-start", at: Math.round(loudAt) }); loudAt = 0;
      }
      return;
    }
    seg.push(f); segFrames++;
    if (rms > th * 0.6) quietRun = 0; else quietRun++;
    const ms = segFrames * frameMs;
    if (quietRun * frameMs >= cfg.endMs || ms >= cfg.maxSpeechMs) {
      const keep = ms >= cfg.maxSpeechMs ? seg.length : Math.max(0, seg.length - Math.max(0, quietRun - Math.ceil(200 / frameMs))); // trim most of the trailing quiet
      const pcm = concat(seg.slice(0, keep));
      const speechMs = (keep - segPre) * frameMs;
      speaking = false; loudRun = 0; quietRun = 0; seg = []; segFrames = 0;
      if (speechMs < cfg.minSpeechMs) out.push({ type: "discard", ms: Math.round(speechMs) });
      else out.push({ type: "speech-end", pcm, ms: Math.round((pcm.length / sr) * 1000), at: Math.round(t) });
    }
  }
  function remember(f) { pre.push(f); while (pre.length > preFrames) pre.shift(); }

  function push(samples) {
    const out = [];
    const s = samples instanceof Float32Array ? samples : Float32Array.from(samples ?? []);
    const all = new Float32Array(buf.length + s.length);
    all.set(buf); all.set(s, buf.length);
    let i = 0;
    for (; i + frame <= all.length; i += frame) onFrame(all.slice(i, i + frame), out);
    buf = all.slice(i);
    return out;
  }
  function reset({ keepFloor = true } = {}) {
    buf = new Float32Array(0); speaking = false; loudRun = 0; quietRun = 0; seg = []; segFrames = 0; pre.length = 0;
    if (!keepFloor) { floor = null; calib = []; }
  }
  return { push, reset, setStrict: (on) => { strict = !!on; }, get speaking() { return speaking; }, get floor() { return floor; }, get threshold() { return threshold(); }, frameMs };
}

function concat(frames) {
  const n = frames.reduce((a, f) => a + f.length, 0), out = new Float32Array(n);
  let o = 0;
  for (const f of frames) { out.set(f, o); o += f.length; }
  return out;
}

/** RMS of samples, and a 0..1 meter level (the same scale as the VAD's level events). */
export function meter(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  return { rms, level: Math.max(0, Math.min(1, (20 * Math.log10(rms + 1e-9) + 60) / 50)) };
}
