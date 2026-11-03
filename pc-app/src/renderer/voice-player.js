// Plays the spoken reply's audio on Windows, where the main process has no aplay. Main sends
// Gemini's speech chunk by chunk ({ type: 'chunk', seq, pcm, rate }: 16-bit mono little-endian);
// each is scheduled right after the previous one, so a reply plays without gaps while the next chunk
// is still downloading. { type: 'stop', seq } silences it at once and drops any chunk from before.

// 16-bit little-endian PCM bytes → Float32 samples in -1…1.
export function pcmToFloat32(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength - (bytes.byteLength % 2))
  const out = new Float32Array(view.byteLength / 2)
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 32768
  return out
}

// makeContext is for tests; the app uses the browser's AudioContext, made on the first chunk.
export function createVoicePlayer({ makeContext = () => new AudioContext() } = {}) {
  let ctx = null
  let nextAt = 0 // context time at which the next chunk starts
  let stoppedSeq = 0 // chunks with this seq or older belong to a reply that was stopped
  let sources = []

  function stop(seq = 0) {
    stoppedSeq = Math.max(stoppedSeq, seq)
    for (const s of sources) {
      try {
        s.stop()
      } catch {}
    }
    sources = []
    nextAt = 0
  }

  function play(seq, pcm, rate) {
    if (seq <= stoppedSeq || !pcm?.byteLength || !rate) return
    ctx = ctx || makeContext()
    if (ctx.state === 'suspended') ctx.resume?.().catch(() => {})
    const samples = pcmToFloat32(pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm))
    const buffer = ctx.createBuffer(1, samples.length, rate)
    buffer.copyToChannel(samples, 0)
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.connect(ctx.destination)
    // A small lead on the first chunk avoids clipping its first syllable.
    const at = Math.max(nextAt, ctx.currentTime + 0.05)
    src.start(at)
    nextAt = at + buffer.duration
    sources.push(src)
    src.onended = () => (sources = sources.filter((s) => s !== src))
  }

  return {
    handle(msg) {
      if (msg?.type === 'stop') stop(msg.seq)
      else if (msg?.type === 'chunk') play(msg.seq, msg.pcm, msg.rate)
    },
    close() {
      stop()
      ctx?.close?.().catch(() => {})
      ctx = null
    }
  }
}
