// IB MYP reference data for the study tutors (electron/tutor.js: the exam simulator and Explain it back).
//
// The subject groups, their four criteria (A-D, each 0-8), the 1-7 boundaries and the command terms are
// NOT retyped here: they are read from the marketplace's MYP files, which are the one source of truth
// (scripts/market-items/apps/_myp.js: MYP_GROUPS, MYP_BOUNDS, MYP_DESC; command-terms.html: TERMS, the
// IB command-term glossary paraphrased, with a depth level 1-3). package.json's build "files" ships them.
// What this file adds is what the tutors need on top: short ids, which question styles suit each
// subject, a one-line focus for each criterion and the achievement-level ladder used in marking.
// Plain Node (no Electron), so test/tutor.js runs it directly.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APPS = path.join(ROOT, "scripts", "market-items", "apps");

function loadGroups() {
  const src = fs.readFileSync(path.join(APPS, "_myp.js"), "utf8");
  // A plain snippet of const declarations (it's inlined into the marketplace apps by build-app.js).
  return new Function(`${src}\nreturn { MYP_GROUPS, MYP_BOUNDS, MYP_DESC };`)();
}
function loadTerms() {
  const html = fs.readFileSync(path.join(APPS, "command-terms.html"), "utf8");
  const m = html.match(/const TERMS = (\[[\s\S]*?\n\s*\]);/);
  if (!m) throw new Error("command-terms.html: TERMS not found");
  return new Function(`return ${m[1]};`)().map(([term, def, level, tip]) => ({ term, def, level, tip }));
}

const G = loadGroups();
/** { "Sciences": ["Knowing and understanding", …4], … } (from _myp.js) */
export const MYP_GROUPS = G.MYP_GROUPS;
/** [[grade, lowTotal, highTotal]] for the criterion total out of 32 (from _myp.js). */
export const MYP_BOUNDS = G.MYP_BOUNDS;
export const MYP_DESC = G.MYP_DESC;
/** [{ term, def, level 1-3, tip }] (from command-terms.html) */
export const COMMAND_TERMS = loadTerms();
const TERM_BY = new Map(COMMAND_TERMS.map((t) => [t.term.toLowerCase(), t]));
export const LETTERS = ["A", "B", "C", "D"];

// Short ids for URLs and the knowledge graph (its SUBJECTS ids in src/knowledge.js).
export const SUBJECT_IDS = {
  "Language and literature": "langlit", "Language acquisition": "langacq", "Individuals and societies": "is", "Sciences": "sciences",
  "Mathematics": "maths", "Arts": "arts", "Physical and health education": "phe", "Design": "design",
};
const NAME_BY_ID = Object.fromEntries(Object.entries(SUBJECT_IDS).map(([n, id]) => [id, n]));

/** A subject group's name from its name, id or a loose spelling ("I&S", "science", "maths"), or null. */
export function subjectName(s) {
  const v = String(s ?? "").trim();
  if (!v) return null;
  if (MYP_GROUPS[v]) return v;
  if (NAME_BY_ID[v.toLowerCase()]) return NAME_BY_ID[v.toLowerCase()];
  const l = v.toLowerCase().replace(/&/g, "and");
  const hit = Object.keys(MYP_GROUPS).find((n) => n.toLowerCase() === l);
  if (hit) return hit;
  if (/^(i ?and ?s|individuals|humanities|history|geography|economics)/.test(l)) return "Individuals and societies";
  if (/^(lang(uage)? ?and ?lit|english|literature)/.test(l)) return "Language and literature";
  if (/^(lang(uage)? ?acq|french|spanish|german|mandarin|chinese)/.test(l)) return "Language acquisition";
  if (/^(science|physics|chemistry|biology)/.test(l)) return "Sciences";
  if (/^math/.test(l)) return "Mathematics";
  if (/^(art|music|drama|visual)/.test(l)) return "Arts";
  if (/^(phe|pe\b|physical)/.test(l)) return "Physical and health education";
  if (/^design/.test(l)) return "Design";
  return null;
}
export const subjectId = (name) => SUBJECT_IDS[subjectName(name)] ?? "other";
/** [{ letter, name }] for a subject group. */
export const criteriaOf = (subject) => (MYP_GROUPS[subjectName(subject)] ?? []).map((name, i) => ({ letter: LETTERS[i], name }));
export const criterionName = (subject, letter) => MYP_GROUPS[subjectName(subject)]?.[LETTERS.indexOf(String(letter).toUpperCase())] ?? "";
export const commandTerm = (t) => TERM_BY.get(String(t ?? "").trim().toLowerCase()) ?? null;

// What each criterion asks for, in one line (the strands, summarised for the prompts and the page).
// The full descriptors are in each MYP subject guide; teachers use task-specific clarifications.
export const CRITERION_FOCUS = {
  "Language and literature": ["the content, context, language, structure, technique and style of texts; the effects of the author's choices, justified with examples and terminology",
    "an organisational structure that suits the purpose; coherent, logically ordered ideas; referencing", "insight and personal engagement; stylistic choices; relevant details and examples",
    "varied, accurate vocabulary and grammar; an appropriate register and style for the context"],
  "Language acquisition": ["understanding spoken text: identifying information, conventions and connections", "understanding written text: information, conventions, the author's purpose",
    "spoken interaction: vocabulary, grammar, pronunciation, clear and relevant communication", "written communication: vocabulary, grammar, organisation and register for the purpose"],
  "Individuals and societies": ["subject-specific terminology and knowledge, explained with relevant examples and facts", "a research question and its relevance, an action plan, collecting and recording information, evaluating the process",
    "communicating information and ideas clearly, in an appropriate style and structure, with sources documented", "analysing concepts and arguments, synthesising evidence, evaluating sources (origin, purpose, value, limitation), interpreting perspectives"],
  "Sciences": ["scientific knowledge explained and applied to familiar and unfamiliar situations; interpreting information to make judgments",
    "a testable research question or problem, a hypothesis with scientific reasoning, variables and how they are controlled, a safe and logical method",
    "presenting and transforming data, interpreting it with scientific reasoning, the validity of the hypothesis and method, improvements",
    "how science is applied and used to address a problem or issue; its implications (moral, ethical, social, economic, political, cultural, environmental); scientific language and referencing"],
  "Mathematics": ["selecting and applying mathematics to solve problems correctly in a range of contexts", "applying problem-solving techniques to find patterns, describing them as general rules, verifying and justifying them",
    "correct mathematical language and notation, suitable representations, moving between forms, a logical line of reasoning",
    "identifying the relevant elements of a real-life situation, selecting and applying strategies, justifying the accuracy and whether the solution makes sense"],
  "Arts": ["knowledge of the art form and its context, analysing works", "developing ideas and skills through a plan and practice", "creating or performing a work that communicates an artistic intention", "evaluating their own work and growth as an artist"],
  "Physical and health education": ["knowledge of PHE concepts applied to familiar and unfamiliar situations, with terminology", "designing, explaining and justifying a plan to improve performance or health",
    "applying and demonstrating skills, strategies and movement concepts", "reflecting on and evaluating performance, with goals and strategies to improve"],
  "Design": ["the need for a solution, research, analysing existing products, a design brief", "a design specification with measurable criteria, a range of ideas, the chosen design justified, planning drawings",
    "a logical plan, technical skills, following the plan and justifying changes", "testing against the specification, how the solution could be improved, its impact on the client or audience"],
};
export const criterionFocus = (subject, letter) => CRITERION_FOCUS[subjectName(subject)]?.[LETTERS.indexOf(String(letter).toUpperCase())] ?? "";

// The MYP achievement levels: each criterion's descriptors climb in four bands (plus 0). In many subject
// guides the bands also climb through the command terms (e.g. Sciences A: state → outline → describe → explain).
export const BANDS = [
  { band: "0", lo: 0, hi: 0, word: "not yet", desc: "does not reach a standard described by any of the descriptors" },
  { band: "1–2", lo: 1, hi: 2, word: "limited", desc: "limited: states or recalls, with little explanation or accuracy" },
  { band: "3–4", lo: 3, hi: 4, word: "adequate", desc: "adequate: outlines or describes, mostly accurate, some gaps" },
  { band: "5–6", lo: 5, hi: 6, word: "substantial", desc: "substantial: describes and explains accurately, with relevant detail" },
  { band: "7–8", lo: 7, hi: 8, word: "excellent", desc: "excellent: explains, analyses or evaluates thoroughly and accurately, in unfamiliar situations too" },
];
export const bandOf = (n) => (Number.isFinite(n) ? BANDS.find((b) => n >= b.lo && n <= b.hi) ?? null : null);
/** The 1-7 grade for a criterion total out of 32 (only meaningful when all four criteria are assessed). */
export const mypGrade = (total) => (total <= 0 ? 0 : (MYP_BOUNDS.find(([, lo, hi]) => total >= lo && total <= hi) || [7])[0]);

// Question styles that suit each subject (and the criteria they practise).
export const STYLES = {
  "Sciences": [
    { id: "explain", label: "Explain with command terms", criteria: ["A"], hint: "knowledge questions that use command terms (state, outline, describe, explain, apply), including an unfamiliar situation" },
    { id: "data", label: "Data analysis", criteria: ["A", "C"], hint: "a short FICTIONAL data table from an experiment: process it (means, trend), interpret it with scientific reasoning" },
    { id: "design", label: "Plan an investigation", criteria: ["B"], hint: "a research question, a hypothesis with reasoning, independent/dependent/controlled variables, a method for a described scenario" },
    { id: "evaluate", label: "Evaluate a method", criteria: ["C"], hint: "evaluate the validity of a described method and its data; suggest improvements and extensions" },
    { id: "impact", label: "Science and society", criteria: ["D"], hint: "how science addresses an issue in a short fictional article; implications; a balanced, referenced discussion" },
  ],
  "Mathematics": [
    { id: "skills", label: "Problem solving", criteria: ["A"], hint: "problems that need the topic's methods in familiar and less familiar contexts; marks for method and answer" },
    { id: "pattern", label: "Investigation-style patterns", criteria: ["B"], hint: "a scaffolded investigation: complete a table, describe the pattern, find a general rule, verify and justify it" },
    { id: "communicate", label: "Show and explain working", criteria: ["C"], hint: "explain a method in words, use correct notation, move between forms (table, graph, equation)" },
    { id: "realworld", label: "Real-life modelling", criteria: ["D"], hint: "a FICTIONAL real-life scenario with data: model it, solve, justify the accuracy and whether the answer makes sense" },
  ],
  "Individuals and societies": [
    { id: "knowledge", label: "Explain with examples", criteria: ["A"], hint: "explain concepts with subject terminology and relevant examples" },
    { id: "investigate", label: "Plan an investigation", criteria: ["B"], hint: "formulate a research question, justify its relevance, outline an action plan and the sources needed" },
    { id: "source", label: "Source evaluation (OPVL)", criteria: ["D"], hint: "one or two short FICTIONAL sources with an origin line: analyse origin, purpose, value and limitation, compare perspectives" },
    { id: "extended", label: "Extended response", criteria: ["C", "D"], hint: "a 'discuss' or 'to what extent' question needing a structured, evidenced argument and a conclusion" },
  ],
  "Language and literature": [
    { id: "analysis", label: "Short analytical response", criteria: ["A"], hint: "a short ORIGINAL unseen extract (poem stanza or prose paragraph) written for this exam: analyse the effect of the writer's choices" },
    { id: "organise", label: "Plan a response", criteria: ["B"], hint: "plan the structure of an analytical response: thesis, paragraph order, evidence" },
    { id: "produce", label: "Producing text", criteria: ["C"], hint: "a short piece of writing for a purpose and audience, with deliberate stylistic choices explained" },
    { id: "language", label: "Using language", criteria: ["D"], hint: "a short written response marked mainly on vocabulary, grammar, register and accuracy" },
  ],
  "Language acquisition": [
    { id: "reading", label: "Reading comprehension", criteria: ["B"], hint: "a short ORIGINAL text in the target language with comprehension and interpretation questions" },
    { id: "listening", label: "Listening (read aloud)", criteria: ["A"], hint: "a short ORIGINAL transcript the student reads (or the ghost reads aloud) with comprehension questions" },
    { id: "speaking", label: "Speaking prompt (typed)", criteria: ["C"], hint: "an interactive oral-style prompt answered in writing as if spoken" },
    { id: "writing", label: "Writing task", criteria: ["D"], hint: "a short text type (email, blog, article) for a stated audience and purpose" },
  ],
  "Arts": [
    { id: "knowledge", label: "Investigate an art form", criteria: ["A"], hint: "knowledge of the art form, its context and an analysis of a described (fictional) work" },
    { id: "develop", label: "Develop ideas", criteria: ["B"], hint: "plan and justify the development of an artistic idea" },
    { id: "evaluate", label: "Evaluate", criteria: ["D"], hint: "evaluate a described piece of work and an artist's development" },
  ],
  "Physical and health education": [
    { id: "knowledge", label: "Apply knowledge", criteria: ["A"], hint: "PHE concepts applied to a described scenario, with terminology" },
    { id: "plan", label: "Plan for performance", criteria: ["B"], hint: "design and justify a training or health plan for a described person (fictional data)" },
    { id: "reflect", label: "Reflect and improve", criteria: ["D"], hint: "analyse described performance data (fictional) and set goals to improve" },
  ],
  "Design": [
    { id: "inquire", label: "Inquire and analyse", criteria: ["A"], hint: "a described client need: explain the need, research to prioritise, analyse an existing product" },
    { id: "specify", label: "Develop ideas", criteria: ["B"], hint: "write measurable success criteria for a design specification and justify a chosen idea" },
    { id: "plan", label: "Plan the solution", criteria: ["C"], hint: "a logical plan with resources and time; justify a change to the plan" },
    { id: "evaluate", label: "Evaluate", criteria: ["D"], hint: "design tests against a specification and explain improvements and impact" },
  ],
};
export const stylesOf = (subject) => STYLES[subjectName(subject)] ?? [];
/** The styles that practise any of these criteria (all of them when none match). */
export function stylesFor(subject, criteria) {
  const all = stylesOf(subject), set = new Set(criteria ?? []);
  const fit = all.filter((s) => s.criteria.some((c) => set.has(c)));
  return fit.length ? fit : all;
}

/** Everything the pages need, as plain JSON. */
export function mypForPage() {
  return {
    subjects: Object.keys(MYP_GROUPS).map((name) => ({ name, id: SUBJECT_IDS[name], criteria: criteriaOf(name).map((c, i) => ({ ...c, focus: CRITERION_FOCUS[name]?.[i] ?? "" })),
      styles: stylesOf(name).map(({ id, label, criteria }) => ({ id, label, criteria })) })),
    bands: BANDS, terms: COMMAND_TERMS.map((t) => t.term),
  };
}
