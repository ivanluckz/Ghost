// The hidden capture page for meeting notes (electron/meetings.js). getDisplayMedia here is answered
// by the main process with the meeting tab (its audio keeps playing for you); the microphone is mixed
// in when asked for. The mix is brought down to 16 kHz mono and handed over as 16-bit PCM every
// ?chunk= seconds, with its start time and loudness, so silent stretches needn't be sent anywhere.
(() => {
  const q = new URLSearchParams(location.search);
  const CHUNK_MS = Math.max(2, Number(q.get("chunk")) || 30) * 1000;
  const RATE = 16000;
  let ac = null, proc = null, streams = [], timer = 0, t0 = 0, chunkAt = 0;
  let buf = new Float32Array(RATE * 70), n = 0;
  let acc = 0, cnt = 0, frac = 0, ratio = 3;

  // Box-filter downsampling to 16 kHz (good enough for speech).
  function push(data) {
    for (let i = 0; i < data.length; i++) {
      acc += data[i]; cnt++; frac += 1;
      if (frac >= ratio) {
        frac -= ratio;
        if (n === buf.length) { const b = new Float32Array(buf.length * 2); b.set(buf); buf = b; }
        buf[n++] = acc / cnt; acc = 0; cnt = 0;
      }
    }
  }

  function flush() {
    const at = chunkAt;
    chunkAt = Date.now() - t0;
    if (!n) return;
    const pcm = new Int16Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, buf[i])); sum += s * s; pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff; }
    const rms = Math.sqrt(sum / n);
    n = 0;
    window.gpCapture.chunk({ offset: at, rate: RATE, rms, pcm: new Uint8Array(pcm.buffer) });
  }

  window.startCapture = async () => {
    try {
      const tab = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      streams.push(tab);
      for (const v of tab.getVideoTracks()) v.stop(); // only the sound is wanted
      const audio = tab.getAudioTracks();
      if (!audio.length) throw new Error("the tab has no audio to capture");
      audio[0].addEventListener("ended", () => window.gpCapture.event({ kind: "ended" }));
      ac = new AudioContext();
      ratio = ac.sampleRate / RATE;
      const mix = ac.createGain();
      ac.createMediaStreamSource(new MediaStream(audio)).connect(mix);
      if (q.get("mic")) {
        try {
          const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
          streams.push(mic);
          ac.createMediaStreamSource(mic).connect(mix);
          window.gpCapture.event({ kind: "mic", on: true });
        } catch (e) { window.gpCapture.event({ kind: "mic", on: false, error: e.message }); }
      }
      // Nothing is written to the output, so nothing plays twice.
      proc = ac.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = (e) => push(e.inputBuffer.getChannelData(0));
      mix.connect(proc);
      proc.connect(ac.destination);
      await ac.resume();
      t0 = Date.now(); chunkAt = 0;
      timer = setInterval(flush, CHUNK_MS);
      return { ok: true, rate: ac.sampleRate };
    } catch (e) {
      return { error: e.message || String(e) };
    }
  };

  window.stopCapture = async () => {
    clearInterval(timer);
    flush();
    for (const s of streams) for (const t of s.getTracks()) t.stop();
    streams = [];
    if (proc) proc.onaudioprocess = null;
    await ac?.close().catch(() => {});
    return true;
  };
})();
