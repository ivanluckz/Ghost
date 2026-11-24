import { setupTricks } from "./tricks.js";

// "Everyday AI": Ghost tricks (electron/tricks.js, src/tricks.js), phrases that run routines; ghost://tricks.
// Wired into main.js through this one object, so a broken trick never takes the sidebar or a hotkey down.
// The ghost buddy hears about tricks through electron/ghost-events.js ("trick", "animation"); tricks.js
// doesn't import the buddy.
//
// ctx (main.js): { dir, tabs, spaces(), panels(), timer, gaming(), skills, schedules,
//   llm, aiReady(), send, win(), openInternal, theme(), runSkill(skill), ask(text) }
// → { tricks, fromPrompt(text), hotkey(input), page(url, o), commands() }
export function setupEveryday(ctx) {
  const tricks = setupTricks(ctx);
  const safe = (f, fallback) => { try { return f(); } catch (err) { console.warn("[everyday]", err?.message ?? err); return fallback; } };
  return {
    tricks,
    fromPrompt: (text) => safe(() => tricks.fromPrompt(text), false),
    hotkey: (input) => safe(() => tricks.hotkey(input), false),
    page: (url, o) => tricks.page(url, o),
    commands: () => safe(() => tricks.commands(), []),
  };
}
