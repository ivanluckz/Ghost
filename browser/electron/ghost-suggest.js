// Ghost suggestions: the Shadow agent's offers (electron/shadow.js) shown by the ghost buddy instead of (or
// as well as) the chip beside the island. The ghost peeks and a small speech bubble shows the offer with 1–3
// one-tap buttons ("This looks like a rubric → check my draft against it?", "40-min video → watch along?",
// "Cheaper on your other tab: €12 less"). Everything else is Shadow's own: its detectors, one offer per
// page, the hourly cap, quiet hours, gaming mode, the off switch and learning from dismissals; a tap is
// Shadow's tap (a normal task with the usual approvals, Watch-along, or the page translation) and × is its
// dismissal. Where offers show is settings.shadow.where ("ghost" | "island" | "both"); when the ghost is off,
// hidden or in gaming mode, the island chip shows them.
//
// setupGhostSuggest({ ipcMain, buddy(), shadow }) → sink(sug | null) for shadow.attach({ ghost: sink }).

import { ghostChannel } from "./ghost-drop.js";

export function setupGhostSuggest({ ipcMain, buddy, shadow }) {
  const ghost = ghostChannel(buddy);
  let cur = null; // the offer on the ghost now
  const view = (s) => s && { id: s.id, text: s.text, sub: s.sub ?? "", detector: s.detector, actions: (s.actions?.length ? s.actions : [{ label: "Yes, please" }]).slice(0, 3).map((a) => String(a.label ?? "").slice(0, 40)) };
  const canShow = () => {
    try { const st = buddy()?.state; return !!st && st.visible && st.options?.on !== false && !st.gaming && !!ghost.win(); } catch { return false; }
  };

  /** Shadow's paint(): true when the ghost shows it (so the island chip can stay away). */
  function sink(sug) {
    if (!sug || !canShow()) {
      if (cur) { cur = null; ghost.send("ghostsuggest:show", null); }
      return false;
    }
    if (cur?.id !== sug.id) {
      cur = sug;
      ghost.send("ghostsuggest:show", view(sug));
      try { buddy()?.play("peek"); } catch {}
    }
    return true;
  }

  ipcMain.on("ghostsuggest:tap", (e, { id, i } = {}) => { if (ghost.from(e) && cur?.id === id) { cur = null; shadow.tap(id, Math.max(0, Math.min(2, Number(i) || 0))); } });
  ipcMain.on("ghostsuggest:dismiss", (e, { id } = {}) => { if (ghost.from(e) && cur?.id === id) { cur = null; shadow.dismiss(id); } });
  ipcMain.on("ghostdrop:ready", (e) => { if (ghost.from(e) && cur) ghost.send("ghostsuggest:show", view(cur)); });
  // The ghost went away (hidden, off, gaming): the offer moves to the island chip.
  const watch = setInterval(() => { if (cur && !canShow()) { cur = null; ghost.send("ghostsuggest:show", null); shadow.refresh(); } }, 1500);
  watch.unref?.();

  return { sink, get current() { return view(cur); } };
}
