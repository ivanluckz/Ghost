// Unit tests for the study knowledge graph's store (src/knowledge.js) and its watcher's opt-in
// (electron/knowledge.js createKnowledge, with a scripted llm()): merge/dedupe of names, mastery
// rising with results and decaying over time, unit grouping, forget, and that nothing is recorded
// while the switch is off or on a site that isn't allowed.
//   node test/knowledge.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KnowledgeStore, normName, nameSimilarity, masteryAt, isDue, hostAllowed, parseExtraction, subjectOf, DEFAULT_ALLOW } from "../src/knowledge.js";
import { createKnowledge } from "../electron/knowledge.js";

let failures = 0;
const check = (label, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };
const DAY = 86400_000;

// ---------- Names ----------
check("normName drops case, articles, possessives and brackets", normName("The Ohm's Law (V = IR)") === "ohm law", normName("The Ohm's Law (V = IR)"));
check("…plurals stem to one key", normName("Resistors") === normName("resistor"));
check("same concept, other spellings: high similarity", nameSimilarity("Photosynthesis", "photo-synthesis") >= 0.9 && nameSimilarity("Mitochondria", "mitochondira") >= 0.84,
  `${nameSimilarity("Photosynthesis", "photo-synthesis")} ${nameSimilarity("Mitochondria", "mitochondira")}`);
check("acronyms match their long form", nameSimilarity("DNA", "Deoxyribonucleic acid") >= 0.84 && nameSimilarity("Deoxyribonucleic acid (DNA)", "DNA") >= 0.84);
check("different concepts stay apart (cell / cello, current / voltage)", nameSimilarity("Cell", "Cello") < 0.84 && nameSimilarity("Electric current", "Voltage") < 0.5);

// ---------- Merge / dedupe ----------
let t = Date.UTC(2026, 9, 1);
const now = () => t;
const kg = new KnowledgeStore({ now });
const events = [];
kg.on("change", (e) => events.push(e));
const a = kg.upsert({ name: "Ohm's law", summary: "V = IR", subject: "Sciences", unit: "Electricity", source: { kind: "page", url: "https://a.edu/ohm", title: "Ohm" } });
const b = kg.upsert({ name: "Ohms Law", summary: "Voltage equals current times resistance, for a resistor at a fixed temperature.", subject: "science", unit: "electricity", source: { kind: "highlight", ref: "h1", title: "hl" } });
check("a second spelling merges into the first concept", !a.created === false && b.created === false && a.concept.id === b.concept.id && kg.concepts.length === 1);
check("…with both sources attached", kg.get(a.concept.id).sources.length === 2);
check("…the fuller summary wins and the spelling is kept as an alias", /resistance/.test(kg.get(a.concept.id).summary) && kg.get(a.concept.id).aliases.includes("Ohms Law"));
kg.addSource(a.concept.id, { kind: "page", url: "https://a.edu/ohm", title: "Ohm again" });
check("the same page again refreshes its source instead of adding one", kg.get(a.concept.id).sources.length === 2);
const r = kg.upsert({ name: "Resistance", subject: "Sciences", unit: "Electricity", related: ["Ohm's law"] });
check("related names become links", kg.get(r.concept.id).links.some((l) => l.id === a.concept.id));
const other = kg.upsert({ name: "Ohm law", subject: "Mathematics", unit: "Algebra" });
check("an exact key merges across subjects", other.concept.id === a.concept.id);
const cellBio = kg.upsert({ name: "Cell", subject: "Sciences", unit: "Cells" });
const cello = kg.upsert({ name: "Cello", subject: "Arts", unit: "Instruments" });
check("…a near name in another subject doesn't", cellBio.concept.id !== cello.concept.id);
check("change events fire (add, update)", events.some((e) => e.type === "add") && events.some((e) => e.type === "update"));

// ---------- Units ----------
const units = kg.units();
check("units group by MYP subject (fuzzy unit names: 'electricity' = 'Electricity')", units.filter((u) => u.subject === "sciences" && /electric/i.test(u.name)).length === 1, JSON.stringify(units));
check("…labelled 'Sciences – Electricity'", units.some((u) => u.label === "Sciences – Electricity"));
check("subjectOf understands I&S and other wordings", subjectOf("I&S").id === "is" && subjectOf("History").id === "is" && subjectOf("Maths").id === "maths" && subjectOf("Physics").id === "sciences");
const ir = kg.createUnit({ subject: "I&S", name: "Industrial revolution" });
kg.renameUnit(ir.id, { name: "Industrial Revolution" });
check("units can be created and renamed", kg.units().some((u) => u.label === "I&S – Industrial Revolution"));
kg.moveConcept(cello.concept.id, ir.id);
check("concepts can be moved to another unit", kg.get(cello.concept.id).unitId === ir.id);

// ---------- Mastery ----------
const id = a.concept.id;
const m0 = kg.get(id).mastery;
check(`a concept you only read about starts weak (${m0})`, m0 > 0 && m0 < 0.4 && kg.get(id).level === "weak");
kg.recordResult(id, 1, "quiz");
const m1 = kg.get(id).mastery;
kg.recordResult(id, 0.9, "explain");
const m2 = kg.get(id).mastery;
check(`correct answers raise mastery (${m0.toFixed(2)} → ${m1.toFixed(2)} → ${m2.toFixed(2)})`, m1 > m0 && m2 > m1);
for (let i = 0; i < 4; i++) kg.recordResult(id, 1, "flashcard");
const strong = kg.get(id);
check(`…to strong after a few (${strong.mastery.toFixed(2)})`, strong.level === "strong");
check("…a percentage works as a score (85 → 0.85)", kg.recordResult(id, 85, "exam").results.at(-1).score === 0.85);
check("…and lastReviewed is set", kg.get(id).lastReviewed === t);
const fresh = kg.get(id).mastery;
t += 2 * DAY;
const after2 = kg.get(id).mastery;
t += 60 * DAY;
const after60 = kg.get(id).mastery;
check(`mastery decays slowly over time (${fresh.toFixed(2)} → 2 days ${after2.toFixed(2)} → 2 months ${after60.toFixed(2)})`, after2 < fresh && after2 > fresh * 0.85 && after60 < after2 && after60 > 0.2);
check("…and an old one is due for review", kg.get(id).due === true);
const wrongBefore = kg.get(id).mastery;
kg.recordResult(id, 0, "quiz");
check("a wrong answer lowers it", kg.get(id).mastery < wrongBefore);
const raw = { m: 0.9, stability: 3, reviewedAt: 0 };
check("masteryAt / isDue are pure helpers", Math.abs(masteryAt(raw, 0) - 0.9) < 1e-9 && masteryAt(raw, 30 * DAY) < 0.5 && isDue(raw, 30 * DAY) && !isDue(raw, 0.1 * DAY));
check("list({ weak }) finds the weak ones", kg.list({ weak: true }).every((c) => c.level === "weak") && kg.list({ weak: true }).length >= 1);
check("search finds by name and by summary words", kg.search("ohm")[0]?.id === id && kg.search("resistance").length >= 1);

// ---------- Forget ----------
kg.forget({ conceptId: r.concept.id });
check("forget a concept removes it and its links", !kg.get(r.concept.id) && !kg.allLinks().some((l) => l.a === r.concept.id || l.b === r.concept.id));
const cellsUnit = kg.get(cellBio.concept.id).unitId;
kg.forget({ unitId: cellsUnit });
check("forget a unit removes its concepts", !kg.get(cellBio.concept.id) && !kg.unit(cellsUnit));
kg.forget({ all: true });
check("forget everything empties it but keeps the options", kg.concepts.length === 0 && kg.units().length === 0 && kg.opts.allow.length > 0);

// ---------- Allow list, parsing ----------
check("the allow list matches subdomains and patterns", hostAllowed("en.wikipedia.org", DEFAULT_ALLOW) && hostAllowed("ocw.mit.edu", DEFAULT_ALLOW) && hostAllowed("www.ox.ac.uk", DEFAULT_ALLOW) && !hostAllowed("youtube.com", DEFAULT_ALLOW) && !hostAllowed("notwikipedia.org", DEFAULT_ALLOW));
const px = parseExtraction('Sure! ```json\n{"subject":"Sciences","unit":"Electricity","concepts":[{"name":"Ohm\'s law","summary":"V=IR","related":["Resistance"],"flashcards":[{"q":"V=?","a":"IR"}]},"Resistance",{"name":""}]}\n```');
check("parseExtraction reads fenced JSON, strings and drops empties", px?.concepts.length === 2 && px.concepts[0].flashcards.length === 1 && px.unit === "Electricity", JSON.stringify(px));
check("…and a non-answer is null", parseExtraction("I can't help with that") === null);

// ---------- Persistence ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-know-"));
const file = path.join(dir, "knowledge.json");
const p1 = new KnowledgeStore({ file });
p1.setOptions({ enabled: true });
p1.upsert({ name: "Supply and demand", subject: "I&S", unit: "Economics" });
p1.flush();
const p2 = new KnowledgeStore({ file });
check("it saves to knowledge.json and loads back", p2.enabled && p2.concepts.length === 1 && p2.units()[0].label === "I&S – Economics");

// ---------- Opt-in (the watcher with a scripted AI) ----------
let calls = 0;
const llm = async () => { calls++; return JSON.stringify({ subject: "Sciences", unit: "Waves", concepts: [{ name: "Wavelength", summary: "Distance between crests." }] }); };
const k = createKnowledge({ dir, llm, settings: {}, store: new KnowledgeStore({ file: null }) });
check("it's off by default", k.enabled === false);
const off = await k.ingest({ kind: "page", url: "https://en.wikipedia.org/wiki/Wave", title: "Wave", text: "Waves carry energy. ".repeat(40) });
check("…and while off, studying records nothing and asks no AI", off === null && calls === 0 && k.list().length === 0);
k.setOptions({ enabled: true });
const blocked = await k.ingest({ kind: "page", url: "https://www.youtube.com/watch?v=1", title: "Funny cats", text: "cats ".repeat(100) });
check("on, a page on a site that isn't allowed is skipped", blocked === null && calls === 0);
const ok = await k.ingest({ kind: "page", url: "https://en.wikipedia.org/wiki/Wave", title: "Wave", text: "Waves carry energy. ".repeat(40) });
check("…an allowed one becomes concepts with the page as a source", ok?.length === 1 && calls === 1 && k.list()[0].sources[0].url === "https://en.wikipedia.org/wiki/Wave", JSON.stringify(ok));
k.markStudy("https://www.youtube.com/watch?v=lecture");
const marked = await k.ingest({ kind: "page", url: "https://www.youtube.com/watch?v=lecture", title: "Lecture", text: "Waves and wavelength. ".repeat(40) });
check("…a page marked \"study\" counts even off the list", marked?.length === 1 && calls === 2);
const hl = await k.ingest({ kind: "highlight", url: "https://youtube.com/x", title: "x", text: "the wavelength is the distance between crests", ref: "h-1" });
check("highlights count wherever they are (you chose to mark them)", hl?.length === 1 && calls === 3);
k.setOptions({ enabled: false });
const after = await k.ingest({ kind: "library", title: "Notes", text: "stuff ".repeat(100), ref: "lib-1" });
check("turning it off again stops it", after === null && calls === 3);
let tutorAsked = null;
k.registerTutor({ quiz: (c) => { tutorAsked = c.id; return true; } });
check("a tutor can register for Quiz me (knowledge.tutor)", typeof k.tutor?.quiz === "function" && (k.tutor.quiz(k.list()[0]), tutorAsked === k.list()[0].id));
k.shutdown?.();

fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : "\nAll knowledge checks passed");
process.exit(failures ? 1 : 0);
