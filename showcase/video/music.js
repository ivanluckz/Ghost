// The soundtrack, made here rather than downloaded: an original ambient piece rendered offline with
// Web Audio, timed to the video. Pads (detuned saws through a slow filter) on Am–F–C–G, a sub bass,
// a soft kick and hats once the demo starts, a whoosh into each scene, reverb from a generated impulse.
//   window.makeMusic(duration, cues) → Promise<AudioBuffer> (48 kHz stereo)
window.makeMusic = async function makeMusic(duration, cues = []) {
  const SR = 48000;
  const ac = new OfflineAudioContext(2, Math.ceil(duration * SR), SR);
  const BPM = window.musicOptions?.bpm ?? 84, beat = 60 / BPM, bar = beat * 4; // a scenes file can set musicOptions (scenes-hack.js: faster)
  const note = (m) => 440 * 2 ** ((m - 69) / 12);

  // Master: a gentle compressor, the fade in and out.
  const master = ac.createGain();
  master.gain.setValueAtTime(0, 0);
  master.gain.linearRampToValueAtTime(0.9, 2.5);
  master.gain.setValueAtTime(0.9, duration - 3.2);
  master.gain.linearRampToValueAtTime(0, duration - 0.2);
  const comp = ac.createDynamicsCompressor();
  comp.threshold.value = -18; comp.ratio.value = 3; comp.attack.value = 0.02; comp.release.value = 0.3;
  master.connect(comp).connect(ac.destination);

  // Reverb: a decaying stereo noise impulse.
  const rev = ac.createConvolver();
  const ir = ac.createBuffer(2, SR * 3.2, SR);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < d.length; i++) d[i] = rnd() * (1 - i / d.length) ** 2.6; }
  rev.buffer = ir;
  const wet = ac.createGain(); wet.gain.value = 0.42;
  rev.connect(wet).connect(master);

  // Pads.
  const padBus = ac.createGain(); padBus.gain.value = 0.11;
  const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 900; lp.Q.value = 0.6;
  const lfo = ac.createOscillator(); lfo.frequency.value = 0.07; const lfoAmt = ac.createGain(); lfoAmt.gain.value = 500;
  lfo.connect(lfoAmt).connect(lp.frequency); lfo.start(0);
  padBus.connect(lp); lp.connect(master); lp.connect(rev);
  const CHORDS = [[57, 60, 64, 69], [53, 57, 60, 65], [48, 55, 60, 64], [55, 59, 62, 67]]; // Am F C G
  const ROOTS = [45, 41, 36, 43];
  for (let b = 0, t = 0; t < duration; b++, t += bar) {
    const ch = CHORDS[b % 4];
    for (const m of ch) for (const det of [-7, 0, 7]) {
      const o = ac.createOscillator(); o.type = "sawtooth"; o.frequency.value = note(m); o.detune.value = det + (m % 3) * 2;
      const e = ac.createGain();
      e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(0.22, t + 1.2); e.gain.setValueAtTime(0.22, t + bar - 0.6); e.gain.linearRampToValueAtTime(0, t + bar + 0.9);
      const pan = ac.createStereoPanner(); pan.pan.value = det / 10;
      o.connect(e).connect(pan).connect(padBus); o.start(t); o.stop(t + bar + 1);
    }
    // Sub bass: the chord's root, from the second bar.
    if (t >= bar) {
      const o = ac.createOscillator(); o.type = "sine"; o.frequency.value = note(ROOTS[b % 4]);
      const e = ac.createGain(); e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(0.2, t + 0.08); e.gain.setValueAtTime(0.2, t + bar - 0.2); e.gain.linearRampToValueAtTime(0, t + bar);
      o.connect(e).connect(master); o.start(t); o.stop(t + bar + 0.05);
    }
    // A soft arpeggio on top, quietly, from bar 3.
    if (b >= 2) for (let k = 0; k < 8; k++) {
      const tt = t + k * beat / 2, m = ch[[0, 2, 1, 3, 2, 1, 3, 2][k]] + 12;
      const o = ac.createOscillator(); o.type = "triangle"; o.frequency.value = note(m);
      const e = ac.createGain(); e.gain.setValueAtTime(0, tt); e.gain.linearRampToValueAtTime(0.045, tt + 0.01); e.gain.exponentialRampToValueAtTime(0.0008, tt + 0.5);
      o.connect(e); e.connect(master); e.connect(rev); o.start(tt); o.stop(tt + 0.55);
    }
  }

  // Drums: once the demo starts (the first cue) until the last bar.
  const noise = ac.createBuffer(1, SR, SR); { const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = rnd(); }
  const startDrums = cues[0] ?? bar * 2, endDrums = duration - bar;
  for (let t = Math.ceil(startDrums / beat) * beat; t < endDrums; t += beat) {
    const o = ac.createOscillator(); o.type = "sine";
    o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    const e = ac.createGain(); e.gain.setValueAtTime(0.55, t); e.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
    o.connect(e).connect(master); o.start(t); o.stop(t + 0.35);
    const h = ac.createBufferSource(); h.buffer = noise;
    const hp = ac.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 7500;
    const he = ac.createGain(); const ht = t + beat / 2;
    he.gain.setValueAtTime(0.05, ht); he.gain.exponentialRampToValueAtTime(0.001, ht + 0.06);
    h.connect(hp).connect(he).connect(master); h.start(ht, ((ht * 7.31) % 1) * 0.5, 0.08);
  }

  // A whoosh into each scene: noise through a rising band-pass.
  for (const c of cues) {
    const t0 = Math.max(0, c - 0.9);
    const s = ac.createBufferSource(); s.buffer = noise; s.loop = true;
    const bp = ac.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(300, t0); bp.frequency.exponentialRampToValueAtTime(5200, c + 0.1);
    const e = ac.createGain(); e.gain.setValueAtTime(0, t0); e.gain.linearRampToValueAtTime(0.09, c - 0.05); e.gain.exponentialRampToValueAtTime(0.001, c + 0.5);
    s.connect(bp).connect(e); e.connect(master); e.connect(rev); s.start(t0); s.stop(c + 0.55);
  }
  return ac.startRendering();
};
