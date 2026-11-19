// Ghost-Prime's manual for the agents (src/ghost-manual.js): the right section comes up for real questions.
//   node test/ghost-manual.js
import assert from "node:assert/strict";
import { readmeSections, searchManual, setManualLive, aboutGhostPrime } from "../src/ghost-manual.js";
import { manualRows } from "../electron/settings-hub.js";

let fails = 0;
const check = (label, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) { fails++; if (extra) console.log("   " + extra); } };
const top = (q, n = 3) => searchManual(q, { limit: n }).hits.map((h) => h.title);
const finds = (q, re, n = 3) => { const t = top(q, n); check(`"${q}" finds ${re}`, t.some((x) => re.test(x)), JSON.stringify(t)); };

check("the README splits into many sections", readmeSections().length > 150, readmeSections().length);
finds("incognito", /Incognito/);
finds("what does FULL mode do", /Agent modes/);
finds("how do I make a mini app", /Mini apps/);
finds("auto-hide the bars", /auto-hiding/i);
finds("tab audio volume", /Tab audio/);
finds("dark mode for websites", /Dark mode/);
finds("change the browser gradient colours", /colours|gradient/i);
finds("code editor terminal", /Studio/);
finds("lock the browser with a password", /Lock/);

setManualLive(() => ({ settings: manualRows({ settings: {}, saveSettings() {}, send() {} }),
  commands: [{ title: "New incognito window", keys: "Ctrl+Shift+N", keywords: "private" }], shortcuts: [{ keys: "Ctrl+Shift+F", action: "autoHide" }] }));
finds("reduce motion setting", /Setting: Reduce motion/, 5);
finds("which key opens a private window", /incognito/i, 5);
check("shortcuts are in it", /Ctrl\+Shift\+F: autoHide/.test(searchManual("keyboard shortcuts", { limit: 5 }).text));
check("an unknown thing says so and lists the sections", /Nothing in the manual/.test(searchManual("zzqqx").text));
check("questions about Ghost-Prime are recognised", aboutGhostPrime("what can Ghost-Prime do with tabs") && aboutGhostPrime("how do I lock this browser") && !aboutGhostPrime("best laptops under $500"));
check("the text it gives the model stays bounded", searchManual("tabs", { maxChars: 14000 }).text.length <= 14500);
console.log(fails ? `\n${fails} check(s) failed` : "\nghost-manual: all checks passed");
process.exit(fails ? 1 : 0);
