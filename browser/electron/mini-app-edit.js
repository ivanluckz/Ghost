import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { writeJsonAtomic } from "./json-file.js";

// Editing a mini app's document by hand (the sidebar agent's read_app / edit_app / write_app / undo_app,
// electron/mini-apps.js): the checks an edit must pass, the exact replacement, and a short version
// history per app so any change can be undone. No Electron in here (test/mini-apps-edit.js).
//
// Files, next to the app's: apps/<id>.versions.json → [{ at, note, html }], oldest first.

export const MAX_HTML = 400_000;
export const MAX_VERSIONS = 10;

const count = (s, re) => (s.match(re) ?? []).length;

/** The inline scripts the page runs as classic scripts (modules and data blocks are left alone). */
function scriptsOf(html) {
  const out = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const type = m[1].match(/\btype\s*=\s*["']?([^"'\s>]+)/i)?.[1]?.toLowerCase() ?? "";
    if (/\bsrc\s*=/i.test(m[1]) || (type && !/^(text|application)\/(java|ecma)script$/.test(type))) continue;
    out.push({ code: m[2], line: html.slice(0, m.index).split("\n").length });
  }
  return out;
}

/** "script at line 40: Unexpected token '}'" for each inline script that doesn't parse. */
export function scriptErrors(html) {
  const errs = [];
  for (const s of scriptsOf(String(html ?? ""))) {
    try { new vm.Script(s.code, { filename: "app.js" }); } // compiles only, never runs
    catch (err) { errs.push(`the <script> at line ${s.line}: ${String(err.message).split("\n")[0]}`); }
  }
  return errs;
}

/**
 * null when html is still a whole, working app page, else what's wrong with it, for the model.
 * before: the document it replaces; a script that was already broken there doesn't block the edit.
 */
export function checkHtml(html, before = null) {
  if (typeof html !== "string" || !html.trim()) return "The app would be empty.";
  if (html.length > MAX_HTML) return `The app would be too big (${html.length} characters; at most ${MAX_HTML}).`;
  const s = html.replace(/^\uFEFF/, "").trimStart();
  if (!/^(<!doctype html\b|<html[\s>])/i.test(s)) return "It must still start with <!doctype html> (or <html>): the document's start was removed or something was put before it.";
  if (!/<\/html\s*>\s*$/i.test(s)) return "It must still end with </html>: the document's end was removed or something was put after it.";
  // Counted tags can also sit inside the app's own strings (an app that builds a printable page):
  // only a problem the document it replaces didn't already have.
  const bad = structure(s);
  if (bad && !(before && structure(String(before)) === bad)) return bad;
  const had = new Set(before ? scriptErrors(before).map((e) => e.replace(/ at line \d+/, "")) : []);
  const errs = scriptErrors(s).filter((e) => !had.has(e.replace(/ at line \d+/, "")));
  if (errs.length) return `Its JavaScript wouldn't run: ${errs.slice(0, 3).join("; ")}.`;
  return null;
}

function structure(s) {
  if (count(s, /<!doctype\b/gi) > 1 || count(s, /<html[\s>]/gi) > 1) return "It would contain two HTML documents; change part of the app instead of pasting a whole page into it.";
  if (count(s, /<body[\s>]/gi) > 1 || count(s, /<head[\s>]/gi) > 1) return "It would have two <head> or <body> elements.";
  for (const tag of ["script", "style"]) {
    const open = count(s, new RegExp(`<${tag}\\b`, "gi")), close = count(s, new RegExp(`</${tag}\\s*>`, "gi"));
    if (open !== close) return `Its <${tag}> tags wouldn't match (${open} opening, ${close} closing).`;
  }
  return null;
}

/** Replaces old_text, which must appear exactly once: { html } or { error } for the model. */
export function replaceOnce(html, oldText, newText) {
  const old = String(oldText ?? "");
  if (!old) return { error: "old_text is empty; copy the exact part of the app to change (read_app shows it)." };
  if (old === String(newText ?? "")) return { error: "old_text and new_text are the same, so nothing would change." };
  const n = html.split(old).length - 1;
  if (n !== 1) {
    // A common slip: the line numbers read_app shows were copied along.
    const numbered = /^\s*\d+\s{2}/m.test(old) && html.split(old.replace(/^\s*\d+ {2}/gm, "")).length - 1 === 1;
    return { error: n ? `old_text appears ${n} times in the app; include more of the surrounding lines so it is unique.`
      : numbered ? "old_text includes read_app's line numbers; copy the text without them."
        : "old_text was not found in the app; read_app again and copy it exactly (spaces and quotes included)." };
  }
  return { html: html.replace(old, () => String(newText ?? "")) };
}

/** The app's document with line numbers (from/to: 1-based, inclusive), as read_app shows it. */
export function numbered(html, from = 1, to = null) {
  const lines = String(html).split("\n");
  const a = Math.max(1, Math.min(lines.length, from | 0 || 1));
  const b = Math.min(lines.length, to ? Math.max(a, to | 0) : a + 799);
  return { from: a, to: b, total: lines.length, text: lines.slice(a - 1, b).map((l, i) => `${String(a + i).padStart(5)}  ${l}`).join("\n") };
}

/** The last MAX_VERSIONS documents of each app, so a change can be undone. */
export class AppVersions {
  constructor(dir) { this.dir = dir; }
  #file(id) { return path.join(this.dir, `${id}.versions.json`); }
  list(id) {
    try { const v = JSON.parse(fs.readFileSync(this.#file(id), "utf8")); return Array.isArray(v) ? v : []; } catch { return []; }
  }
  #write(id, list) { writeJsonAtomic(this.#file(id), list.slice(-MAX_VERSIONS)); }
  /** Keeps html (the document being replaced) as the newest version. */
  push(id, html, note = "") {
    if (typeof html !== "string" || !html) return;
    const list = this.list(id);
    if (list.at(-1)?.html === html) return;
    list.push({ at: Date.now(), note: String(note).slice(0, 200), html });
    this.#write(id, list);
  }
  /** Takes the newest version off the list and returns it ({ at, note, html }), or null. */
  pop(id) {
    const list = this.list(id);
    const v = list.pop() ?? null;
    if (v) this.#write(id, list);
    return v;
  }
  count(id) { return this.list(id).length; }
  remove(id) { fs.rmSync(this.#file(id), { force: true }); }
}
