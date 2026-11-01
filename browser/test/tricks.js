// Unit tests for ghost tricks (src/tricks.js): phrase matching (exact, filler, typos, long
// messages), step validation, whole-trick validation (clashes, one AI step, hotkeys), drafts
// from the AI and from plain words, a Rewind run, and the store with its starters.
//   node test/tricks.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { matchTrick, normPhrase, validateStep, validateTrick, cleanDraft, heuristicDraft, fromRun, teachRequest, parseHotkey, hotkeyMatches, hotkeyText,
  siteUrl, stepText, TrickStore, STARTERS, SITES } from "../src/tricks.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};

// ---------- Matching ----------
const grind = { id: "g", name: "Grind mode", phrases: ["grind mode", "study mode"], steps: [], enabled: true };
const game = { id: "t", name: "Game time", phrases: ["game time"], steps: [], enabled: true };
const code = { id: "c", name: "Code mode", phrases: ["code mode"], steps: [], enabled: true };
const off = { id: "o", name: "Off one", phrases: ["secret mode"], steps: [], enabled: false };
const all = [grind, game, code, off];
check("normPhrase drops case, accents and punctuation", normPhrase("  Grind-Mode!! ") === "grind mode" && normPhrase("Café time") === "cafe time" && normPhrase("Let's go") === "lets go");
check("an exact phrase matches", matchTrick("grind mode", all)?.how === "exact" && matchTrick("Grind Mode!", all)?.trick === grind);
check("a second phrase works too", matchTrick("study mode", all)?.trick === grind);
check("filler around it is fine", matchTrick("ok ghost, grind mode please", all)?.trick === grind && matchTrick("let's start game time", all)?.trick === game);
check("…even when the phrase ends in a filler word", matchTrick("time for game time", all)?.trick === game && matchTrick("game time now", all)?.trick === game);
check("one typo in a longer phrase", matchTrick("grind mdoe", all)?.trick === grind && matchTrick("grnd mode", all)?.how === "fuzzy");
check("too many typos don't match", matchTrick("grand node", all) === null);
check("a different word doesn't match", matchTrick("code mode", all)?.trick === code && matchTrick("mode", all) === null && matchTrick("game", all) === null);
check("a long message goes to the agent", matchTrick("find me the song called grind mode on youtube and play it loud", all) === null);
check("a sentence that only contains the phrase doesn't match", matchTrick("what is grind mode", all) === null);
check("a turned-off trick never matches", matchTrick("secret mode", all) === null);
check("empty text matches nothing", matchTrick("", all) === null && matchTrick("   ", all) === null);

// ---------- Teach requests ----------
check("teach a trick: … is a teach request", teachRequest("teach a trick: when I say grind mode: open docs") === "when I say grind mode: open docs");
check("…and so are new trick / make me a trick", teachRequest("New trick when I say x: y") && teachRequest("make me a trick - when i say chill: mute all"));
check("other messages aren't", teachRequest("teach me about tricks in chess") === null && teachRequest("what tricks do you know") === null);

// ---------- Steps ----------
check("open resolves site names and keeps a space", JSON.stringify(validateStep({ type: "open", urls: ["managebac", "docs.google.com"], space: "Study" }).step)
  === JSON.stringify({ type: "open", urls: [SITES.managebac, "https://docs.google.com/"], space: "Study" }));
check("open needs a real web address", !validateStep({ type: "open", urls: ["javascript:alert(1)", "file:///c:/x", "nope"] }).ok);
check("siteUrl only gives http(s)", siteUrl("github") === SITES.github && siteUrl("https://x.dev/a") === "https://x.dev/a" && siteUrl("file:///etc") === null && siteUrl("chrome://settings") === null);
check("a timer needs a sensible length", validateStep({ type: "timer", minutes: 50 }).step?.kind === "focus" && !validateStep({ type: "timer", minutes: 0 }).ok && !validateStep({ type: "timer", minutes: 9999 }).ok);
check("…a plain timer stays plain", validateStep({ type: "timer", minutes: 5, kind: "timer" }).step.kind === "timer" && validateStep({ type: "timer", minutes: 0.1 }).ok);
check("mute: all, or a site", validateStep({ type: "mute", target: "everything" }).step.target === "all" && validateStep({ type: "mute", target: "https://www.Discord.com/app" }).step.target === "discord.com");
check("unmute is mute off", validateStep({ type: "unmute", target: "discord" }).step.on === false && validateStep({ type: "mute", target: "discord", on: false }).step.on === false);
check("mute needs a target", !validateStep({ type: "mute", target: "" }).ok && !validateStep({ type: "mute", target: "<script>" }).ok);
check("dnd and gaming default to on", validateStep({ type: "dnd" }).step.on === true && validateStep({ type: "gaming", on: false }).step.on === false);
check("skill, companion and agent need their text", !validateStep({ type: "skill" }).ok && validateStep({ type: "companion", name: "@Study Sam", task: "quiz me" }).step.name === "Study Sam" && !validateStep({ type: "agent", prompt: "x" }).ok);
check("animation names are plain", validateStep({ type: "animation", name: "Wave" }).step.name === "wave" && !validateStep({ type: "animation", name: "x<y" }).ok);
check("unknown types are refused", !validateStep({ type: "shell", command: "rm -rf" }).ok && !validateStep(null).ok);
check("every step reads as words", STARTERS.every((s) => s.steps.every((x) => !/Unknown/.test(stepText(validateStep(x).step)))));

// ---------- Whole tricks ----------
const ok = validateTrick({ name: "Grind mode", phrases: "grind mode, study mode", steps: [{ type: "timer", minutes: 50 }, { type: "dnd", on: true }] });
check("a good trick validates", ok.ok && ok.trick.phrases.length === 2, ok.errors.join("; "));
check("it needs a name, a phrase and steps", validateTrick({}).errors.length >= 3);
check("a phrase another trick uses is refused", !validateTrick({ name: "X", phrases: ["game time"], steps: [{ type: "dnd" }] }, { others: all }).ok);
check("…but a trick may keep its own phrase", validateTrick({ id: "t", name: "Game time", phrases: ["game time"], steps: [{ type: "dnd" }] }, { others: all }).ok);
check("only one skill/companion/agent step", !validateTrick({ name: "X", phrases: ["xx yy"], steps: [{ type: "agent", prompt: "do a thing" }, { type: "skill", name: "y" }] }).ok);
check("an agent step can't be another trick's phrase (no loops)", !validateTrick({ name: "Loop", phrases: ["loop it"], steps: [{ type: "agent", prompt: "grind mode" }] }, { others: all }).ok);
check("a bad step is an error, not dropped silently", /Step 2/.test(validateTrick({ name: "X", phrases: ["xx yy"], steps: [{ type: "dnd" }, { type: "warp" }] }).errors.join(" ")));
check("too many steps are refused", !validateTrick({ name: "X", phrases: ["xx yy"], steps: Array.from({ length: 13 }, () => ({ type: "dnd" })) }).ok);

// ---------- Hotkeys ----------
check("hotkeys need Ctrl plus Alt or Shift", parseHotkey("Ctrl+Alt+1")?.key === "1" && parseHotkey("ctrl+shift+g")?.shift && !parseHotkey("Alt+1") && !parseHotkey("Ctrl+1") && !parseHotkey("Ctrl+Alt+Tab"));
check("hotkey text is tidy", hotkeyText(parseHotkey("alt+ctrl+f5")) === "Ctrl+Alt+F5");
check("a hotkey matches the right keys only", hotkeyMatches(parseHotkey("Ctrl+Alt+1"), { key: "1", control: true, alt: true }) && !hotkeyMatches(parseHotkey("Ctrl+Alt+1"), { key: "1", control: true, alt: true, shift: true }));
check("a hotkey another trick has is refused", !validateTrick({ name: "Y", phrases: ["yy zz"], steps: [{ type: "dnd" }], hotkey: "Ctrl+Alt+7" }, { others: [{ id: "a", name: "A", phrases: [], hotkey: "Ctrl+Alt+7" }] }).ok);

// ---------- Drafts ----------
const ai = cleanDraft({ name: "Grind", phrases: ["Grind Mode"], steps: [{ type: "open", urls: ["https://www.managebac.com/"] }, { type: "teleport" }, { type: "agent", prompt: "do it" }, { type: "skill", name: "two" }] });
check("an AI draft keeps good steps and lists what it dropped", ai.steps.length === 2 && ai.dropped.length === 2 && ai.phrases[0] === "grind mode", JSON.stringify(ai));
const words = heuristicDraft("when I say *grind mode*: open my study tabs (ManageBac, Docs), start a 50-minute focus timer, mute Discord, turn on gaming-mode-off and dnd on");
const types = words.steps.map((s) => s.type).join(",");
check("plain words make a draft without the AI", words.phrases[0] === "grind mode" && types === "open,timer,mute,gaming,dnd", `${types} ${JSON.stringify(words)}`);
check("…with the right details", words.steps[0].urls.join() === `${SITES.managebac},${SITES.docs}` && words.steps[1].minutes === 50 && words.steps[2].target === "discord" && words.steps[3].on === false && words.steps[4].on === true, JSON.stringify(words.steps));
const run = { title: "Find Python courses", prompt: "Find three free Python courses", steps: [{ name: "navigate", input: { url: "https://www.coursera.org/search?q=python" } }, { name: "snapshot" }, { name: "click", input: { ref: "e1" } }, { name: "navigate", input: { url: "https://www.coursera.org/search?q=python" } }] };
const fr = fromRun(run);
check("a Rewind run becomes open + one agent step", fr.steps.length === 2 && fr.steps[0].urls.length === 1 && fr.steps[1].type === "agent" && fr.phrases[0] === "find python courses", JSON.stringify(fr));
check("no run, no draft", fromRun(null) === null);

// ---------- The store ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-tricks-"));
try {
  const s = new TrickStore(dir);
  check("the four starters are there the first time", s.list().length === 4 && ["grind mode", "game time", "wind down", "code mode"].every((p) => s.list().some((t) => t.phrases.includes(p))));
  check("the starters validate", STARTERS.every((x) => validateTrick(x).ok));
  const added = s.add({ name: "Chill", phrases: ["chill out"], steps: [{ type: "mute", target: "all" }] });
  check("adding saves it", added.ok && new TrickStore(dir).list().length === 5);
  check("…but not a clashing one", !s.add({ name: "Dup", phrases: ["chill out"], steps: [{ type: "dnd" }] }).ok);
  check("updating revalidates", !s.update(added.trick.id, { steps: [] }).ok && s.update(added.trick.id, { hotkey: "Ctrl+Alt+9" }).trick.hotkey === "Ctrl+Alt+9");
  const g = s.list().find((t) => t.key === "grind-mode");
  check("deleted starters stay deleted…", s.remove(g.id) && new TrickStore(dir).list().every((t) => t.key !== "grind-mode"));
  s.restoreStarters();
  check("…until Restore the starters", s.list().some((t) => t.key === "grind-mode"));
  s.markRun(added.trick.id);
  check("runs are counted", s.get(added.trick.id).runs === 1 && !!s.get(added.trick.id).lastRun);
  check("find by name or phrase", s.find("Chill")?.id === added.trick.id && s.find("chill out")?.id === added.trick.id);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }

console.log(failures ? `\n${failures} failure(s)` : "\nAll trick checks passed");
process.exit(failures ? 1 : 0);
