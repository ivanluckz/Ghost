// Unit tests for Show me's kept scenes (electron/showme-history.js): the capped history, the Library
// round trip of a "scene" item (electron/library.js), and the 10-minute answer cache's key and expiry.
//   node test/showme-history.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SceneHistory, cacheKey, sceneItem, sceneFromItem, MAX_HISTORY, CACHE_MS } from "../electron/showme-history.js";
import { Library, normalize, toMarkdown, formatsFor, exportItem } from "../electron/library.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

const GRS = [
  { t: "scene", title: "Photosynthesis", speech: "Plants turn light into sugar." },
  { t: "graph", layout: "lr", n: ["sun:Sunlight", "leaf:Leaf", "glu:Glucose"], e: ["sun>leaf", "leaf>glu"] },
].map((x) => JSON.stringify(x)).join("\n");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-smh-"));
try {
  // ---------- The history ----------
  let clock = 1_000_000;
  const h = new SceneHistory(dir, { now: () => clock });
  check("the default cap is 100", MAX_HISTORY === 100 && h.max === 100);
  check("nothing without GRS", h.add({ question: "empty", grs: "   " }) === null && h.items.length === 0);
  for (let i = 0; i < 130; i++) { clock += 1000; h.add({ question: `q${i}`, grs: GRS, title: "Photosynthesis" }); }
  check("the history keeps the newest 100", h.items.length === 100 && h.list()[0].question === "q129" && h.list().at(-1).question === "q30", JSON.stringify([h.items.length, h.list()[0]?.question, h.list().at(-1)?.question]));
  const file = path.join(dir, "showme-history.json");
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  check("it's kept in showme-history.json, capped there too", onDisk.length === 100 && onDisk[0].grs === GRS);
  const again = new SceneHistory(dir);
  check("…and read back on the next start", again.items.length === 100 && again.get(h.list()[5].id)?.question === h.list()[5].question);
  const small = new SceneHistory(null, { max: 3 });
  for (let i = 0; i < 5; i++) small.add({ question: `s${i}`, grs: GRS });
  check("a smaller cap works the same (and no file without a folder)", small.items.map((x) => x.question).join() === "s4,s3,s2");
  const re = h.add({ id: h.list()[50].id, question: "re-added", grs: GRS });
  check("adding an id again moves it to the top, no duplicate", h.items.length === 100 && h.list()[0].id === re.id && h.items.filter((x) => x.id === re.id).length === 1);
  check("the raw GRS is kept as it came (capped at 60 kB)", h.add({ question: "big", grs: "x".repeat(70_000) }).grs.length === 60_000);
  check("remove", h.remove(re.id) && !h.get(re.id) && !h.remove("nope"));
  const noted = h.note(h.list()[0].id, "quiz", { correct: true });
  check("a quiz result is noted on the scene", noted?.quiz?.length === 1 && h.note("nope", "quiz", {}) === null);
  fs.writeFileSync(file, "{not json");
  check("a broken file starts an empty history", new SceneHistory(dir).items.length === 0);

  // ---------- The cache key and expiry ----------
  const page = { url: "https://example.com/a#top", title: "Plants", selection: "" };
  const k1 = cacheKey({ question: "How does this work?", page, model: "ollama|auto|m1" });
  check("same question (spacing and case aside), page and model → same key",
    k1 === cacheKey({ question: "  how does THIS   work? ", page: { ...page, url: "https://example.com/a" }, model: "ollama|auto|m1" }));
  check("another question → another key", k1 !== cacheKey({ question: "What is this?", page, model: "ollama|auto|m1" }));
  check("another page → another key", k1 !== cacheKey({ question: "How does this work?", page: { ...page, url: "https://example.com/b" }, model: "ollama|auto|m1" }));
  check("another selection → another key", k1 !== cacheKey({ question: "How does this work?", page: { ...page, selection: "chlorophyll" }, model: "ollama|auto|m1" }));
  check("another model → another key", k1 !== cacheKey({ question: "How does this work?", page, model: "ollama|auto|m2" }));
  check("no page context still makes a key", /^[0-9a-f]{32}$/.test(cacheKey({ question: "x" })));
  const c = new SceneHistory(null, { now: () => clock });
  const e1 = c.add({ question: "How does this work?", grs: GRS, key: k1 });
  check("a hit within 10 minutes", CACHE_MS === 600_000 && c.cached(k1, clock + 60_000)?.id === e1.id && c.cached(k1, clock + CACHE_MS - 1)?.id === e1.id);
  check("no hit after 10 minutes", c.cached(k1, clock + CACHE_MS) === null && c.cached(k1, clock + CACHE_MS + 5000) === null);
  check("no hit for another key, or an empty one", c.cached("other", clock) === null && c.cached("", clock) === null);
  c.add({ question: "follow-up", grs: GRS, key: "" });
  check("follow-ups (no key) never match", c.cached("", clock) === null);
  clock += 2000;
  const e2 = c.add({ question: "How does this work?", grs: GRS + "\n" + JSON.stringify({ t: "callout", x: "newer" }), key: k1 });
  check("the newest scene for a key wins", c.cached(k1, clock + 1000)?.id === e2.id);

  // ---------- The Library round trip ----------
  const lib = new Library(dir);
  const entry = h.list()[1];
  const item = lib.add(sceneItem(entry));
  check("a scene saves as a Library item of kind scene", item.kind === "scene" && item.grs === GRS && item.question === entry.question && item.title === "Photosynthesis" && item.source.kind === "showme" && item.source.id === entry.id, JSON.stringify(item).slice(0, 400));
  const back = new Library(dir).get(item.id);
  const sc = sceneFromItem(back);
  check("…and comes back from library.json as the same GRS and question (reopens with no model call)", sc?.grs === GRS && sc.question === entry.question, JSON.stringify(sc));
  check("it's found by its question in a search", lib.list(entry.question).some((x) => x.id === item.id));
  check("Markdown export carries the GRS lines", toMarkdown(back).includes("```grs") && toMarkdown(back).includes('"t":"graph"'));
  check("exports as Markdown or JSON", formatsFor(back).join() === "md,json" && JSON.parse(exportItem(back, "json").data).grs === GRS);
  check("the kind is inferred from grs", normalize({ grs: GRS, question: "q" }).kind === "scene");
  check("a scene item needs its GRS", throws(() => normalize({ kind: "scene", question: "q" })));
  check("other items don't reopen as scenes", sceneFromItem(lib.add({ kind: "report", content: "hi" })) === null && sceneFromItem(null) === null);
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll Show me history checks passed");
process.exit(failures ? 1 : 0);
