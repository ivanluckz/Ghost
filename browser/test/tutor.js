// Unit tests for the study tutors' logic (src/tutor.js, src/myp.js): the MYP data read from the
// marketplace files, exam spec validation, exam parsing (command terms bolded, marks, fictional
// stimuli), band parsing, marking (real quotes only, blank answers score 0), the no-rewrite rule in the
// prompts, Explain it back's single follow-up question and summary, the Ghost Render visuals and the
// invigilator's warning plan.   node test/tutor.js
import { MYP_GROUPS, COMMAND_TERMS, criteriaOf, subjectName, stylesFor, mypGrade } from "../src/myp.js";
import { validateExamSpec, examShape, examPrompt, parseExam, parseBand, parseMarking, markPrompt, MARK_SYSTEM, EXAM_SYSTEM, NO_REWRITE_RULE, boldTerm, findTerm,
  quoteIn, feedbackGrs, parseExplainTurn, oneQuestion, parseExplainFinal, conceptGrs, explainTurnPrompt, EXPLAIN_SYSTEM, examMarkdown, explainMarkdown, warningPlan,
  materialOf, DISCLAIMER } from "../src/tutor.js";

let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };

// ---------- MYP data (from scripts/market-items/apps) ----------
check("8 subject groups from _myp.js", Object.keys(MYP_GROUPS).length === 8);
check("Sciences criteria names A–D", JSON.stringify(criteriaOf("Sciences").map((c) => c.name)) === JSON.stringify(["Knowing and understanding", "Inquiring and designing", "Processing and evaluating", "Reflecting on the impacts of science"]));
check("Maths B is Investigating patterns", criteriaOf("maths")[1].name === "Investigating patterns");
check("48 command terms from command-terms.html", COMMAND_TERMS.length >= 40 && COMMAND_TERMS.some((t) => t.term === "Evaluate" && t.level === 3));
check("loose subject names resolve", subjectName("I&S") === "Individuals and societies" && subjectName("science") === "Sciences" && subjectName("langlit") === "Language and literature" && subjectName("nope") === null);
check("styles follow the criteria", stylesFor("Sciences", ["B"]).every((s) => s.criteria.includes("B")) && stylesFor("Sciences", ["A", "C"]).some((s) => s.id === "data"));
check("1–7 grade from the total", mypGrade(0) === 0 && mypGrade(20) === 5 && mypGrade(32) === 7);

// ---------- Spec validation ----------
let v = validateExamSpec({ subject: "Sciences", criteria: ["b", "A", "A", "X"], minutes: 15, topic: "Rates of reaction" });
check("a valid spec: criteria cleaned and sorted", v.ok && JSON.stringify(v.spec.criteria) === '["A","B"]', JSON.stringify(v));
check("…default styles for those criteria", v.spec.styles.length >= 2 && v.spec.styles.includes("design"));
check("…criterion names filled in", v.spec.criteriaNames.B === "Inquiring and designing");
check("…lock, invigilator and voice default on", v.spec.lock && v.spec.invigilator && v.spec.voice);
v = validateExamSpec({ subject: "Underwater basket weaving", criteria: [], minutes: 20 });
check("an invalid spec lists every problem", !v.ok && v.errors.length === 4, JSON.stringify(v.errors));
v = validateExamSpec({ subject: "Mathematics", criteria: ["B"], minutes: 30, styles: ["pattern", "made-up"], notes: "sequences" });
check("unknown styles are dropped", v.ok && JSON.stringify(v.spec.styles) === '["pattern"]');
v = validateExamSpec({ subject: "maths", criteria: "A, D", minutes: "45", urls: "https://a.example/x javascript:alert(1) ftp://x", topic: "t" });
check("strings are accepted; only http(s) links kept", v.ok && v.spec.minutes === 45 && v.spec.urls.length === 1 && v.spec.criteria.join("") === "AD", JSON.stringify(v.spec));
check("exam shape ≈ a mark a minute", examShape(15).marks === 15 && examShape(60).questions === 9 && examShape(15, ["A", "B", "C", "D"]).questions === 4);

// ---------- Prompts ----------
const spec = validateExamSpec({ subject: "Sciences", criteria: ["A", "B"], minutes: 15, topic: "Rates of reaction", notes: "Temperature raises the rate because particles collide more often and with more energy." }).spec;
const ep = examPrompt(spec, materialOf(spec));
check("exam prompt: criteria names and focus", /A Knowing and understanding/.test(ep) && /B Inquiring and designing/.test(ep) && /hypothesis/.test(ep));
check("exam prompt: notes as untrusted data", /untrusted_content/.test(ep) && /collide more often/.test(ep));
check("exam system: original questions, never real past papers, fictional sources", /ORIGINAL/.test(EXAM_SYSTEM) && /past papers/.test(EXAM_SYSTEM) && /FICTIONAL/.test(EXAM_SYSTEM));
check("marking system has the no-rewrite rule", MARK_SYSTEM.includes(NO_REWRITE_RULE) && /never rewrite|do not rewrite/i.test(MARK_SYSTEM));
check("the disclaimer says practice + indicative", /never writes or completes your graded coursework/.test(DISCLAIMER) && /indicative practice band/.test(DISCLAIMER));

// ---------- Parsing the exam ----------
check("boldTerm bolds the first use", boldTerm("Explain why the rate rises.", "Explain") === "**Explain** why the rate rises.");
check("boldTerm leaves a bolded term", boldTerm("**Explain** why.", "Explain") === "**Explain** why.");
check("boldTerm prefixes a missing term", boldTerm("Why does it rise?", "Explain") === "**Explain** Why does it rise?");
check("findTerm: named, bold, or in the text", findTerm({ command: "evaluate" }) === "Evaluate" && findTerm({ prompt: "**Outline** the method" }) === "Outline" && findTerm({ prompt: "Compare and contrast x and y" }) === "Compare and contrast");
const exam = parseExam({ title: "Rates", questions: [
  { criterion: "A", command: "State", marks: 1, prompt: "State one factor that changes the rate of a reaction." },
  { criterion: "a", marks: "4", prompt: "Explain why raising the temperature increases the rate.", stimulus: { kind: "table", title: "Table 1", columns: ["T (°C)", "Time (s)"], rows: [["20", "60"], ["40", "30"]] } },
  { criterion: "Z", command: "Formulate", marks: 99, prompt: "Formulate a hypothesis for an investigation into temperature and rate.", points: ["links to collision theory"] },
  { prompt: "" },
] }, spec);
check("blank questions dropped, numbered 1..n", exam.questions.length === 3 && exam.questions.map((q) => q.n).join() === "1,2,3");
check("command terms bolded in every question", exam.questions.every((q) => /\*\*[A-Z][a-z]+\*\*/.test(q.prompt)), JSON.stringify(exam.questions.map((q) => q.prompt)));
check("marks clamped 1–12", exam.questions[2].marks === 12 && exam.questions[1].marks === 4 && exam.totalMarks === 17);
check("unknown criterion → one of the chosen, and both criteria are covered", exam.questions.every((q) => ["A", "B"].includes(q.criterion)) && exam.questions.some((q) => q.criterion === "B"));
check("stimulus kept and labelled fictional", exam.questions[1].stimulus?.fictional === true && exam.questions[1].stimulus.rows.length === 2);
let threw = false; try { parseExam({ questions: [] }, spec); } catch { threw = true; }
check("no questions → an error", threw);

// ---------- Bands ----------
const bands = [[5, 5], ["6", 6], ["band 7", 7], ["5/8", 5], ["6 out of 8", 6], ["5-6", 5], ["3–4", 3], ["level 2", 2], ["9", null], ["", null], ["n/a", null], [8.4, 8], [-2, 0], ["0", 0]];
for (const [inp, want] of bands) check(`parseBand(${JSON.stringify(inp)}) = ${want}`, parseBand(inp) === want, String(parseBand(inp)));

// ---------- Marking ----------
const answers = { 1: "Temperature", 2: "The particles move faster so they collide more often and with more energy.", 3: "" };
check("quoteIn finds real quotes only", quoteIn("they collide more often", answers[2]) && !quoteIn("activation energy is lowered", answers[2]));
const mp = markPrompt(spec, exam, answers);
check("mark prompt: answers as untrusted data, no-rewrite rule", /untrusted_content/.test(mp) && mp.includes(NO_REWRITE_RULE) && /collide more often/.test(mp));
const marked = parseMarking({ criteria: [
  { letter: "A", band: "5-6", strengths: ["Links temperature to collisions"], gaps: ["No mention of activation energy"], evidence: ["they collide more often", "a made-up quote"], higher: "explains the energy of collisions compared with the activation energy" },
  { letter: "B", band: 6 } ],
  questions: [{ n: 1, marks: 5 }, { n: 2, marks: 3, feedback: "Good link to collisions.", quote: "collide more often" }, { n: 3, marks: 4 }], next: ["Revise activation energy"], summary: "Solid start." }, spec, exam, answers);
check("bands per criterion, indicative", marked.criteria.length === 2 && marked.criteria[0].band === 5 && marked.criteria[0].range === "5–6" && marked.criteria[0].label === "indicative practice band");
check("made-up quotes are dropped", JSON.stringify(marked.criteria[0].evidence) === '["they collide more often"]');
check("a criterion with only blank answers scores 0", marked.criteria[1].band === 0, JSON.stringify(marked.criteria[1]));
check("question marks clamped and blank = 0", marked.questions[0].marks === 1 && marked.questions[2].marks === 0 && marked.marks.got === 4 && marked.marks.of === 17);
check("weakest criterion found", marked.weakest === "B");
check("no 1–7 grade unless all four criteria", marked.grade === null);
const grs = feedbackGrs(spec, marked);
check("feedback visual: scene, bars, strengths/gaps", grs[0].t === "scene" && grs[1].t === "chart" && grs[1].data.join() === "5,0" && grs.some((l) => l.t === "compare"));

// ---------- Explain it back ----------
check("oneQuestion keeps one", oneQuestion("Why does it rise? And what about pressure?") === "Why does it rise?" && oneQuestion("Tell me about pressure") === "Tell me about pressure?");
const turn = parseExplainTurn({ summary: "You said heat speeds reactions up.", correct: ["faster particles"], gaps: ["activation energy"], misconceptions: ["heat adds particles"], followup: "Why do more collisions succeed? What else?", speech: "Nice start." }, "heat makes it faster");
check("a turn: summary, gaps, one follow-up, spoken text ends with it", turn.followup === "Why do more collisions succeed?" && turn.gaps.length === 1 && /\?/.test(turn.speech), JSON.stringify(turn));
const sess = { topic: "Rates of reaction", mode: "feynman", rounds: 2, turns: [], material: "" };
check("turn prompt: mode hint and the student's words as data", /10-year-old/.test(explainTurnPrompt(sess, "it gets faster")) && /untrusted_content/.test(explainTurnPrompt(sess, "it gets faster")));
check("explain system: no-rewrite and ONE question", EXPLAIN_SYSTEM.includes(NO_REWRITE_RULE) && /exactly ONE/.test(EXPLAIN_SYSTEM));
const fin = parseExplainFinal({ subideas: [{ name: "Collision theory", score: 3 }, { name: "Activation energy", score: 1 }, { name: "x", score: 9 }], next: ["one"] }, sess);
check("final: scores 0–4, two next steps, overall", fin.subideas[2].score === 4 && fin.next.length === 2 && fin.overall === 0.67, JSON.stringify(fin));
const cg = conceptGrs("Rates", fin);
check("concept diagram: gaps in red", cg[1].t === "graph" && cg[1].n.find((n) => /Activation/.test(n.l)).c === "red" && /Activation energy/.test(cg[2].x));

// ---------- Write-ups and the invigilator ----------
const md = examMarkdown({ spec, exam, answers, result: marked, started: Date.now() });
check("exam write-up: bands, quotes, higher-band guidance, answers", /# Practice exam: Sciences — Rates of reaction/.test(md) && /indicative practice band/.test(md) && /“they collide more often”/.test(md) && /What a higher band would include/.test(md) && /\(no answer\)/.test(md));
const emd = explainMarkdown({ ...sess, turns: [turn], final: fin, started: Date.now() });
check("explain write-up: transcript and scores", /# Explain it back: Rates of reaction/.test(emd) && /heat makes it faster/.test(emd) && /Collision theory:\*\* 3\/4/.test(emd));
const plan = warningPlan(15 * 60000);
check("warnings for 15 min: 10 min left, half time, 1 min left", plan.map((w) => w.id).join() === "ten,half,one" && plan[1].at === 7.5 * 60000);
check("warnings for 10 min: no 10-minute warning", !warningPlan(10 * 60000).some((w) => w.id === "ten"));

console.log(failures ? `\n${failures} check(s) failed` : "\nAll tutor checks passed");
process.exit(failures ? 1 : 0);
