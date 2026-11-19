import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { randomUUID } from "node:crypto";
import { tokens } from "./history-index.js";
import { readJson, writeJsonAtomic } from "./json-file.js";

// The Library: everything Ghost-Prime's agents made, in one place (ghost://library). Tables the
// agent pulled from pages, reports and summaries, files it downloaded, lists, code, link
// collections. Items come from the agent's save_to_library tool, from finished background tasks,
// from files downloaded during a run, and from "Save to library" on a sidebar reply. Plain Node
// (no Electron), so tests run it directly; the page and the wiring are in library-ui.js.
//
// For other modules (main.js passes the instance around as `library`):
//   library.add(item) → the saved item. Only `content` or `rows` (or items/links/file) is needed:
//     { kind: "table" | "report" | "file" | "list" | "code" | "links"   (inferred when left out)
//       title, content (markdown, or the code), columns, rows (arrays, or objects keyed by column),
//       items (list), links ([{ url, title, note }] or urls), language (code), file ({ path, name, url, size }),
//       source ({ kind: "chat" | "job" | "schedule" | "companion" | "research" | "user", id, title }),
//       sites (["example.com"]), tags, pinned }
//   library.list(query) → items, newest first with pinned ones on top. query: a search string, or
//     { q, kind, tag, source (a kind or an id), site, pinned, limit }
//   library.on("change", ({ type: "add" | "update" | "remove", item }) => …)

export const KINDS = { table: "Table", report: "Report", list: "List", code: "Code", links: "Links", file: "File", scene: "Scene" }; // scene: a Show me visual (GRS lines + its question) that reopens with no model call (electron/showme-history.js)
const ALIAS = { data: "table", csv: "table", spreadsheet: "table", summary: "report", markdown: "report", note: "report", research: "report",
  text: "report", snippet: "code", link: "links", bookmarks: "links", collection: "links", download: "file" };

const MAX_ITEMS = 2000;
const MAX_CONTENT = 400_000;
const MAX_ROWS = 10_000;
const MAX_COLS = 100;

const str = (v, n) => String(v ?? "").slice(0, n);
const cell = (v) => (v == null ? "" : typeof v === "number" || typeof v === "boolean" ? v : typeof v === "object" ? JSON.stringify(v) : String(v).slice(0, 5000));
export const hostOf = (u) => { try { return new URL(/^[a-z]+:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, ""); } catch { return ""; } };

/** A loose item (from the agent, a job, another module) as a stored one. Throws when there's nothing in it. */
export function normalize(input = {}) {
  const i = typeof input === "string" ? { content: input } : input;
  let kind = String(i.kind ?? "").toLowerCase().trim();
  kind = KINDS[kind] ? kind : ALIAS[kind] ?? (i.grs ? "scene" : i.file ? "file" : i.rows ? "table" : i.links ? "links" : i.items ? "list" : i.language ? "code" : "report");
  const item = { id: randomUUID(), kind, title: "", content: str(i.content ?? i.text ?? i.markdown, MAX_CONTENT) };
  if (kind === "table") {
    let rows = Array.isArray(i.rows) ? i.rows.slice(0, MAX_ROWS) : [];
    let columns = Array.isArray(i.columns) ? i.columns.map((c) => str(c, 200)) : [];
    if (rows.some((r) => r && typeof r === "object" && !Array.isArray(r))) {
      if (!columns.length) columns = [...new Set(rows.flatMap((r) => (r && typeof r === "object" && !Array.isArray(r) ? Object.keys(r) : [])))];
      rows = rows.map((r) => (Array.isArray(r) ? r : columns.map((c) => r?.[c])));
    }
    columns = columns.slice(0, MAX_COLS);
    const width = Math.min(MAX_COLS, Math.max(columns.length, ...rows.map((r) => (Array.isArray(r) ? r.length : 1)), 0));
    while (columns.length < width) columns.push(`Column ${columns.length + 1}`);
    item.columns = columns;
    item.rows = rows.map((r) => (Array.isArray(r) ? r : [r]).slice(0, width).map(cell));
    if (!item.rows.length && !item.content) throw new Error("A table needs rows.");
  }
  if (kind === "list") {
    item.items = (Array.isArray(i.items) ? i.items : item.content.split("\n").map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s+/, "")))
      .map((x) => (x && typeof x === "object" ? x.text ?? x.title ?? JSON.stringify(x) : x)).map((x) => str(x, 5000).trim()).filter(Boolean).slice(0, MAX_ROWS);
    if (!item.items.length) throw new Error("A list needs items.");
  }
  if (kind === "links") {
    const from = Array.isArray(i.links) ? i.links : [...item.content.matchAll(/https?:\/\/[^\s<>)\]]+/g)].map((m) => m[0]);
    item.links = from.map((l) => (typeof l === "string" ? { url: l } : l ?? {})).filter((l) => /^https?:\/\//i.test(l.url ?? ""))
      .map((l) => ({ url: str(l.url, 2000), title: str(l.title ?? l.name, 300), note: str(l.note ?? l.description, 2000) })).slice(0, MAX_ROWS);
    if (!item.links.length) throw new Error("A link collection needs links (http or https).");
  }
  if (kind === "code") item.language = str(i.language ?? i.lang, 30).toLowerCase();
  if (kind === "scene") {
    item.grs = str(Array.isArray(i.grs) ? i.grs.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("\n") : i.grs, MAX_CONTENT);
    item.question = str(i.question, 2000).trim();
    if (!item.grs.trim()) throw new Error("A scene needs its GRS lines.");
    if (!item.content.trim()) item.content = item.question;
  }
  if (kind === "file") {
    const f = i.file ?? {};
    const p = str(f.path ?? i.path, 1000);
    const url = str(f.url, 2000);
    item.file = { path: p, name: str(f.name ?? path.basename(p), 300), url: /^https?:\/\//i.test(url) ? url : "", size: Number(f.size) || null, mime: str(f.mime, 100) }; // a link on ghost://library: web addresses only
    if (!p && !item.file.url) throw new Error("A file item needs a path or a url.");
  }
  if (kind !== "table" && kind !== "list" && kind !== "links" && kind !== "file" && kind !== "scene" && !item.content.trim()) throw new Error("There's nothing to save: pass content.");
  const firstLine = (item.content.split("\n").find((l) => l.trim()) ?? "").replace(/^[#>*\-\s]+/, "").replace(/[*_`]/g, "");
  item.title = str(i.title, 200).trim() || (kind === "file" ? item.file.name : "") || firstLine.slice(0, 80) || KINDS[kind];
  const src = typeof i.source === "string" ? { kind: i.source } : i.source ?? {};
  item.source = { kind: str(src.kind ?? "user", 30).toLowerCase() || "user", id: src.id != null ? str(src.id, 200) : null, title: str(src.title, 200) || null,
    ...(src.scheduleId ? { scheduleId: str(src.scheduleId, 200) } : {}), ...(src.url ? { url: str(src.url, 2000) } : {}) };
  const sites = [...(Array.isArray(i.sites) ? i.sites : i.sites ? [i.sites] : []), ...(i.url ? [i.url] : []),
    ...(item.links ?? []).map((l) => l.url), ...(item.file?.url ? [item.file.url] : [])];
  item.sites = [...new Set(sites.map((s) => (/[/:]/.test(String(s)) ? hostOf(s) : String(s).toLowerCase().replace(/^www\./, "").trim())).filter(Boolean))].slice(0, 30);
  item.tags = cleanTags(i.tags);
  item.pinned = !!i.pinned;
  item.created = Number(i.created) || Date.now();
  item.updated = item.created;
  return item;
}

const cleanTags = (t) => [...new Set((Array.isArray(t) ? t : String(t ?? "").split(",")).map((x) => String(x).toLowerCase().replace(/^#/, "").trim().slice(0, 40)).filter(Boolean))].slice(0, 20);

/** All of an item's words, for search. */
export function itemWords(item) {
  return [item.title, item.content, item.tags.join(" "), item.sites.join(" "), item.source?.title, item.language,
    item.columns?.join(" "), item.rows?.map((r) => r.join(" ")).join(" "), item.items?.join(" "),
    item.links?.map((l) => `${l.title} ${l.url} ${l.note}`).join(" "), item.file && `${item.file.name} ${item.file.url}`].filter(Boolean).join(" ");
}

export class Library extends EventEmitter {
  #words = new Map(); // id -> Set of tokens

  constructor(dir) {
    super();
    this.file = path.join(dir, "library.json");
    this.items = readJson(this.file, []); // a damaged file is set aside, never overwritten (electron/json-file.js)
    if (!Array.isArray(this.items)) this.items = [];
  }

  #save() { try { writeJsonAtomic(this.file, this.items); } catch (err) { console.warn("[library] save:", err.message); } }
  #changed(type, item) { this.#save(); this.emit("change", { type, item }); }
  #wordsOf(item) {
    let w = this.#words.get(item.id);
    if (!w || w.at !== item.updated) { w = new Set(tokens(itemWords(item))); w.at = item.updated; this.#words.set(item.id, w); }
    return w;
  }

  /** Saves an item (see the top of this file) and returns it. */
  add(input) {
    const item = normalize(input);
    this.items.unshift(item);
    if (this.items.length > MAX_ITEMS) {
      const drop = this.items.findLast((x) => !x.pinned);
      if (drop) { this.items = this.items.filter((x) => x !== drop); this.#words.delete(drop.id); }
    }
    this.#changed("add", item);
    return item;
  }

  get(id) { return this.items.find((x) => x.id === id) ?? null; }

  /** Changes an item's title, tags, pinned or content. */
  update(id, patch = {}) {
    const item = this.get(id);
    if (!item) return null;
    if (patch.title != null) item.title = str(patch.title, 200).trim() || item.title;
    if (patch.tags != null) item.tags = cleanTags(patch.tags);
    if (patch.pinned != null) item.pinned = !!patch.pinned;
    if (patch.content != null) item.content = str(patch.content, MAX_CONTENT);
    item.updated = Date.now();
    this.#changed("update", item);
    return item;
  }

  pin(id, on = true) { return this.update(id, { pinned: on }); }

  remove(id) {
    const item = this.get(id);
    if (!item) return false;
    this.items = this.items.filter((x) => x !== item);
    this.#words.delete(id);
    this.#changed("remove", item);
    return true;
  }

  /** Items matching a search string or { q, kind, tag, source, site, pinned, limit }; pinned first, then newest. */
  list(query = {}) {
    const o = typeof query === "string" ? { q: query } : query ?? {};
    const q = tokens(o.q);
    let out = this.items.filter((x) => (!o.kind || x.kind === o.kind) && (!o.tag || x.tags.includes(String(o.tag).toLowerCase()))
      && (!o.source || x.source?.kind === o.source || x.source?.id === o.source) && (!o.site || x.sites.includes(hostOf(o.site) || o.site))
      && (o.pinned == null || !!x.pinned === !!o.pinned));
    if (q.length) {
      // Every word has to be there; a word can be the start of a longer one ("hot" finds "hotels").
      out = out.filter((x) => { const w = this.#wordsOf(x); return q.every((t) => w.has(t) || [...w].some((v) => v.startsWith(t))); });
      const inTitle = (x) => { const t = tokens(x.title); return q.filter((w) => t.some((v) => v.startsWith(w))).length; };
      out = out.map((x) => [x, inTitle(x)]).sort((a, b) => b[1] - a[1]).map(([x]) => x);
    }
    out = [...out].sort((a, b) => (b.pinned - a.pinned) || (q.length ? 0 : b.created - a.created));
    return o.limit ? out.slice(0, o.limit) : out;
  }

  /** What the page's filters offer: counts per kind, tag and source kind. */
  facets() {
    const count = (f) => { const m = new Map(); for (const x of this.items) for (const k of f(x)) m.set(k, (m.get(k) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };
    return { kinds: count((x) => [x.kind]), tags: count((x) => x.tags), sources: count((x) => [x.source?.kind ?? "user"]) };
  }
}

// ---------- Export ----------

const csvQuote = (v) => { const s = String(v ?? ""); return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/** An item as rows (with a header row first), for CSV and Excel; null when it isn't tabular. */
export function itemRows(item) {
  if (item.kind === "table") return [item.columns, ...item.rows];
  if (item.kind === "list") return [["Item"], ...item.items.map((x) => [x])];
  if (item.kind === "links") return [["Title", "URL", "Note"], ...item.links.map((l) => [l.title, l.url, l.note])];
  return null;
}

export const toCsv = (rows) => rows.map((r) => r.map(csvQuote).join(",")).join("\r\n") + "\r\n";

const mdCell = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** An item as Markdown: for copying, exporting and handing to the agent as context. */
export function toMarkdown(item, { title = true } = {}) {
  const head = title ? `# ${item.title}\n\n` : "";
  if (item.kind === "table") {
    const t = [`| ${item.columns.map(mdCell).join(" | ")} |`, `| ${item.columns.map(() => "---").join(" | ")} |`, ...item.rows.map((r) => `| ${item.columns.map((_, i) => mdCell(r[i])).join(" | ")} |`)].join("\n");
    return `${head}${item.content ? `${item.content}\n\n` : ""}${t}\n`;
  }
  if (item.kind === "list") return `${head}${item.items.map((x) => `- ${x}`).join("\n")}\n`;
  if (item.kind === "links") return `${head}${item.content ? `${item.content}\n\n` : ""}${item.links.map((l) => `- [${l.title || l.url}](${l.url})${l.note ? ` — ${l.note}` : ""}`).join("\n")}\n`;
  if (item.kind === "scene") return `${head}${item.content ? `${item.content}\n\n` : ""}\`\`\`grs\n${item.grs}\n\`\`\`\n`;
  if (item.kind === "code") return `${head}\`\`\`${item.language ?? ""}\n${item.content}\n\`\`\`\n`;
  if (item.kind === "file") return `${head}File: ${item.file.name}${item.file.path ? `\nSaved at: ${item.file.path}` : ""}${item.file.url ? `\nFrom: ${item.file.url}` : ""}${item.content ? `\n\n${item.content}` : ""}\n`;
  return `${head}${item.content}\n`;
}

const CODE_EXT = { javascript: "js", js: "js", typescript: "ts", ts: "ts", python: "py", py: "py", html: "html", css: "css", json: "json", sql: "sql", bash: "sh", sh: "sh", shell: "sh", powershell: "ps1", java: "java", c: "c", cpp: "cpp", "c++": "cpp", csharp: "cs", go: "go", rust: "rs", ruby: "rb", php: "php", yaml: "yml", xml: "xml" };

/** The export formats an item offers, best first. */
export function formatsFor(item) {
  if (item.kind === "code") return ["code", "md", "json"];
  return [...(itemRows(item) ? ["csv", "xlsx"] : []), "md", "json"];
}

export const safeName = (s) => String(s ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Library item";

/** { name, mime, data (string or Buffer) } for an item in one of formatsFor(item). */
export function exportItem(item, format) {
  const base = safeName(item.title);
  const rows = itemRows(item);
  if (format === "csv" && rows) return { name: `${base}.csv`, mime: "text/csv; charset=utf-8", data: `﻿${toCsv(rows)}` }; // the BOM tells Excel it's UTF-8
  if (format === "xlsx" && rows) return { name: `${base}.xlsx`, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data: toXlsx(rows, base) };
  if (format === "json") {
    const { id, ...rest } = item;
    return { name: `${base}.json`, mime: "application/json", data: `${JSON.stringify(rest, null, 2)}\n` };
  }
  if (format === "code" && item.kind === "code") return { name: `${base}.${CODE_EXT[item.language] ?? "txt"}`, mime: "text/plain; charset=utf-8", data: item.content };
  return { name: `${base}.md`, mime: "text/markdown; charset=utf-8", data: toMarkdown(item) };
}

// ---------- A small .xlsx writer (one sheet, inline strings, numbers as numbers) ----------

const xml = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
const colName = (i) => { let s = ""; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };

export function toXlsx(rows, sheetName = "Sheet1") {
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => {
    const ref = `${colName(x)}${y + 1}`;
    const n = typeof v === "number" ? v : y > 0 && /^-?\d+(\.\d+)?$/.test(String(v ?? "").trim()) && String(v).trim().length < 16 ? Number(v) : null;
    return n != null && Number.isFinite(n) ? `<c r="${ref}"${y === 0 ? ' s="1"' : ""}><v>${n}</v></c>` : `<c r="${ref}" t="inlineStr"${y === 0 ? ' s="1"' : ""}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  }).join("")}</row>`).join("")}</sheetData></worksheet>`;
  const name = xml(String(sheetName).replace(/[\\/?*[\]:]/g, " ").slice(0, 31).trim() || "Sheet1");
  return zip([
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`],
    ["xl/worksheets/sheet1.xml", sheet],
  ]);
}

// A zip archive (deflated entries), enough for .xlsx.
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text, "utf8"), data = zlib.deflateRawSync(raw), nameBuf = Buffer.from(name, "utf8"), crc = zlib.crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0, 12); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
