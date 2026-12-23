// How much liquid glass is drawn (ui/liquid-glass.js): the values of the "glass" setting, with the
// names Settings, the View menu and the command palette show. No Electron import, so tests can use it.
export const GLASS = [["auto", "Auto"], ["full", "Full"], ["frosted", "Frosted"], ["solid", "Off"]];
export const cleanGlass = (v) => (GLASS.some(([id]) => id === v) ? v : "auto");

/**
 * What a view other than the main window draws. With "auto" the main window finds out what this
 * computer keeps smooth (found), and no other view draws more than that; where it found "full" they may
 * still step down by themselves. Gaming mode draws none.
 */
export const glassFor = (chosen, found, gaming = false) => (gaming ? "solid" : chosen === "auto" && found && found !== "full" ? found : cleanGlass(chosen));
