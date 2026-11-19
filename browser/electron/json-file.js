// JSON stores written safely. A write goes to a temp file and is renamed over the old one, so a crash or a
// power cut mid-write leaves the old file whole. A file that exists but can't be parsed is set aside as
// <file>.corrupt-<time> rather than read as empty, which the next save would turn into lost data.
import fs from "node:fs";

/** Writes data as JSON to file through a temp file and a rename. */
export function writeJsonAtomic(file, data, space) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, space));
  fs.renameSync(tmp, file);
}

/** The parsed file; fallback when it's missing, or (after setting it aside) when it can't be parsed. */
export function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return fallback; }
  try { return JSON.parse(text); } catch (err) {
    const aside = `${file}.corrupt-${Date.now()}`;
    try { fs.renameSync(file, aside); console.warn(`[store] ${file} couldn't be read (${err.message}): kept as ${aside}, starting empty`); } catch {}
    return fallback;
  }
}
