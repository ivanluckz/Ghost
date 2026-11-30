// list_local_files: lets the agent find a file the user named ("Design Lesson (1).pptx") without being told the
// folder. Names, sizes and dates only, never contents (using a file still goes through upload_file / drop_file,
// which the user sees). Limited to the home folder and its Downloads, Desktop and Documents (and folders inside
// those), one folder level per call, hidden files left out.
//   listLocalFiles({ folder?, pattern?, home? }) → { folders: [{ folder, files: [{ name, dir, size, modified }] }], note? }
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const COMMON = ["Downloads", "Desktop", "Documents"];
const MAX = 200;

export function allowedRoots(home = os.homedir()) {
  return [home, ...COMMON.map((d) => path.join(home, d))];
}

// "*.pptx", "*Design*", or plain words ("design lesson": every word somewhere in the name), case-insensitive.
export function nameMatcher(pattern) {
  if (!pattern?.trim()) return () => true;
  const p = pattern.trim();
  if (/[*?]/.test(p)) {
    const re = new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
    return (n) => re.test(n);
  }
  const words = p.toLowerCase().split(/\s+/);
  return (n) => words.every((w) => n.toLowerCase().includes(w));
}

/** The folder, resolved, if it's one of the allowed roots or inside one (after following links); else null. */
export function allowedFolder(folder, home = os.homedir()) {
  const expanded = folder.startsWith("~") ? path.join(home, folder.slice(1)) : folder;
  let real;
  try { real = fs.realpathSync(path.isAbsolute(expanded) ? expanded : path.join(home, expanded)); } catch { return null; }
  const roots = allowedRoots(home).map((r) => { try { return fs.realpathSync(r); } catch { return r; } });
  const [homeReal, ...common] = roots;
  if (real === homeReal) return real; // the home folder itself (one level)
  return common.some((r) => real === r || real.startsWith(r + path.sep)) ? real : null;
}

function list(dir, match) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  const files = [];
  for (const e of entries) {
    if (e.name.startsWith(".") || !match(e.name)) continue;
    const full = path.join(dir, e.name);
    let st; try { st = fs.statSync(full); } catch { continue; }
    files.push({ name: e.name, dir, mtime: st.mtimeMs, folder: st.isDirectory(), size: st.isDirectory() ? null : st.size, modified: st.mtime.toISOString().slice(0, 16).replace("T", " ") });
  }
  return files.sort((a, b) => b.modified.localeCompare(a.modified));
}

const PARTIAL = /\.(crdownload|part|download|tmp)$/i; // downloads still in progress

export function listLocalFiles({ folder, pattern, recent, home = os.homedir() } = {}) {
  const match = nameMatcher(pattern);
  // recent: the newest files across Downloads, Desktop, Documents and home (or the folder), newest first, so
  // "the file I just downloaded" resolves at once. Folders and unfinished downloads are left out.
  if (recent) {
    const n = Math.min(50, Math.max(1, recent === true ? 10 : Number(recent) || 10));
    const dirs = folder ? [allowedFolder(folder, home)] : allowedRoots(home);
    if (dirs[0] === null) throw new Error(`list_local_files can only look in your home folder, Downloads, Desktop and Documents (and folders inside those), not ${folder}.`);
    const files = dirs.flatMap((d) => list(d, match) ?? []).filter((f) => !f.folder && !PARTIAL.test(f.name))
      .sort((a, b) => b.mtime - a.mtime).slice(0, n);
    return { recent: files };
  }
  if (folder) {
    const dir = allowedFolder(folder, home);
    if (!dir) throw new Error(`list_local_files can only look in your home folder, Downloads, Desktop and Documents (and folders inside those), not ${folder}.`);
    const files = list(dir, match);
    if (!files) throw new Error(`Can't read the folder ${folder}.`);
    return { folders: [{ folder: dir, files: files.slice(0, MAX), more: Math.max(0, files.length - MAX) }] };
  }
  return { folders: allowedRoots(home).map((dir) => ({ folder: dir, files: list(dir, match) })).filter((f) => f.files).map((f) => ({ ...f, files: f.files.slice(0, MAX), more: Math.max(0, f.files.length - MAX) })) };
}

const kb = (n) => (n == null ? "folder" : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export function describeListing({ folders, recent }, pattern) {
  if (recent) return recent.length ? `Newest first:\n${recent.map((x) => `  ${path.join(x.dir, x.name)}  (${kb(x.size)}, ${x.modified})`).join("\n")}\n\nPass the path to upload_file or drop_file.` : `No files${pattern ? ` matching "${pattern}"` : ""} found.`;
  const parts = folders.map((f) => (f.files.length ? `${f.folder}:\n${f.files.map((x) => `  ${x.name}${x.folder ? "/" : ""}  (${kb(x.size)}, ${x.modified})`).join("\n")}${f.more ? `\n  … and ${f.more} more` : ""}` : null)).filter(Boolean);
  if (!parts.length) return `No files${pattern ? ` matching "${pattern}"` : ""} in ${folders.map((f) => f.folder).join(", ")}.`;
  return `${parts.join("\n\n")}\n\nFull path = folder + name. Pass it to upload_file or drop_file.`;
}
