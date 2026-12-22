// The mic for Live voice: getUserMedia → 16 kHz mono 16-bit PCM in 40 ms pieces. The window captures
// it (not arecord) because Chromium's echo cancellation keeps Ghost-Prime from hearing itself, and
// because it works on Windows too.
import workletUrl from './live-mic-worklet.js?url'

// Returns a function that turns the mic off.
export async function startLiveMic(onPcm) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  })
  const ctx = new AudioContext({ sampleRate: 16000 })
  const stop = () => {
    stream.getTracks().forEach((t) => t.stop())
    ctx.close().catch(() => {})
  }
  try {
    await ctx.audioWorklet.addModule(workletUrl)
    const node = new AudioWorkletNode(ctx, 'live-mic', { numberOfOutputs: 0 })
    node.port.onmessage = (e) => onPcm(new Uint8Array(e.data))
    ctx.createMediaStreamSource(stream).connect(node)
  } catch (e) {
    stop()
    throw e
  }
  return stop
}
