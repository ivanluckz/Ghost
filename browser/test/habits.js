// Unit tests for Habit autopilot's detector (src/habits.js), on synthetic event streams:
// a weekly routine is found (with its time, order, actions and confidence), random browsing is
// ignored, and the thresholds hold (too few runs, times too far apart, a single site).
//   node test/habits.js
import { detect, patternOf, prune, isSuppressed, describePattern, inferredSteps, scheduleOf, offerLine, suggestName } from "../src/habits.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900)}`); }
};

// Local-time dates: Monday 5 Oct 2026 is the first Monday.
const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const visit = (t, url, title = "") => ({ t, kind: "visit", site: patternOf(url), url, title });
const MIN = 60_000;

// A deterministic random (so noise is the same on every run).
let seed = 42;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };

const DASH = ["https://grafana.example.com/d/abc", "https://stripe.example.com/dashboard", "https://analytics.example.com/reports", "https://docs.example.com/spreadsheets/d/1"];
function mondayRun(day, h = 9, mi = 0, { actions = false } = {}) {
  const t0 = at(2026, 10, day, h, mi);
  const ev = DASH.map((u, i) => visit(t0 + i * 3 * MIN, u, `Dash ${i}`));
  if (actions) ev.push({ t: t0 + 10 * MIN, kind: "action", site: patternOf(DASH[3]), step: { kind: "type", field: "Revenue", value: "1200" } },
    { t: t0 + 11 * MIN, kind: "action", site: patternOf(DASH[3]), step: { kind: "key", key: "Enter", field: "Revenue" } });
  return ev;
}
const NOISE = ["https://news.example.org/a", "https://video.example.net/watch", "https://shop.example.com/item", "https://wiki.example.org/wiki/x",
  "https://forum.example.com/t/1", "https://mail.example.com/inbox", "https://maps.example.com/place", "https://blog.example.io/post"];
function noise(days = 30, perDay = 4, from = at(2026, 10, 1, 0)) {
  const ev = [];
  for (let d = 0; d < days; d++) for (let k = 0; k < perDay; k++) {
    const t = from + d * 86_400_000 + Math.floor(rnd() * 15 * 60) * MIN + 7 * 3600_000; // 07:00–22:00
    ev.push(visit(t, NOISE[Math.floor(rnd() * NOISE.length)]));
  }
  return ev;
}

// ---------- patternOf ----------
check("patternOf keeps the host and a named first segment", patternOf("https://www.docs.example.com/spreadsheets/d/1abc?x=1") === "docs.example.com/spreadsheets");
check("…drops an id-like segment", patternOf("https://example.com/12345678/edit") === "example.com");
check("…keeps a port", patternOf("http://127.0.0.1:8080/dash1") === "127.0.0.1:8080/dash1");
check("…ignores non-web pages", patternOf("ghost://habits") === null && patternOf("file:///c:/x") === null);

// ---------- A weekly routine is found ----------
{
  const events = [...mondayRun(5, 9, 0), ...mondayRun(12, 9, 10), ...mondayRun(19, 8, 55), ...mondayRun(26, 9, 5, { actions: true }), ...noise()];
  const found = detect(events, { now: at(2026, 10, 27, 12) });
  const p = found.find((x) => x.kind === "weekly");
  check("weekly routine found", !!p, JSON.stringify(found.map((x) => [x.kind, x.days, x.at, x.sites.map((s) => s.site)])));
  check("…on Mondays", p?.days.join() === "1", p?.days);
  check("…at about 9:00", ["09:00", "09:05"].includes(p?.at), p?.at);
  check("…with the four sites in order", p?.sites.map((s) => s.url).join() === DASH.join(), p?.sites.map((s) => s.url));
  check("…four runs, high confidence", p?.runs === 4 && p.confidence >= 0.8 && p.offerable, `${p?.runs} ${p?.confidence}`);
  check("…with the recorded actions on the sheet", p?.actions["docs.example.com/spreadsheets"]?.length === 2, JSON.stringify(p?.actions));
  check("noise makes no other routine", found.length === 1, JSON.stringify(found.map((x) => [x.kind, x.at, x.sites.map((s) => s.site)])));
  const steps = inferredSteps(p);
  check("inferred steps open each site and repeat the actions", /^Open https:\/\/grafana/.test(steps[0]) && steps.some((l) => /Type "1200" into "Revenue"/.test(l)), steps.join("\n"));
  check("describePattern reads like a routine", /^Mondays ~09:0\d: opens 4 sites .*then 2 recorded steps$/.test(describePattern(p)), describePattern(p));
  check("offerLine", offerLine(p) === "You do this every Monday");
  check("scheduleOf is weekly on Monday at its time", JSON.stringify(scheduleOf(p)) === JSON.stringify({ every: "week", at: p.at, days: [1] }));
  check("suggestName", /^Monday routine/.test(suggestName(p)), suggestName(p));
  check("isSuppressed: never-suggest wins", isSuppressed(p, [{ id: p.id }]) && isSuppressed(p, [{ kind: "weekly", days: [1], sites: p.sites.slice(0, 3).map((s) => s.site) }])
    && !isSuppressed(p, [{ kind: "weekly", days: [3], sites: p.sites.map((s) => s.site) }]));
  // Stable ids: the same routine detected again is the same pattern.
  check("ids are stable", detect(events, { now: at(2026, 10, 28, 12) })[0]?.id === p?.id);
}

// ---------- Noise is ignored ----------
{
  seed = 7;
  const found = detect(noise(30, 8), { now: at(2026, 10, 31, 23) });
  check("random browsing makes no routines", found.length === 0, JSON.stringify(found.map((x) => [x.kind, x.at, x.runs, x.sites.map((s) => s.site)])));
}

// ---------- Thresholds ----------
{
  const two = [...mondayRun(5), ...mondayRun(12)];
  check("two runs aren't a routine", detect(two, { now: at(2026, 10, 13, 12) }).length === 0);
  check("…unless minRuns is 2", detect(two, { now: at(2026, 10, 13, 12), minRuns: 2 }).length === 1);
  const scattered = [...mondayRun(5, 9), ...mondayRun(12, 13), ...mondayRun(19, 18)];
  check("the same sites at very different times aren't a routine", detect(scattered, { now: at(2026, 10, 20, 12) }).length === 0);
  const single = [5, 12, 19, 26].map((d) => visit(at(2026, 10, d, 9), DASH[0]));
  check("one site with no actions isn't a routine", detect(single, { now: at(2026, 10, 27, 12) }).length === 0);
  const singleActs = [5, 12, 19, 26].flatMap((d) => [visit(at(2026, 10, d, 9), DASH[3]),
    { t: at(2026, 10, d, 9, 2), kind: "action", site: patternOf(DASH[3]), step: { kind: "click", role: "button", name: "Refresh" } }]);
  check("…but one site with recorded actions is", detect(singleActs, { now: at(2026, 10, 27, 12) }).length === 1);
  // Missed weeks lower the confidence: 3 runs over 5 Mondays.
  const sparse = [...mondayRun(5), ...mondayRun(19), ...mondayRun(26)];
  const sp = detect(sparse, { now: at(2026, 11, 2, 12) })[0];
  check("missed weeks lower the confidence", sp && sp.opportunities === 5 && sp.confidence <= 0.6, `${sp?.confidence} ${sp?.opportunities}`);
  check("…below a stricter offer bar", detect(sparse, { now: at(2026, 11, 2, 12), minConfidence: 0.7 })[0]?.offerable === false);
  // Old events fall out with the 30-day retention.
  const old = [...mondayRun(5), ...mondayRun(12), ...mondayRun(19)];
  check("prune drops events older than 30 days", prune(old, at(2026, 11, 14, 12)).length === DASH.length);
  check("…so an old routine isn't found", detect(old, { now: at(2026, 11, 25, 12) }).length === 0);
}

// ---------- Every weekday ----------
{
  const ev = [];
  for (const d of [5, 6, 7, 8, 9, 12, 13]) ev.push(visit(at(2026, 10, d, 8, 30), "https://mail.work.example/inbox"), visit(at(2026, 10, d, 8, 33), "https://jira.example.com/board"));
  const found = detect(ev, { now: at(2026, 10, 13, 12) });
  check("a routine on every weekday is one 'weekdays' pattern", found.length === 1 && found[0].kind === "weekdays" && found[0].at === "08:30",
    JSON.stringify(found.map((x) => [x.kind, x.days, x.at])));
  check("…scheduled Monday to Friday", JSON.stringify(scheduleOf(found[0]).days) === "[1,2,3,4,5]");
}

console.log(failures ? `\n${failures} failure(s)` : "\nAll habit detector checks passed");
process.exit(failures ? 1 : 0);
