// JSON stores written safely. A write goes to a temp file and is renamed over the old one, so a crash or a
// power cut mid-write leaves the old file whole. A file that exists but can't be parsed is set aside as
// <file>.corrupt-<time> rather than read as empty, which the next save would turn into lost data.
import fs from "node:fs";

/** Writes data as JSON to file through a temp file and a rename. */
export const writeJsonAtomic = (file, data, space) => writeAtomic(file, JSON.stringify(data, null, space));

/** The same for any text. The file keeps its permissions, and a link to a file elsewhere stays a link. */
export function writeAtomic(file, text) {
  try { file = fs.realpathSync(file); } catch {}
  const tmp = `${file}.tmp`;
  const mode = fs.statSync(file, { throwIfNoEntry: false })?.mode;
  fs.writeFileSync(tmp, text, mode ? { mode: mode & 0o777 } : {});
  // On Windows a virus scanner or the indexer can hold the old file open for a moment: retry the rename,
  // then fall back to writing it in place rather than dropping the save.
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (err) {
      if (!["EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err; // not a lock: a real error
      if (i >= 4) { fs.writeFileSync(file, text); try { fs.rmSync(tmp, { force: true }); } catch {} return; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (i + 1)); // 50, 100, 150, 200 ms
    }
  }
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
