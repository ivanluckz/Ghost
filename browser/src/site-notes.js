import fs from "node:fs";
import path from "node:path";
import { getDomain } from "tldts-experimental";
import { SECRET } from "./memory.js";
import { writeAtomic } from "../electron/json-file.js";

// Ghost-Prime's memory for each site: SITES.md, next to GHOST.md. One "## site" section per
// site, holding short notes on how that site works ("Exports are under Reports → Download",
// "the search box needs Enter, the button does nothing"). Unlike GHOST.md they aren't all put
// in the system prompt: a site's notes ride along with the first tool result on that site
// (src/tools.js), so a big file costs nothing on tasks that never visit it.

const TEMPLATE = `# Ghost-Prime site notes

How sites work, learned while doing tasks. Ghost-Prime reads a site's notes the first time it
lands on that site in a task. One "## site" heading per site; edit or delete anything.
`;

/** "https://www.amazon.co.uk/x" → "amazon.co.uk"; an IP or localhost keeps its host. Null for non-web URLs. */
export function siteOf(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname) return null;
  return getDomain(u.hostname) || u.hostname;
}

const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export class SiteNotes {
  constructor(dir) {
    this.file = path.join(dir, "SITES.md");
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(this.file)) fs.writeFileSync(this.file, TEMPLATE);
  }

  read() {
    try { return fs.readFileSync(this.file, "utf8"); } catch { return TEMPLATE; }
  }

  write(content) {
    writeAtomic(this.file, content.replace(/\r\n/g, "\n"));
  }

  // [{ site, start, end }] for each "## site" section, in file order.
  #sections(md) {
    const heads = [...md.matchAll(/^## +(.+?)\s*$/gm)];
    return heads.map((m, i) => ({ site: m[1].toLowerCase(), start: m.index, end: heads[i + 1]?.index ?? md.length }));
  }

  /** Sites that have at least one note. */
  sites() {
    const md = this.read();
    return this.#sections(md).filter((s) => this.notes(s.site, md).length).map((s) => s.site);
  }

  /** The note lines for a site (without the "- "). */
  notes(site, md = this.read()) {
    const sec = this.#sections(md).find((s) => s.site === site);
    if (!sec) return [];
    return md.slice(sec.start, sec.end).split("\n").filter((l) => /^\s*[-*] /.test(l)).map((l) => l.replace(/^\s*[-*] /, "").trim());
  }

  /** Adds a note under the site's heading (made if needed). False, and nothing saved, for secrets. */
  remember(site, note) {
    const text = clean(note, 300);
    site = clean(site, 100).toLowerCase();
    if (!text || !site || SECRET.some((re) => re.test(text))) return false;
    const line = `- ${text} _(${new Date().toISOString().slice(0, 10)})_`;
    let md = this.read();
    const sec = this.#sections(md).find((s) => s.site === site);
    if (sec) {
      const body = md.slice(sec.start, sec.end).trimEnd();
      md = `${md.slice(0, sec.start)}${body}\n${line}\n${sec.end < md.length ? "\n" : ""}${md.slice(sec.end)}`;
    } else {
      md = `${md.trimEnd()}\n\n## ${site}\n${line}\n`;
    }
    this.write(md);
    return true;
  }

  /** Removes the site's notes containing the text (any site when site is null). Returns how many. */
  forget(site, text) {
    const needle = String(text ?? "").toLowerCase().trim();
    if (!needle) return 0;
    const md = this.read();
    const secs = this.#sections(md);
    let removed = 0;
    let at = 0;
    const out = md.split("\n").filter((l) => {
      const start = at;
      at += l.length + 1;
      if (!/^\s*[-*] /.test(l) || !l.toLowerCase().includes(needle)) return true;
      const sec = secs.findLast((s) => s.start <= start);
      if (site && sec?.site !== site) return true;
      removed++;
      return false;
    });
    if (removed) this.write(out.join("\n").replace(/\n{3,}/g, "\n\n"));
    return removed;
  }
}
