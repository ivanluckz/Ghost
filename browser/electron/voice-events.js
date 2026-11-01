// App-level voice events, for anything that wants to react to Ghost-Prime listening and talking
// (the ghost buddy / 3D avatar, the island, tests). One shared EventEmitter; nothing here listens.
//
//   import { voiceEvents } from "./voice-events.js";
//   voiceEvents.on("listening-start", ({ source, mode }) => …)
//
// Events (each payload is a plain object; `source` is "ptt" | "conversation"):
//   listening-start  { source, mode? }            the microphone opened (push-to-talk pressed, or a call turn listening)
//   listening-stop   { source, reason }           it closed: "released" | "speech-end" | "cancelled" | "ended" | "error"
//   level            { source, level, rms }       mic level 0..1 while listening, at most ~12 times a second
//   speech-start     { source }                   (conversation mode) the VAD heard you start talking
//   utterance        { source, text, engine, ms } what you said, once transcribed (ms: transcription time)
//   thinking         { source, text }             the request went to the agent; waiting for its answer
//   speaking-start   { source, text }             Ghost-Prime started saying its answer (gpVoice)
//   speaking-stop    { source, cancelled }        …and stopped (cancelled: barge-in, Esc or end call)
//   barge-in         { source }                   you talked over it, so it stopped to listen
//   conversation     { on, mode }                 conversation mode ("call the ghost") started or ended
//   error            { source, message }          something went wrong (no mic, no speech engine…)
//
// Emitted by electron/voice-input.js. Listeners must not throw (errors are caught and logged).

import { EventEmitter } from "node:events";

class VoiceEvents extends EventEmitter {
  emit(name, payload = {}) {
    try { return super.emit(name, payload); }
    catch (err) { console.warn(`[voice-events] a "${name}" listener failed:`, err?.message ?? err); return true; }
  }
}

export const voiceEvents = new VoiceEvents();
voiceEvents.setMaxListeners(30);
export const VOICE_EVENTS = ["listening-start", "listening-stop", "level", "speech-start", "utterance", "thinking", "speaking-start", "speaking-stop", "barge-in", "conversation", "error"];
export default voiceEvents;
