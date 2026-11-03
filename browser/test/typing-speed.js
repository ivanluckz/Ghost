// Unit tests for the agent's typing speed (src/typing-speed.js): default, per-site overrides, clamping.
//   node test/typing-speed.js
import { cleanTyping, typingDelay, withTypingSpeed, wpmToMs, msToWpm, wpmLabel, TYPING_CHOICES, DEFAULT_TYPING_MS, MAX_TYPING_MS } from "../src/typing-speed.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 400)}`); }
};

check("no settings → the default speed", typingDelay(undefined, "https://example.com/") === DEFAULT_TYPING_MS);
check("the default can be changed", typingDelay({ ms: 60 }, "https://example.com/") === 60);
check("0 means instant, not 'unset'", typingDelay({ ms: 0 }, "https://example.com/") === 0);
check("a site override beats the default", typingDelay({ ms: 15, sites: { "example.com": 150 } }, "https://example.com/a") === 150);
check("subdomains use their site's override", typingDelay({ ms: 15, sites: { "google.com": 80 } }, "https://docs.google.com/d/1") === 80);
check("other sites keep the default", typingDelay({ ms: 15, sites: { "google.com": 80 } }, "https://example.org/") === 15);
check("an override of 0 (instant) is honoured", typingDelay({ ms: 50, sites: { "example.com": 0 } }, "https://example.com/") === 0);
check("non-web pages use the default", typingDelay({ ms: 40, sites: { "example.com": 9 } }, "about:blank") === 40);
check("values are clamped", cleanTyping({ ms: 99999, sites: { "a.com": -5 } }).ms === MAX_TYPING_MS && cleanTyping({ sites: { "a.com": -5 } }).sites["a.com"] === 0);
check("junk is dropped", Object.keys(cleanTyping({ ms: "x", sites: { "a.com": "fast", "b.com": null, "c.com": 20 } }).sites).join() === "c.com" && cleanTyping({ ms: "x" }).ms === DEFAULT_TYPING_MS);

let t = withTypingSpeed(undefined, "example.com", 120);
check("withTypingSpeed sets a site", typingDelay(t, "https://example.com/") === 120 && typingDelay(t, "https://other.com/") === DEFAULT_TYPING_MS);
t = withTypingSpeed(t, null, 50);
check("withTypingSpeed sets the default and keeps sites", t.ms === 50 && t.sites["example.com"] === 120);
t = withTypingSpeed(t, "example.com", null);
check("withTypingSpeed(null) removes the override", !("example.com" in t.sites) && typingDelay(t, "https://example.com/") === 50);

check("wpm ⇄ ms", wpmToMs(300) === 40 && wpmToMs(60) === 200 && msToWpm(200) === 60 && wpmToMs(0) === 0 && msToWpm(0) === 0);
check("labels read in wpm", wpmLabel(0) === "Instant" && wpmLabel(200) === "60 wpm" && TYPING_CHOICES.some(([, l]) => l === "Natural (120 wpm)"));

// The Settings page row (electron/settings-hub.js): the default speed, as a choice; site overrides untouched.
const { hubControls } = await import("../electron/settings-hub.js");
const hubSettings = { typing: { ms: 40, sites: { "example.com": 200 } } };
const row = () => hubControls({ settings: hubSettings, saveSettings: () => {} }).typingSpeed;
check("Settings row shows the default speed", row().get() === "40" && row().options.some(([v]) => v === "40"));
row().set("100");
check("…and sets it, keeping per-site speeds", hubSettings.typing.ms === 100 && hubSettings.typing.sites["example.com"] === 200);
hubSettings.typing.ms = 37;
check("a hand-edited speed shows as Custom", row().options[0][0] === "37" && /^Custom \(324 wpm\)$/.test(row().options[0][1]));

console.log(failures ? `\n${failures} failed` : "\nAll typing-speed tests passed");
process.exit(failures ? 1 : 0);
