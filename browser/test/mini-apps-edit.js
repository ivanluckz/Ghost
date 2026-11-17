// Editing mini apps by hand (electron/mini-app-edit.js): the checks an edit must pass, the exact
// replacement, line-numbered reading, and the version history behind undo. No Electron.
//   node test/mini-apps-edit.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planBlock } from "../src/agent-mode.js";
import { AppVersions, MAX_VERSIONS, checkHtml, replaceOnce, numbered, scriptErrors } from "../electron/mini-app-edit.js";

let pass = 0, fail = 0;
const check = (n, ok, x = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} ${n}${x && !ok ? ` — ${String(x).slice(0, 200)}` : ""}`); };

const APP = `<!doctype html><html><head><title>Counter</title><style>button{font-size:14px}</style></head>
<body><h1>Counter</h1>
<button id="add">Add one</button> <span id="n"></span>
<script>
let n = ghostApp.get("count", 0);
const show = () => { document.getElementById("n").textContent = n; };
document.getElementById("add").onclick = () => { n++; ghostApp.set("count", n); show(); };
show();
</script>
</body></html>`;

// ---- checkHtml ----
check("a whole app passes", checkHtml(APP) === null, checkHtml(APP));
check("leading whitespace and a BOM are fine", checkHtml(`﻿\n  ${APP}\n`) === null);
check("empty is refused", /empty/.test(checkHtml("  ")));
check("no doctype is refused", /start with <!doctype/.test(checkHtml(APP.replace("<!doctype html><html>", "<div>"))));
check("text before the doctype is refused", /start with/.test(checkHtml(`Here is the app:\n${APP}`)));
check("a cut-off end is refused", /end with <\/html>/.test(checkHtml(APP.replace("</body></html>", ""))));
check("text after </html> is refused", /end with/.test(checkHtml(`${APP}\nDone!`)));
check("two documents are refused", /two HTML documents/.test(checkHtml(APP.replace("<h1>Counter</h1>", APP.replace(/<\/html>$/, "")).replace(/$/, ""))));
check("an unclosed <script> is refused", /<script> tags/.test(checkHtml(APP.replace("</script>", ""))));
check("an unclosed <style> is refused", /<style> tags/.test(checkHtml(APP.replace("</style>", ""))));
const broken = APP.replace("n++; ghostApp", "n++;; ghostApp.set(");
check("a script that no longer parses is refused, with its line", /JavaScript wouldn't run: the <script> at line 4: /.test(checkHtml(broken, APP)), checkHtml(broken, APP));
check("scripts are only compiled, never run", scriptErrors(`<!doctype html><html><body><script>globalThis.__ran = 1;</script></body></html>`).length === 0 && !globalThis.__ran);
check("an app whose script was already broken can still be edited", checkHtml(broken.replace("Add one", "Add 1"), broken) === null);
check("module and JSON scripts aren't parsed as classic scripts", checkHtml(APP.replace("</head>", `<script type="module">import x from "./x.js";</script><script type="application/json">{"a":1}</script></head>`)) === null);
const printable = APP.replace("show();\n</script>", "show();\nconst page = '<html><body>' + n + '</body></html>';\n</script>");
check("tags inside the app's own strings don't block an edit when they were already there", checkHtml(printable.replace("Add one", "Add 1"), printable) === null && checkHtml(printable) !== null);
check("too big is refused", /too big/.test(checkHtml(APP.replace("<h1>", `<p>${"x".repeat(400_001)}</p><h1>`))));

// ---- replaceOnce ----
const r1 = replaceOnce(APP, ">Add one<", ">Add one more<");
check("a unique replacement works", r1.html?.includes(">Add one more<") && r1.html.length === APP.length + 5, r1.error);
check("$ patterns in new_text are taken literally", replaceOnce(APP, "Counter</h1>", "Costs $& $1</h1>").html?.includes("Costs $& $1</h1>"));
check("missing old_text is refused", /not found/.test(replaceOnce(APP, "Subtract", "x").error));
check("ambiguous old_text is refused", /appears 2 times/.test(replaceOnce(APP, "Counter", "X").error));
check("empty old_text is refused", /empty/.test(replaceOnce(APP, "", "x").error));
check("no-op is refused", /same/.test(replaceOnce(APP, "Add one", "Add one").error));
check("copied line numbers are spotted", /line numbers/.test(replaceOnce(APP, "    3  <button id=\"add\">Add one</button>", "x").error));

// ---- numbered ----
const nb = numbered(APP, 3, 4);
check("read shows numbered lines", nb.from === 3 && nb.to === 4 && nb.total === APP.split("\n").length && /^ {4}3 {2}<button id="add">/.test(nb.text), nb.text);
check("read clamps its range", numbered(APP, 0, 999).from === 1 && numbered(APP, 0, 999).to === APP.split("\n").length);

// ---- AppVersions ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-appver-"));
const v = new AppVersions(dir);
check("no versions at first", v.count("a1") === 0 && v.pop("a1") === null);
v.push("a1", "<v1>", "made bigger");
v.push("a1", "<v1>", "same again"); // identical to the newest: not kept twice
v.push("a1", "<v2>", "renamed the button");
check("versions are kept per app, without duplicates", v.count("a1") === 2 && v.count("b2") === 0);
const top = v.pop("a1");
check("undo returns the newest version and its note", top?.html === "<v2>" && top.note === "renamed the button" && typeof top.at === "number");
check("…and takes it off the list", v.count("a1") === 1 && v.list("a1")[0].html === "<v1>");
for (let i = 0; i < MAX_VERSIONS + 5; i++) v.push("a1", `<x${i}>`, `change ${i}`);
check(`only the last ${MAX_VERSIONS} are kept`, v.count("a1") === MAX_VERSIONS && v.list("a1").at(-1).html === `<x${MAX_VERSIONS + 4}>`);
check("versions survive a restart", new AppVersions(dir).count("a1") === MAX_VERSIONS);
v.remove("a1");
check("removing an app removes its versions", v.count("a1") === 0);
fs.rmSync(dir, { recursive: true, force: true });

// ---- PLAN mode: reading apps only ----
check("PLAN lets list_apps and read_app through", ["list_apps", "read_app"].every((t) => planBlock(t, {}, "plan") === null));
check("PLAN refuses changing apps", ["edit_app", "write_app", "undo_app", "rename_app", "open_app"].every((t) => planBlock(t, {}, "plan")));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
