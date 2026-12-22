// Runs on the audio thread: gathers 128-sample blocks into 640 samples (40 ms at 16 kHz) of 16-bit PCM.
class LiveMic extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buf = new Int16Array(640)
    this.at = 0
  }

  process(inputs) {
    const ch = inputs[0]?.[0]
    if (!ch) return true
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]))
      this.buf[this.at++] = s < 0 ? s * 32768 : s * 32767
      if (this.at === this.buf.length) {
        this.port.postMessage(this.buf.buffer, [this.buf.buffer])
        this.buf = new Int16Array(640)
        this.at = 0
      }
    }
    return true
  }
}
registerProcessor('live-mic', LiveMic)
