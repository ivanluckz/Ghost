// The Chromebook top row (electron/chromebook-keys.js): key names everywhere, F1–F5 by their icons on a
// Chromebook, brightness/volume left alone.   node test/chromebook-keys.js
import assert from "node:assert/strict";
import { topRowAction, topRowOn } from "../electron/chromebook-keys.js";

const on = { on: true }, off = { on: false };
const k = (key, mods = {}) => ({ key, control: false, meta: false, alt: false, shift: false, ...mods });
assert.equal(topRowAction(k("BrowserBack"), off), "back", "key names work on any computer");
assert.equal(topRowAction(k("BrowserRefresh", { shift: true }), off), "hardReload");
assert.equal(topRowAction(k("ZoomToggle"), off), "fullscreen");
assert.equal(topRowAction(k("LaunchApplication1"), off), "palette", "Overview opens the tab list");
const F = ["F1", "F2", "F3", "F4", "F5"];
assert.deepEqual(F.map((f) => topRowAction(k(f), on)), ["back", "reload", "fullscreen", "palette", "screenshot"], "newer keyboards (the default): Fullscreen is the 3rd key");
assert.deepEqual(F.map((f) => topRowAction(k(f), { on: true, layout: "older" })), ["back", "forward", "reload", "fullscreen", "palette"], "older keyboards with a Forward key");
assert.equal(topRowAction(k("F2", { shift: true }), on), "hardReload");
assert.equal(topRowAction(k("F3", { shift: true }), { on: true, layout: "older" }), "hardReload");
for (const f of ["F6", "F7", "F8", "F9", "F10"]) assert.equal(topRowAction(k(f), on), null, `${f} is brightness/volume: left to ChromeOS`);
assert.equal(topRowAction(k("F5"), off), undefined, "off a Chromebook, F5 is the normal reload shortcut");
assert.equal(topRowAction(k("F4", { control: true }), on), undefined, "Ctrl+F4 still closes the tab");
assert.equal(topRowAction(k("F11"), on), undefined);
assert.equal(topRowOn({}, true), true); assert.equal(topRowOn({}, false), false);
assert.equal(topRowOn({ chromebookKeys: "off" }, true), false); assert.equal(topRowOn({ chromebookKeys: "on" }, false), true);
console.log("chromebook-keys: all checks passed");
