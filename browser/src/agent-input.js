// While one of the agent's own page actions runs (a click, a hover, a drag…), its input arrives as ordinary
// mouse and key events, the same as the user's. The tab lock (electron/tab-lock.js) tells them apart by what the
// action said it would do: src/tools.js wraps those tools with run() and, inside, says where it will click
// (expectAt, a box or a point, in page CSS pixels) and which keys it will press (expectKeys). Anything else that
// arrives meanwhile (the user clicking somewhere else, typing other keys) is still held.
let busy = 0;
let areas = []; // { x, y, width, height }
let keys = new Set(); // lower-cased KeyboardEvent.key values
const MARGIN = 10;
export const agentInput = {
  active: () => busy > 0,
  async run(fn) {
    busy++;
    try { return await fn(); } finally { if (--busy === 0) { areas = []; keys = new Set(); } }
  },
  /** The agent will put the mouse here: a box ({x,y,width,height}) or a point ({x,y}). */
  expectAt(a) { if (busy && a && Number.isFinite(a.x) && Number.isFinite(a.y)) areas.push({ x: a.x, y: a.y, width: a.width ?? 0, height: a.height ?? 0 }); },
  /** The agent will press these keys: a key name ("Enter", "Control+a") or text to type. */
  expectKeys(s, { combo = false } = {}) {
    if (!busy || s == null) return;
    const parts = combo ? String(s).split("+").map((p) => (p === "ControlOrMeta" ? ["Control", "Meta"] : [p])).flat() : [...String(s)];
    for (const p of parts) keys.add((p === "\n" ? "Enter" : p === "\t" ? "Tab" : p).toLowerCase());
    if (!combo) for (const k of ["shift", "enter", "backspace", "control", "meta", "a", "unidentified", "process"]) keys.add(k);
  },
  /** Is a mouse event at (x, y) in the tab's CSS pixels one of the agent's? */
  mouseIsAgents(x, y) { return busy > 0 && areas.some((a) => x >= a.x - MARGIN && x <= a.x + a.width + MARGIN && y >= a.y - MARGIN && y <= a.y + a.height + MARGIN); },
  /** Is this key one the agent said it would press? */
  keyIsAgents(key) { return busy > 0 && keys.has(String(key ?? "").toLowerCase()); },
};
