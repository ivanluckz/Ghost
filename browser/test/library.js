// Unit tests for the Library store (electron/library.js): saving each kind, search, filters, export.
//   node test/library.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { Library, normalize, exportItem, formatsFor, toMarkdown, toCsv } from "../electron/library.js";
import { parseCsv } from "../electron/csv.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const throws = (fn) => { try { fn(); return false; } catch { return true; } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-lib-"));
try {
  const lib = new Library(dir);
  const events = [];
  lib.on("change", (e) => events.push(e.type));

  // ---------- Kinds ----------
  const table = lib.add({ title: "Lisbon hotels", rows: [{ Hotel: "Casa Azul", Price: 120, Pool: "rooftop" }, { Hotel: "Mar Hotel", Price: 95 }],
    source: { kind: "chat", id: "c1", title: "Trip" }, sites: ["https://www.booking.com/x"], tags: ["Travel", "#lisbon"] });
  check("rows as objects make a table", table.kind === "table" && table.columns.join() === "Hotel,Price,Pool" && table.rows[1].join() === "Mar Hotel,95,", JSON.stringify(table));
  check("sites become hosts, tags are tidied", table.sites[0] === "booking.com" && table.tags.join() === "travel,lisbon", JSON.stringify([table.sites, table.tags]));
  const report = lib.add({ kind: "summary", content: "## Flights to Lisbon\n\nCheapest is **TAP** on Friday.", source: { kind: "job", id: "j1" } });
  check("summary is a report, titled from its first line", report.kind === "report" && report.title === "Flights to Lisbon", JSON.stringify(report));
  const list = lib.add({ title: "Packing", content: "- passport\n- charger\n- sunscreen" });
  check("inferred kind stays report unless asked", list.kind === "report");
  const list2 = lib.add({ kind: "list", title: "Packing list", content: "- passport\n- charger\n2. sunscreen", tags: "trip, packing" });
  check("a list from markdown lines", list2.items.join("|") === "passport|charger|sunscreen" && list2.tags.join() === "trip,packing", JSON.stringify(list2));
  const links = lib.add({ links: ["https://a.example/1", { url: "https://b.example/2", title: "B", note: "good" }, "not a url"], source: "research" });
  check("links collect urls and their sites", links.kind === "links" && links.links.length === 2 && links.sites.join() === "a.example,b.example" && links.source.kind === "research", JSON.stringify(links));
  const code = lib.add({ kind: "snippet", language: "Python", content: "print('hi')" });
  check("snippet is code", code.kind === "code" && code.language === "python");
  const file = lib.add({ kind: "file", file: { path: path.join(dir, "statement.pdf"), url: "https://bank.example/s.pdf", size: 1234 }, source: { kind: "job", id: "j2" } });
  check("a file is titled by its name", file.kind === "file" && file.title === "statement.pdf" && file.sites[0] === "bank.example");
  check("an empty item is refused", throws(() => lib.add({})) && throws(() => lib.add({ kind: "table", rows: [] })) && throws(() => lib.add({ kind: "links", content: "no urls" })));
  check("change events fire", events.filter((e) => e === "add").length === 7, events.join());

  // ---------- Search and filters ----------
  check("newest first", lib.list()[0].id === file.id);
  check("full-text search finds table cells", lib.list("rooftop")[0]?.id === table.id);
  check("…and words in reports", lib.list({ q: "tap friday" }).map((x) => x.id).join() === report.id);
  check("…with word prefixes", lib.list("hote").some((x) => x.id === table.id));
  check("…every word must match", lib.list("rooftop sunscreen").length === 0);
  check("filter by kind", lib.list({ kind: "table" }).length === 1 && lib.list({ kind: "list" }).length === 1);
  check("filter by tag", lib.list({ tag: "travel" }).map((x) => x.id).join() === table.id);
  check("filter by source kind and id", lib.list({ source: "job" }).length === 2 && lib.list({ source: "c1" })[0]?.id === table.id);
  check("filter by site", lib.list({ site: "https://booking.com/" })[0]?.id === table.id);
  lib.pin(table.id);
  check("pinned items come first", lib.list()[0].id === table.id && lib.list({ pinned: true }).length === 1);
  const f = lib.facets();
  check("facets count kinds, tags and sources", f.kinds.find(([k]) => k === "report")[1] === 2 && f.tags.some(([t]) => t === "lisbon") && f.sources.find(([s]) => s === "job")[1] === 2, JSON.stringify(f));
  lib.update(report.id, { title: "Flights", tags: ["air"] });
  check("update changes title and tags", lib.get(report.id).title === "Flights" && lib.list({ tag: "air" }).length === 1);
  check("remove deletes", lib.remove(code.id) && !lib.get(code.id) && !lib.remove(code.id));

  // ---------- Persistence ----------
  const again = new Library(dir);
  check("items survive a restart", again.items.length === lib.items.length && again.get(table.id)?.pinned === true);

  // ---------- Export ----------
  check("tables offer CSV and Excel", formatsFor(table).join() === "csv,xlsx,md,json" && formatsFor(report).join() === "md,json");
  const csv = exportItem(table, "csv");
  const parsed = parseCsv(csv.data.replace(/^﻿/, ""));
  check("CSV round-trips", csv.name === "Lisbon hotels.csv" && parsed[0].join() === "Hotel,Price,Pool" && parsed[1].join() === "Casa Azul,120,rooftop", JSON.stringify(parsed));
  check("CSV quotes commas and quotes", toCsv([["a,b", 'say "hi"']]) === '"a,b","say ""hi"""\r\n');
  const md = exportItem(table, "md").data;
  check("Markdown export is a table", /\| Hotel \| Price \| Pool \|\n\| --- \| --- \| --- \|\n\| Casa Azul \| 120 \| rooftop \|/.test(md), md);
  check("JSON export has the rows", JSON.parse(exportItem(table, "json").data).rows.length === 2);
  check("code exports with its extension", exportItem(normalize({ kind: "code", language: "javascript", content: "x", title: "a/b" }), "code").name === "a b.js");
  check("links as Markdown", toMarkdown(links).includes("- [B](https://b.example/2) — good"));
  const x = exportItem(table, "xlsx").data;
  // Read the zip back: the sheet has the cells, numbers as numbers.
  const entries = {};
  for (let at = 0; x.readUInt32LE(at) === 0x04034b50;) {
    const size = x.readUInt32LE(at + 18), nameLen = x.readUInt16LE(at + 26), name = x.toString("utf8", at + 30, at + 30 + nameLen);
    entries[name] = zlib.inflateRawSync(x.subarray(at + 30 + nameLen, at + 30 + nameLen + size)).toString("utf8");
    at += 30 + nameLen + size;
  }
  const sheet = entries["xl/worksheets/sheet1.xml"] ?? "";
  check("Excel export is a workbook", Buffer.isBuffer(x) && x.readUInt32LE(0) === 0x04034b50 && !!entries["[Content_Types].xml"] && !!entries["xl/workbook.xml"], Object.keys(entries).join());
  check("…with the cells (numbers as numbers)", /<t xml:space="preserve">Casa Azul<\/t>/.test(sheet) && /<c r="B2"><v>120<\/v><\/c>/.test(sheet), sheet.slice(0, 600));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failure(s)` : "\nAll library checks passed");
process.exit(failures ? 1 : 0);
