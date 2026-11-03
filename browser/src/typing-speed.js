// How fast the agent's `type` tool types: milliseconds between keystrokes, one default for every
// site plus optional per-site overrides. Kept in the browser's settings as
//   settings.typing = { ms: 15, sites: { "docs.google.com": 40, "example.com": 150 } }
// Slower helps on sites that drop characters or react to bot-fast input; faster saves time elsewhere.
import { siteOf } from "./site-notes.js";

export const DEFAULT_TYPING_MS = 15;
export const MAX_TYPING_MS = 1000;
// Words per minute ⇄ ms per keystroke, with the usual word = 5 characters: wpm = 12000 / ms.
export const wpmToMs = (wpm) => (Number(wpm) > 0 ? Math.max(1, Math.round(12000 / Number(wpm))) : 0);
export const msToWpm = (ms) => (Number(ms) > 0 ? Math.round(12000 / Number(ms)) : 0); // 0 = instant
export const wpmLabel = (ms) => (Number(ms) > 0 ? `${msToWpm(ms)} wpm` : "Instant");
// [ms per character, menu label]: speeds are chosen in words per minute
export const TYPING_CHOICES = [[0, "Instant"], ...[[800, "Very fast"], [300, "Fast"], [120, "Natural"], [60, "Careful"], [30, "Slow"]]
  .map(([wpm, name]) => [wpmToMs(wpm), `${name} (${wpm} wpm)`])];

const clamp = (n) => Math.max(0, Math.min(MAX_TYPING_MS, Math.round(Number(n))));
const valid = (n) => Number.isFinite(Number(n)) && n !== null && n !== "";

/** Settings in whatever shape was saved → { ms, sites } with every value a clamped number. */
export function cleanTyping(t) {
  const sites = {};
  for (const [host, ms] of Object.entries(t?.sites && typeof t.sites === "object" ? t.sites : {})) {
    if (host && valid(ms)) sites[host.toLowerCase()] = clamp(ms);
  }
  return { ms: valid(t?.ms) ? clamp(t.ms) : DEFAULT_TYPING_MS, sites };
}

/** ms per character for a page URL: its site's override, else the default. */
export function typingDelay(t, url) {
  const { ms, sites } = cleanTyping(t);
  const site = siteOf(url);
  return site && site in sites ? sites[site] : ms;
}

/** A copy of the typing settings with one site's speed set (ms = null removes the override), or the default when site is null. */
export function withTypingSpeed(t, site, ms) {
  const cur = cleanTyping(t);
  if (!site) return { ...cur, ms: valid(ms) ? clamp(ms) : DEFAULT_TYPING_MS };
  const sites = { ...cur.sites };
  if (valid(ms)) sites[site.toLowerCase()] = clamp(ms);
  else delete sites[site.toLowerCase()];
  return { ...cur, sites };
}
