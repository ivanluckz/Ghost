// Ghost events: one small bus that the "everyday" features (tricks, moods, the daily check-in)
// emit on, so the ghost buddy (electron/ghost-buddy*.js, rewritten in 3D separately) can react
// without those features importing it, and without it importing them.
//
// For the buddy (or anything else) to hook in:
//
//   import { ghostEvents } from "./ghost-events.js";
//   ghostEvents.on("trick", ({ name, animation }) => …);       // a trick started; animation: a name or null
//   ghostEvents.on("animation", ({ name, trick }) => …);       // a trick's "play animation" step
//   ghostEvents.on("mood", ({ mood, previous, why }) => …);    // happy | proud | sleepy | focused | excited
//   ghostEvents.on("celebrate", ({ kind, text, title }) => …); // a task, assignment, focus session, streak…
//   ghostEvents.on("line", ({ kind, text }) => …);             // a short line the ghost could say or show
//   ghostEvents.on("checkin", ({ lines }) => …);               // the daily check-in card just opened
//   ghostEvents.current.mood                                   // the latest mood (or null), for a late subscriber
//   ghostEvents.recent(10)                                     // the last events, newest last
//
// Animation names a trick may ask for (the buddy maps what it can, and ignores the rest):
//   wave, celebrate, cheer, think, peek, nod, spin, yawn, doze, sleep (the buddy's built-in clips; add-on clip names work too).
// Everything here stays in the main process; nothing is sent anywhere.
// GP_TEST_GHOST_EVENTS=1 logs each event to stdout ("[ghost-events] trick {…}") for the e2e tests.

import { EventEmitter } from "node:events";

export const ANIMATIONS = ["wave", "celebrate", "cheer", "think", "peek", "nod", "spin", "yawn", "doze", "sleep"];
export const MOODS = ["happy", "proud", "sleepy", "focused", "excited"];
export const EVENT_TYPES = ["trick", "animation", "mood", "celebrate", "line", "checkin"];

class GhostEvents extends EventEmitter {
  #log = [];
  current = { mood: null };

  /** Emits one event: type is one of EVENT_TYPES; payload a plain object. */
  emit(type, payload = {}) {
    if (!EVENT_TYPES.includes(type)) return false;
    const data = { ...payload, at: Date.now() };
    if (type === "mood") this.current.mood = data.mood ?? null;
    this.#log.push({ type, ...data });
    if (this.#log.length > 50) this.#log.splice(0, this.#log.length - 50);
    if (process.env.GP_TEST_GHOST_EVENTS === "1") console.log(`[ghost-events] ${type} ${JSON.stringify(payload)}`);
    try { return super.emit(type, data); } catch (err) { console.warn("[ghost-events] a listener failed:", err?.message ?? err); return true; }
  }

  recent(n = 10) { return this.#log.slice(-n); }
}

export const ghostEvents = new GhostEvents();
ghostEvents.setMaxListeners(30);
export const emit = (type, payload) => ghostEvents.emit(type, payload);
