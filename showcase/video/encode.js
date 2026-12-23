// Renders the video (or still frames to check) from compose.js and encodes it with Chromium's own
// encoders (WebCodecs: H.264 High, Opus) into an MP4 with Mediabunny. Called by render.cjs as run(opts).
/* global require, composer, makeMusic */
const fsE = require("fs");
const pathE = require("path");
const OUT = pathE.join(decodeURIComponent(new URL(".", location.href).pathname), "out");

window.run = async function run(opts = {}) {
  try { return await render(opts); } catch (e) { return `ERROR ${e?.name ?? ""}: ${e?.message ?? e}\n${e?.stack ?? ""}`; } // a rejected promise would reach render.cjs as {}
};
async function render(opts) {
  fsE.mkdirSync(OUT, { recursive: true });
  await composer.load();
  const canvas = document.createElement("canvas");
  canvas.width = composer.W; canvas.height = composer.H;
  const g = canvas.getContext("2d", { alpha: false });
  const save = async (file) => { const b = await new Promise((r) => canvas.toBlob(r, "image/png")); fsE.writeFileSync(file, Buffer.from(await b.arrayBuffer())); };

  if (opts.stills) {
    for (const t of opts.stills) { composer.frame(g, t); await save(pathE.join(OUT, `still-${String(t).replace(".", "_")}.png`)); }
    return `stills: ${opts.stills.length} in ${OUT} (video ${composer.DURATION.toFixed(1)} s; scenes ${composer.SCENES.map((s) => `${s.id}@${s.start.toFixed(1)}`).join(" ")})`;
  }

  const { Output, Mp4OutputFormat, BufferTarget, EncodedVideoPacketSource, EncodedAudioPacketSource, EncodedPacket } =
    require(pathE.join(OUT, "../node_modules/mediabunny/dist/bundles/mediabunny.cjs"));
  const fps = opts.fps ?? 30;
  const dur = opts.duration ?? composer.DURATION;
  const frames = Math.round(dur * fps);
  const mp4 = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  const video = new EncodedVideoPacketSource("avc"), audio = new EncodedAudioPacketSource("opus");
  mp4.addVideoTrack(video, { frameRate: fps });
  mp4.addAudioTrack(audio);
  await mp4.start();
  let failed = null;
  const writes = []; // writing a chunk is async and the encoders don't wait for it: all must be in before the file is closed
  const write = (track, chunk, meta) => writes.push(track.add(EncodedPacket.fromEncodedChunk(chunk), meta).catch((e) => (failed ??= e)));

  // Sound first: render the music, encode it to Opus.
  const music = await makeMusic(dur, composer.CUES);
  const aenc = new AudioEncoder({ output: (c, m) => write(audio, c, m), error: (e) => (failed = e) });
  aenc.configure({ codec: "opus", sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 });
  const CH = 4800, L = music.getChannelData(0), R = music.getChannelData(1);
  for (let i = 0; i < music.length; i += CH) {
    const n = Math.min(CH, music.length - i), data = new Float32Array(n * 2);
    data.set(L.subarray(i, i + n), 0); data.set(R.subarray(i, i + n), n);
    aenc.encode(new AudioData({ format: "f32-planar", sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data }));
  }
  await aenc.flush();

  // Then every frame, in order: draw it, hand it to the H.264 encoder.
  const venc = new VideoEncoder({ output: (c, m) => write(video, c, m), error: (e) => (failed = e) });
  venc.configure({ codec: "avc1.640028", width: composer.W, height: composer.H, bitrate: 10_000_000, framerate: fps, latencyMode: "quality", avc: { format: "avc" } });
  const started = Date.now();
  for (let i = 0; i < frames; i++) {
    if (failed) throw failed;
    composer.frame(g, i / fps);
    const f = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    venc.encode(f, { keyFrame: i % (fps * 2) === 0 });
    f.close();
    while (venc.encodeQueueSize > 4) await new Promise((r) => venc.addEventListener("dequeue", r, { once: true }));
    if (i % (fps * 5) === 0) console.log(`frame ${i}/${frames} (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  }
  await venc.flush();
  await Promise.all(writes);
  if (failed) throw failed;
  await mp4.finalize();
  const file = pathE.join(OUT, opts.name ?? "ghost-prime-showcase.mp4");
  fsE.writeFileSync(file, Buffer.from(mp4.target.buffer));
  return `${file}: ${frames} frames, ${dur.toFixed(1)} s, ${(fsE.statSync(file).size / 1e6).toFixed(1)} MB, in ${((Date.now() - started) / 1000).toFixed(0)} s`;
}
