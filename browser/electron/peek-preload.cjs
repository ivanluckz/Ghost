// Link peek, a session preload for every frame (electron/peek.js): Shift+click or a long press
// (450 ms) on a link asks the main process to show it in a floating card over the page instead
// of a new window. Only in tabs (main answers peek:can); elsewhere links behave as usual.
const { ipcRenderer } = require("electron");

if (/^(https?|file):/.test(location.protocol)) {
  const HOLD_MS = 450;
  const linkOf = (e) => {
    const a = e.target?.closest?.("a[href]");
    if (!a || a.hasAttribute("download")) return null;
    const href = a.href; // resolved
    if (!/^https?:/i.test(href)) return null;
    const here = location.href.split("#")[0];
    if (href.split("#")[0] === here && href.includes("#")) return null; // same-page anchor
    return href;
  };
  const can = () => { try { return ipcRenderer.sendSync("peek:can") === true; } catch { return false; } };
  const peek = (url) => ipcRenderer.send("peek:open", { url });

  // Shift+click (Shift alone: Ctrl/Alt/Meta keep their meaning).
  // Real clicks and presses only: a page (or an ad frame) firing synthetic events must not open peeks.
  addEventListener("click", (e) => {
    if (!e.isTrusted || e.button !== 0 || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const url = linkOf(e);
    if (!url || !can()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    peek(url);
  }, true);

  // Long press: hold the primary button on a link without moving; the click that follows is eaten.
  let hold = null, swallow = false;
  const cancel = () => { if (hold) { clearTimeout(hold.timer); hold = null; } };
  addEventListener("pointerdown", (e) => {
    cancel();
    if (!e.isTrusted || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const url = linkOf(e);
    if (!url) return;
    hold = { x: e.clientX, y: e.clientY, timer: setTimeout(() => {
      hold = null;
      if (!can()) return;
      swallow = true;
      setTimeout(() => { swallow = false; }, 1500);
      peek(url);
    }, HOLD_MS) };
  }, true);
  addEventListener("pointermove", (e) => { if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 6) cancel(); }, true);
  for (const ev of ["pointerup", "pointercancel", "dragstart", "scroll"]) addEventListener(ev, cancel, true);
  addEventListener("click", (e) => {
    if (!swallow) return;
    swallow = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  addEventListener("contextmenu", (e) => { if (swallow) e.preventDefault(); }, true);

  // Inside a peek: Esc and Ctrl+Enter, for keys that reach the page without passing main's
  // input hook (main eats real key presses first, so these don't double up).
  addEventListener("keydown", (e) => {
    const key = !e.isTrusted ? null : e.key === "Escape" ? "escape" : e.key === "Enter" && (e.ctrlKey || e.metaKey) ? "promote" : null;
    if (key && window.top === window) ipcRenderer.send("peek:key", key);
  }, true);
}
