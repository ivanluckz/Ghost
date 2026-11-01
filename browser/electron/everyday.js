import { setupTogether } from "./together.js";
import { setupCheckin } from "./checkin.js";
import { setupTricks } from "./tricks.js";

// "Everyday AI": three features wired into main.js through this one object.
//   Ghost tricks (electron/tricks.js, src/tricks.js): phrases that run routines; ghost://tricks.
//   Together (electron/together.js, src/together.js): the journal, streaks, mood, personality; ghost://together.
//   Daily check-in (electron/checkin.js, src/checkin.js): the island card after the greeting.
// The ghost buddy hears about all of it through electron/ghost-events.js ("trick", "animation",
// "mood", "celebrate", "line", "checkin"); none of these files import the buddy.
//
// ctx (main.js): { dir, userData, settings, saveSettings, tabs, spaces(), panels(), timer, gaming(), messages(), skills,
//   companions(), rewind(), library(), jobs, schedules, watchers, research(), ghostMode(), sidekick(), lock, llm, aiReady(),
//   send, win(), openInternal, theme(), runSkill(skill), ask(text), openTasks(), showIsland(), hideIsland(), refreshIsland() }
// → { tricks, together, checkin, fromPrompt(text), hotkey(input), page(url, o), commands(), islandState(), act(action, arg), hubControls() }
export function setupEveryday(ctx) {
  const together = setupTogether(ctx);
  const checkin = setupCheckin({ ...ctx, together });
  together.attachCheckin(checkin);
  const tricks = setupTricks({ ...ctx, together, summary: (of) => checkin.summary(of) });
  const safe = (f, fallback) => { try { return f(); } catch (err) { console.warn("[everyday]", err?.message ?? err); return fallback; } };
  return {
    tricks, together, checkin,
    fromPrompt: (text) => safe(() => tricks.fromPrompt(text), false),
    hotkey: (input) => safe(() => tricks.hotkey(input), false),
    page: async (url, o) => (await tricks.page(url, o)) ?? (await together.page(url, o)),
    commands: () => safe(() => [...tricks.commands(), ...together.commands(), ...checkin.commands()], []),
    islandState: () => safe(() => ({ checkin: checkin.islandState() }), null),
    act: (action, arg) => safe(() => checkin.act(action, arg)),
    hubControls: () => safe(() => ({ ...together.hubControls(), ...checkin.hubControls() }), {}),
  };
}
