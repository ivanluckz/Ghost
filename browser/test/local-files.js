// Unit test of list_local_files (src/local-files.js) and its gate, on a fake home folder.
//   node test/local-files.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listLocalFiles, describeListing, allowedFolder } from "../src/local-files.js";
import { classify } from "../src/permissions.js";

let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };
const home = fs.mkdtempSync(path.join(os.tmpdir(), "gp-home-"));
const put = (rel, body = "x") => { fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); fs.writeFileSync(path.join(home, rel), body); };
put("Downloads/Design Lesson (1).pptx", "secret slide text");
put("Downloads/notes.txt");
put("Documents/School/report.docx");
put("Desktop/.hidden.pptx");
put("Pictures/cat.png");
put("outside.pptx");
const outside = fs.mkdtempSync(path.join(os.tmpdir(), "gp-outside-"));
fs.symlinkSync(outside, path.join(home, "Documents", "sneaky"));

const all = listLocalFiles({ pattern: "design lesson", home });
const names = all.folders.flatMap((f) => f.files.map((x) => path.join(f.folder, x.name)));
check("finds a file by words in its name without a folder", names.includes(path.join(fs.realpathSync(home), "Downloads", "Design Lesson (1).pptx")) || names.some((n) => n.endsWith("Downloads/Design Lesson (1).pptx")), names);
const glob = listLocalFiles({ pattern: "*.pptx", home }).folders.flatMap((f) => f.files.map((x) => x.name));
check("glob pattern; home root is listed; hidden files left out", glob.includes("Design Lesson (1).pptx") && glob.includes("outside.pptx") && !glob.includes(".hidden.pptx"), glob);
check("default search is one level (no Pictures, no Documents/School contents)", !listLocalFiles({ pattern: "cat", home }).folders.some((f) => f.files.length) && !listLocalFiles({ pattern: "report", home }).folders.some((f) => f.files.length));
check("a folder inside Documents can be listed", listLocalFiles({ folder: "~/Documents/School", home }).folders[0].files[0]?.name === "report.docx");
const refused = (folder) => { try { listLocalFiles({ folder, home }); return false; } catch { return true; } };
check("folders outside the allow-list are refused (Pictures, /etc, ..)", refused("~/Pictures") && refused("/etc") && refused("~/Downloads/../Pictures"));
check("a link inside Documents pointing outside is refused", allowedFolder("~/Documents/sneaky", home) === null && refused("~/Documents/sneaky"));
const out = describeListing(listLocalFiles({ folder: "~/Downloads", home }));
check("returns names and sizes, never contents", out.includes("Design Lesson (1).pptx") && !out.includes("secret slide text"), out);
check("gated as a file action", classify("list_local_files", { pattern: "*.pptx" }).category === "files" && classify("list_local_files", { folder: "~/Downloads" }).category === "files");
{ const t = Date.now() / 1000;
  put("Downloads/old.pdf"); fs.utimesSync(path.join(home, "Downloads/old.pdf"), t - 9000, t - 9000);
  put("Desktop/older.png"); fs.utimesSync(path.join(home, "Desktop/older.png"), t - 99000, t - 99000);
  put("Downloads/just-now.pptx"); put("Downloads/half.pptx.crdownload");
  const r = listLocalFiles({ recent: 3, home }).recent.map((x) => x.name);
  check("recent: newest first across folders, no unfinished downloads, no folders", r[0] === "just-now.pptx" && !r.includes("half.pptx.crdownload") && !r.includes("School") && r.length === 3, r);
  const rp = listLocalFiles({ recent: true, pattern: "*.pdf", home }).recent.map((x) => x.name);
  check("recent with a pattern", rp.length === 1 && rp[0] === "old.pdf", rp);
  check("recent output gives full paths", describeListing(listLocalFiles({ recent: 1, home })).includes(path.join("Downloads", "just-now.pptx")));
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
