// Unit tests for the process-journal autopilot's pure part (src/project-journal.js): APA 7 and MLA 9
// citations from fixtures, names, dates, searches, allow-list matching, research sessions, day and
// week grouping, prompts (questions only) and the export (logged evidence vs the student's writing).
//   node test/project.js
import { cite, parseName, parseDate, searchOf, hostAllowed, researchSessions, groupDays, groupWeeks, promptsFor, isQuestion,
  toMarkdown, toHtml, weekStats, nudgeLine, sourcesOf, CRITERIA, ATL, GLOBAL_CONTEXTS } from "../src/project-journal.js";

let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900)}`); } };
const eq = (label, got, want) => check(label, got === want, `got:  ${got}\n   want: ${want}`);
const at = (y, m, d, h = 10, min = 0) => new Date(y, m - 1, d, h, min).getTime();

// ---------- PP data ----------
check("criteria A/B/C as in the guide", CRITERIA.A.title === "Planning" && CRITERIA.B.title === "Applying skills" && CRITERIA.C.title === "Reflecting");
check("five ATL categories", Object.keys(ATL).join() === "communication,social,self-management,research,thinking");
check("six global contexts", GLOBAL_CONTEXTS.length === 6);

// ---------- Citations: fixtures ----------
const F = [
  { name: "one author, full date",
    s: { url: "https://www.bbc.com/news/science-123", title: "Why bees matter", site: "BBC News", authors: ["Jane Q. Doe"], published: "2024-03-05T10:00:00Z", accessed: at(2026, 10, 20) },
    apa: "Doe, J. Q. (2024, March 5). *Why bees matter*. BBC News. Retrieved October 20, 2026, from https://www.bbc.com/news/science-123",
    mla: 'Doe, Jane Q. "Why bees matter." *BBC News*, 5 Mar. 2024, www.bbc.com/news/science-123. Accessed 20 Oct. 2026.' },
  { name: "group author that is also the site",
    s: { url: "https://www.who.int/news-room/fact-sheets/detail/malaria", title: "Malaria", site: "World Health Organization", authors: ["World Health Organization"], published: "2023-12-04", accessed: at(2026, 9, 3) },
    apa: "World Health Organization. (2023, December 4). *Malaria*. Retrieved September 3, 2026, from https://www.who.int/news-room/fact-sheets/detail/malaria",
    mla: '"Malaria." *World Health Organization*, 4 Dec. 2023, www.who.int/news-room/fact-sheets/detail/malaria. Accessed 3 Sept. 2026.' },
  { name: "two authors, year and month",
    s: { url: "https://example.org/hives", title: "How do hives work?", site: "Bee Lab", authors: ["Smith, John", "Lee Wong"], published: "2022-06", accessed: at(2026, 5, 7) },
    apa: "Smith, J., & Wong, L. (2022, June). *How do hives work?* Bee Lab. Retrieved May 7, 2026, from https://example.org/hives",
    mla: 'Smith, John, and Lee Wong. "How do hives work?" *Bee Lab*, June 2022, example.org/hives. Accessed 7 May 2026.' },
  { name: "three authors with particles, no date",
    s: { url: "https://example.org/a", title: "Pollinators in cities", site: "Urban Ecology", authors: ["Ana María de la Cruz", "John Smith", "Lee Wong"], accessed: at(2026, 9, 3) },
    apa: "de la Cruz, A. M., Smith, J., & Wong, L. (n.d.). *Pollinators in cities*. Urban Ecology. Retrieved September 3, 2026, from https://example.org/a",
    mla: 'de la Cruz, Ana María, et al. "Pollinators in cities." *Urban Ecology*, example.org/a. Accessed 3 Sept. 2026.' },
  { name: "no author: the title goes first",
    s: { url: "https://example.org/b", title: "Bee facts", site: "Example", authors: [], published: "2021", accessed: at(2026, 5, 7) },
    apa: "*Bee facts*. (2021). Example. Retrieved May 7, 2026, from https://example.org/b",
    mla: '"Bee facts." *Example*, 2021, example.org/b. Accessed 7 May 2026.' },
  { name: "hyphenated first name and a suffix",
    s: { url: "https://example.org/c", title: "Dreams", site: "Speeches", authors: ["Martin Luther King Jr.", "Jean-Paul Sartre"], published: "1963-08-28", accessed: at(2026, 1, 15) },
    apa: "King, M. L., Jr., & Sartre, J.-P. (1963, August 28). *Dreams*. Speeches. Retrieved January 15, 2026, from https://example.org/c",
    mla: 'King, Martin Luther, Jr., and Jean-Paul Sartre. "Dreams." *Speeches*, 28 Aug. 1963, example.org/c. Accessed 15 Jan. 2026.' },
];
for (const f of F) { eq(`APA 7: ${f.name}`, cite(f.s, "apa", "md"), f.apa); eq(`MLA 9: ${f.name}`, cite(f.s, "mla", "md"), f.mla); }
eq("plain text has no markup", cite(F[0].s, "apa"), "Doe, J. Q. (2024, March 5). Why bees matter. BBC News. Retrieved October 20, 2026, from https://www.bbc.com/news/science-123");
check("HTML escapes and italicises", cite({ ...F[0].s, title: "<b>Bees</b> & me" }, "apa", "html").includes("<i>&lt;b&gt;Bees&lt;/b&gt; &amp; me</i>"));
check("APA: three to twenty authors, & before the last", cite({ ...F[4].s, authors: ["Ann Bee", "Cat Dee", "Eve Fox"] }, "apa").startsWith("Bee, A., Dee, C., & Fox, E. (2021)."));
check("APA: 21+ authors, first 19 … last", /^([A-S], A\., ){19}\. \. \. Z, A\. \(2021\)/.test(cite({ ...F[4].s, authors: "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => `Ann ${c}`) }, "apa")));

// ---------- Names and dates ----------
check("an organisation stays whole", parseName("National Geographic Society").org === "National Geographic Society");
check("{braces} force an organisation", parseName("{Bee Friends}").org === "Bee Friends");
check("Last, First", parseName("Doe, Jane").last === "Doe" && parseName("Doe, Jane").given.join() === "Jane");
check("dates: ISO, month, year, words", JSON.stringify([parseDate("2024-03-05"), parseDate("2024-03"), parseDate("2024"), parseDate("March 5, 2024")])
  === JSON.stringify([{ y: 2024, m: 3, d: 5 }, { y: 2024, m: 3 }, { y: 2024 }, { y: 2024, m: 3, d: 5 }]));
check("a bad date is null", parseDate("soon") === null && parseDate("") === null);

// ---------- Searches and the allow-list ----------
check("Google search", searchOf("https://www.google.com/search?q=bee+decline&oq=x")?.q === "bee decline");
check("Scholar search", searchOf("https://scholar.google.com/scholar?q=pollinators")?.engine === "Google Scholar");
check("a site's own /search?q=", searchOf("http://127.0.0.1:5000/search?q=hive")?.q === "hive");
check("a normal page isn't a search", searchOf("https://example.org/article?id=3") === null);
check("allowed: domain and subdomain", hostAllowed("en.wikipedia.org", ["wikipedia.org"]) && hostAllowed("wikipedia.org", ["wikipedia.org"]));
check("not allowed: look-alike", !hostAllowed("notwikipedia.org", ["wikipedia.org"]) && !hostAllowed("wikipedia.org.evil.com", ["wikipedia.org"]));
check("a rule with a port matches only that port", hostAllowed("127.0.0.1:5000", ["127.0.0.1:5000"]) && !hostAllowed("127.0.0.1:5001", ["127.0.0.1:5000"]));

// ---------- Sessions and grouping ----------
const ev = [
  { id: "1", t: at(2026, 10, 26, 9, 0), kind: "visit", url: "https://a.org/1", title: "A1", dur: 5 * 60_000 },
  { id: "2", t: at(2026, 10, 26, 9, 8), kind: "search", engine: "Google", q: "bees", url: "https://www.google.com/search?q=bees" },
  { id: "3", t: at(2026, 10, 26, 9, 10), kind: "visit", url: "https://a.org/2", title: "A2", dur: 12 * 60_000 },
  { id: "4", t: at(2026, 10, 26, 14, 0), kind: "visit", url: "https://a.org/3", title: "A3", dur: 60_000 }, // alone: not a session
  { id: "5", t: at(2026, 10, 28, 16, 0), kind: "visit", url: "https://a.org/1", title: "A1", dur: 15 * 60_000 }, // alone but long: a session
];
const ss = researchSessions(ev);
check("two research sessions", ss.length === 2, JSON.stringify(ss));
check("…the first spans 09:00–09:22 with 3 items and 2 sources", ss[0].events === 3 && ss[0].sources === 2 && ss[0].end === at(2026, 10, 26, 9, 22));
const days = groupDays(ev, [{ id: "n1", t: at(2026, 10, 26, 20), text: "My note" }]);
check("days newest first, with notes and active time", days.map((d) => d.key).join() === "2026-10-28,2026-10-26" && days[1].notes.length === 1 && days[1].activeMs === 18 * 60_000);
check("weeks group Monday to Sunday", groupWeeks(days).length === 1 && groupWeeks(days)[0].key === "2026-10-26");

// ---------- Prompts are questions only ----------
const pr = promptsFor({ crit: ["B"], sources: ["Why bees matter"] });
check("prompts mention the source and the criterion", pr[0].includes("“Why bees matter”") && pr.some((p) => p.includes("ATL skill")));
check("every prompt is a question", pr.every(isQuestion) && promptsFor().every(isQuestion) && promptsFor({ crit: ["A", "C"] }).every(isQuestion));

// ---------- Export ----------
const state = {
  project: { title: "Bee hotel", goal: "Learn how solitary bees nest", product: "A bee hotel for the school garden", context: "Globalization and sustainability",
    criteria: [{ id: "c1", text: "At least 5 nesting tubes used by June", met: false }], milestones: [{ id: "m1", title: "Research plan", due: "2026-11-15", done: true }] },
  events: [...ev, { id: "6", t: at(2026, 10, 26, 9, 12), kind: "highlight", url: "https://a.org/2", title: "A2", text: "Solitary bees nest in hollow stems", note: "Use bamboo?" },
    { id: "7", t: at(2026, 10, 26, 9, 15), kind: "library", title: "Bee research notes", libKind: "report" }],
  sources: { "https://a.org/1": { authors: ["Jane Doe"], published: "2024-01-02", site: "A Org" } },
  notes: [{ id: "n1", t: at(2026, 10, 26, 20), text: "Talked to my supervisor." }],
  days: { "2026-10-26": { crit: ["A"], atl: ["research"], reflection: "I learned that bees need dry tubes. My plan changes: I'll add a roof." } },
};
const md = toMarkdown(state, { style: "apa", now: at(2026, 11, 1) });
check("Markdown has the integrity note", md.includes("No part of this journal was written by an AI"));
check("…separate evidence and writing headings", md.includes("#### Logged evidence (recorded automatically)") && md.includes("#### Student's writing (my own words)"));
check("…evidence: visits with durations, the search, the highlight quote, the Library title", /Visited “A2” \(a\.org\), 12 min active/.test(md) && md.includes("Searched Google for “bees”") && md.includes("Solitary bees nest in hollow stems") && md.includes("Saved to the Library: “Bee research notes”"));
check("…the student's reflection, notes and highlight note", md.includes("I learned that bees need dry tubes") && md.includes("Talked to my supervisor.") && md.includes("Use bamboo?"));
check("…tags", md.includes("Criteria: A Planning") && md.includes("ATL skills: Research"));
check("…APA sources with retrieval dates", md.includes("- Doe, J. (2024, January 2). *A1*. A Org. Retrieved October 28, 2026, from https://a.org/1"));
check("…no prompts (questions the app suggested) in the export", !promptsFor({ crit: ["A"], sources: ["A1", "A2"] }).some((p) => md.includes(p)));
check("…oldest day first", md.indexOf("Monday 26 October 2026") < md.indexOf("Wednesday 28 October 2026"));
check("MLA export", toMarkdown(state, { style: "mla" }).includes('Doe, Jane. "A1." *A Org*, 2 Jan. 2024, a.org/1. Accessed 28 Oct. 2026.'));
check("only days with writing", !toMarkdown(state, { onlyWritten: true }).includes("Wednesday 28 October"));
const html = toHtml({ ...state, notes: [{ id: "x", t: at(2026, 10, 26, 21), text: "<script>alert(1)</script>" }] });
check("HTML export escapes the student's text", html.includes("&lt;script&gt;") && !html.includes("<script>alert"));
check("sources come only from logged visits", Object.keys(sourcesOf(state)).sort().join() === "https://a.org/1,https://a.org/2,https://a.org/3");

// ---------- The nudge ----------
const ws = weekStats(state, at(2026, 10, 29));
check("week stats: sessions and days without a reflection", ws.sessions === 2 && ws.unreflected === 1, JSON.stringify(ws));
check("the nudge is gentle", nudgeLine(ws) === "2 research sessions this week. Add a reflection when you're ready?" && !/should|must|forgot|behind|haven't/i.test(nudgeLine(ws)));

console.log(failures ? `\n${failures} failure(s)` : "\nAll process-journal checks passed");
process.exit(failures ? 1 : 0);
