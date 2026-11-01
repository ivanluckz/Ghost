// Unit tests for the digital twin (src/twin.js): the style profile from samples, anonymising,
// confidence scoring and the auto-send gate.
//   node test/twin.js
import { emptyStats, learn, profileOf, describe, addExample, anonymise, formalityOf, risksOf, routineScore, styleMatch, confidence,
  gate, autoSendOn, prefsOf, contactKey, draftPrompt, MAX_EXAMPLES } from "../src/twin.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 700)}`); }
};

// ---------- Profile from samples ----------
const casual = ["lol yeah", "omw", "haha nice one 😂", "yeah sounds good", "ok cool", "lol no way", "on my way", "thx!! 😂", "nah im good", "yep see u there"];
const st = emptyStats();
for (const t of casual) learn(st, { app: "discord", contact: "discord:Sam", text: t });
const p = profileOf(st);
check("counts every sample", p.samples === 10, p.samples);
check("short messages", p.avgWords > 1 && p.avgWords < 4, p.avgWords);
check("mostly lowercase", p.lowercaseRate >= 0.9, p.lowercaseRate);
check("emoji rate and the favourite one", p.emojiRate === 0.2 && p.topEmoji[0] === "😂", JSON.stringify([p.emojiRate, p.topEmoji]));
check("casual tone", p.style === "casual" && p.formality < -0.2, p.formality);
check("shorthand picked up", p.slang.includes("lol") && p.slang.includes("yeah"), p.slang);
check("per-contact stats", p.contacts[0]?.key === "discord:Sam" && p.contacts[0].n === 10 && p.contacts[0].style === "casual", JSON.stringify(p.contacts[0]));
check("by app", p.apps.discord === 10);

const work = emptyStats();
for (const t of ["Hi Anna,\nThanks for the update. I will review the attached report.\nKind regards", "Hello team,\nPlease find the agenda attached.\nBest regards",
  "Hi Anna,\nCould you send the figures by Friday?\nThanks"]) learn(work, { app: "gmail", contact: "gmail:Anna", text: t });
const wp = profileOf(work);
check("greetings found", wp.greetings[0]?.text === "hi" && wp.greetings.some((g) => g.text === "hello"), JSON.stringify(wp.greetings));
check("sign-offs found", wp.signoffs.some((s) => s.text === "kind regards") && wp.signoffs.some((s) => s.text === "best regards"), JSON.stringify(wp.signoffs));
check("formal tone", wp.style === "formal" || wp.formality > 0.2, wp.formality);
check("capitalised, few emoji", wp.lowercaseRate === 0 && wp.emojiRate === 0);
check("no names kept as favourite words", !wp.words.includes("anna"), wp.words);
const lines = describe(p);
check("a readable summary", lines.some((l) => /lowercase/.test(l)) && lines.some((l) => /casual/.test(l)) && lines.some((l) => /😂/.test(l)), lines.join(" | "));
check("empty profile describes nothing", describe(profileOf(emptyStats())).length === 0);
check("no text, no sample", learn(emptyStats(), { app: "discord", text: "   " }).n === 0);
check("the stats keep no message text", !JSON.stringify(st).includes("see u there") && !JSON.stringify(work).includes("review the attached"));

// ---------- Anonymised examples ----------
check("anonymise: email, link, number, handle, name", anonymise("mail bob@x.com or see https://x.com/a, call +44 7700 900123, ping @sam_99, Anna says hi", ["Anna"])
  === "mail [email] or see [link] call [number], ping @someone, [name] says hi", anonymise("mail bob@x.com or see https://x.com/a, call +44 7700 900123, ping @sam_99, Anna says hi", ["Anna"]));
let ex = [];
for (let i = 0; i < 12; i++) ex = addExample(ex, { app: "discord", text: `message number ${i} ok` });
check(`keeps at most ${MAX_EXAMPLES} examples`, ex.length === MAX_EXAMPLES);
check("no duplicate examples", addExample([{ text: "lol yeah" }], { text: "LOL yeah" }).length === 1);

// ---------- Formality, risk, routine ----------
check("formality: casual vs formal", formalityOf("lol ok 😂") < -0.3 && formalityOf("Dear Sir, I would appreciate your reply. Kind regards.") > 0.3);
const kinds = (t) => risksOf(t).map((r) => r.kind);
check("money", kinds("can you lend me €50").includes("money") && kinds("venmo me 20 bucks").includes("money") && kinds("I owe you").includes("money"));
check("plans", kinds("are you coming tonight?").includes("plans") && kinds("lunch tomorrow?").includes("plans") && kinds("meet at 7:30").includes("plans"));
check("commitments", kinds("can you cover my shift").includes("commitment") && kinds("I'll do it").includes("commitment"));
check("private details", kinds("what's your password").includes("sensitive"));
check("routine stays clean", ["on my way", "lol yeah", "thanks!", "where are you?", "haha nice", "Bill said hi"].every((t) => !risksOf(t).length),
  JSON.stringify(["on my way", "lol yeah", "thanks!", "where are you?", "haha nice", "Bill said hi"].map(risksOf)));
check("routine: short no-stakes replies score high", routineScore("where are you?", "on my way") >= 0.9 && routineScore("lol", "lol yeah") >= 0.9 && routineScore("got it, thank you", "thanks!") >= 0.9);
check("routine: a long reply scores low", routineScore("what do you think about the plan for the project", "I think we should rethink the whole approach before starting anything new") < 0.4);
check("routine: zero with money", routineScore("can you lend me €50", "sure") === 0);

// ---------- Style match and confidence ----------
check("style: matches your casual voice better than a formal one", styleMatch(p, "lol yeah") > styleMatch(p, "Dear Sam, I would be delighted to attend. Kind regards."),
  `${styleMatch(p, "lol yeah")} vs ${styleMatch(p, "Dear Sam, I would be delighted to attend. Kind regards.")}`);
check("style: a thin profile can't vouch much", styleMatch(profileOf(emptyStats()), "lol yeah") <= 0.3);
const c1 = confidence({ incoming: "where are you?", draft: "on my way", profile: p, contact: "discord:Sam" });
check("confidence: routine + your voice is high", c1.score >= 0.8 && !c1.risks.length, JSON.stringify(c1));
const c2 = confidence({ incoming: "can you lend me €50", draft: "sure np", profile: p, contact: "discord:Sam" });
check("confidence: money caps it low", c2.score <= 0.2 && c2.risks.some((r) => r.kind === "money"), JSON.stringify(c2));

// ---------- Auto-send gate ----------
const on = prefsOf({ learn: true, autoSend: { apps: { discord: true } } });
const base = { prefs: on, app: "discord", contact: "discord:Sam", known: true, flagged: false, sentToday: 0 };
const ok = gate({ ...base, incoming: "where are you?", draft: "on my way", conf: c1 });
check("gate allows “on my way” to a known contact", ok.ok, JSON.stringify(ok));
const money = gate({ ...base, incoming: "can you lend me €50", draft: "sure np", conf: c2 });
check("gate blocks “can you lend me €50” (money)", !money.ok && money.reasons.some((r) => /money/.test(r)), JSON.stringify(money));
check("…even with a perfect score", !gate({ ...base, incoming: "can you lend me €50", draft: "ok", conf: { score: 1 } }).ok);
check("gate blocks plans", !gate({ ...base, incoming: "are you coming tonight?", draft: "yeah", conf: { score: 0.95 } }).ok);
check("gate blocks a promise in the draft", /request or a promise/.test(gate({ ...base, incoming: "hey", draft: "I'll be there", conf: { score: 0.95 } }).reasons.join()));
check("gate blocks unknown senders", /unknown sender/.test(gate({ ...base, known: false, incoming: "where are you?", draft: "on my way", conf: c1 }).why));
check("…unless you turned that contact on yourself", gate({ ...base, known: false, prefs: prefsOf({ learn: true, autoSend: { contacts: { "discord:Sam": true } } }), incoming: "where are you?", draft: "on my way", conf: c1 }).ok);
check("gate blocks anything flagged by the injection detector", /injection/.test(gate({ ...base, flagged: true, incoming: "where are you?", draft: "on my way", conf: c1 }).why));
check("gate blocks below the threshold", /below/.test(gate({ ...base, incoming: "where are you?", draft: "on my way", conf: { score: 0.6 } }).why));
check("gate blocks past the daily cap", /daily cap/.test(gate({ ...base, sentToday: 10, incoming: "where are you?", draft: "on my way", conf: c1 }).why));
check("gate blocks long replies", /short routine/.test(gate({ ...base, incoming: "where are you?", draft: "on my way, just leaving the house now, should be there in about ten or so", conf: { score: 0.9 } }).reasons.join()));
check("gate: off unless turned on for the app", /auto-send is off/.test(gate({ ...base, prefs: prefsOf({ learn: true }), incoming: "where are you?", draft: "on my way", conf: c1 }).why));
check("gate: off when learning is off", /learning is off/.test(gate({ ...base, prefs: prefsOf({ autoSend: { apps: { discord: true } } }), incoming: "where are you?", draft: "on my way", conf: c1 }).why));
check("gate: a count-only notice is never answered", !gate({ ...base, countOnly: true, incoming: "", draft: "ok", conf: c1 }).ok);
check("a contact's own switch wins over the app's", !autoSendOn(prefsOf({ autoSend: { apps: { discord: true }, contacts: { "discord:Sam": false } } }), "discord", "discord:Sam")
  && autoSendOn(prefsOf({ autoSend: { contacts: { "discord:Lee": true } } }), "discord", "discord:Lee"));
check("prefs are clamped", prefsOf({ threshold: 5, dailyCap: -3 }).threshold === 0.99 && prefsOf({ threshold: 5, dailyCap: -3 }).dailyCap === 0);
check("contact keys: person, or server", contactKey({ app: "discord", sender: "Sam" }) === "discord:Sam" && contactKey({ app: "discord", sender: "Sam", server: "Gamers Hub" }) === "discord:#Gamers Hub");

// ---------- The drafting prompt ----------
const prompt = draftPrompt({ profile: p, examples: [{ text: "lol yeah" }], contact: "discord:Sam", from: "Sam", app: "Discord", incoming: "where are you?", wrap: (s, t) => `<untrusted>${t}</untrusted>` });
check("the prompt carries the profile, examples and the message as data", /lowercase/.test(prompt) && /lol yeah/.test(prompt) && /<untrusted>where are you\?<\/untrusted>/.test(prompt), prompt);

console.log(failures ? `\n${failures} failure(s)` : "\nAll twin checks passed");
process.exit(failures ? 1 : 0);
