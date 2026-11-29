// While one of the agent's own page actions runs (a click, a hover, a drag…), its input arrives as ordinary
// mouse and key events, which the tab lock (electron/tab-lock.js) would otherwise hold as the user's.
// src/tools.js wraps those tools with run(); the lock lets input through while active() is true.
let busy = 0;
export const agentInput = {
  active: () => busy > 0,
  async run(fn) { busy++; try { return await fn(); } finally { busy--; } },
};
