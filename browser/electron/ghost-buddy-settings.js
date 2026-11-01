// The ghost buddy's options (electron/ghost-buddy.js) and its rows on ghost://settings
// (electron/settings-hub.js spreads ghostHubControls(d) into its controls). No Electron here.
//
// settings.ghostBuddy = { on, scope: "window" | "screen", size: "s" | "m" | "l",
//   personality: "quiet" | "normal" | "chatty", nudges (wellbeing bubbles), pos: { window, screen } (where you
//   dragged it: { fx, fy } fractions of its area), hiddenUntil (ms; "Hide for 1 hour"),
//   quality: "high" | "balanced" | "low" (the 3D ghost: pixel ratio, anti-aliasing, bloom, sparkles) }

export const GHOST_DEFAULTS = { on: true, scope: "window", size: "m", personality: "normal", nudges: true, quality: "balanced" };
export const GHOST_QUALITIES = ["high", "balanced", "low"];
export const GHOST_SIZES = { s: 46, m: 62, l: 84 };

export const ghostOptions = (settings) => {
  const o = { ...GHOST_DEFAULTS, ...(settings?.ghostBuddy ?? {}) };
  if (!["window", "screen"].includes(o.scope)) o.scope = "window";
  if (!(o.size in GHOST_SIZES)) o.size = "m";
  if (!["quiet", "normal", "chatty"].includes(o.personality)) o.personality = "normal";
  if (!GHOST_QUALITIES.includes(o.quality)) o.quality = "balanced";
  o.on = o.on !== false; o.nudges = o.nudges !== false;
  return o;
};

// The running buddy registers itself here so the hub's switches apply at once.
export const ghostLive = { buddy: null };

/** Settings hub controls (see hubControls in settings-hub.js for the shape). */
export function ghostHubControls(d) {
  const s = d.settings;
  const set = (patch) => {
    if (ghostLive.buddy) return ghostLive.buddy.setOptions(patch);
    s.ghostBuddy = { ...ghostOptions(s), ...patch };
    d.saveSettings();
  };
  const k = "ghost buddy companion character mascot clippy clicky animated";
  return {
    buddyOn: { title: "Ghost buddy", desc: "A little animated ghost that floats on screen, reacts to what the agent is doing and points at things for Show me.", k,
      get: () => ghostOptions(s).on, set: (v) => set({ on: !!v, hiddenUntil: 0 }) },
    buddyScope: { title: "Where the ghost lives", desc: "Inside the browser window, or over your whole desktop.", k: `${k} desktop screen window`,
      options: [["window", "Browser window"], ["screen", "Whole screen"]], get: () => ghostOptions(s).scope, set: (v) => set({ scope: v }) },
    buddySize: { title: "Ghost size", desc: "How big the ghost is.", k: `${k} size small large`,
      options: [["s", "Small"], ["m", "Medium"], ["l", "Large"]], get: () => ghostOptions(s).size, set: (v) => set({ size: v }) },
    buddyPersonality: { title: "Ghost personality", desc: "Quiet only speaks up when it needs you; chatty comments on what it's doing.", k: `${k} personality quiet chatty talk`,
      options: [["quiet", "Quiet"], ["normal", "Normal"], ["chatty", "Chatty"]], get: () => ghostOptions(s).personality, set: (v) => set({ personality: v }) },
    buddyNudges: { title: "Wellbeing nudges", desc: "Gentle reminders, like a break after three hours of gaming. Turn off for no nudges at all.", k: `${k} wellbeing nudges break gaming reminder`,
      get: () => ghostOptions(s).nudges, set: (v) => set({ nudges: !!v }) },
    buddyQuality: { title: "Ghost quality", desc: "How the 3D ghost is drawn: High (sharpest, glow and sparkles), Balanced, or Low (lightest on the graphics card). Without 3D graphics it's always the flat ghost.", k: `${k} quality 3d graphics gpu performance bloom glow`,
      options: [["high", "High"], ["balanced", "Balanced"], ["low", "Low"]], get: () => ghostOptions(s).quality, set: (v) => set({ quality: v }) },
    // The desktop pet (electron/ghost-pet.js) and the companion ghosts (electron/ghost-crew.js).
    buddyPet: { title: "Desktop pet", desc: "Let the ghost out on the Windows desktop: it wanders the taskbar, sits on window title bars, dances to music and hides for fullscreen apps.", k: `${k} desktop pet wander taskbar title bar shimeji`,
      get: () => s.ghostPet?.on === true, set: (v) => { if (ghostLive.pet) return ghostLive.pet.setOn(!!v); s.ghostPet = { ...(s.ghostPet ?? {}), on: !!v }; d.saveSettings(); } },
    buddyCrew: { title: "Companion ghosts", desc: "When a companion works (Study Sam, Deal Dan…), its own little ghost pops in next to yours with its name tag. Looks: ghost://companions → Edit.", k: `${k} companions crew name tag`,
      get: () => s.ghostCrew?.on !== false, set: (v) => { if (ghostLive.crew) return ghostLive.crew.setOn(!!v); s.ghostCrew = { ...(s.ghostCrew ?? {}), on: !!v }; d.saveSettings(); } },
  };
}
