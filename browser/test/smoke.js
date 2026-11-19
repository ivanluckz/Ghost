// Exercises the browser tools against a local page, without calling the model.
import { BrowserSession } from "../src/browser.js";
import { createBrowserServer } from "../src/tools.js";
import { Control } from "../src/control.js";
import { Memory } from "../src/memory.js";
import { SiteNotes } from "../src/site-notes.js";
import { Skills, describeSteps } from "../src/skills.js";
import { systemPrompt } from "../src/runner.js";
import { unwrapUntrusted } from "../src/untrusted.js";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const html = `<!doctype html><title>Smoke</title>
<input id=q placeholder="Search here">
<select id=s><option value=a>Apple</option><option value=b>Banana</option></select>
<button onclick="out.textContent='clicked:'+q.value">Go</button>
<button onclick="out.textContent='confirmed:'+confirm('sure?')">Confirm</button>
<input type=file id=f onchange="out.textContent='file:'+this.files[0].name">
<a href="popup.html" target=_blank>Popup</a>
<a href="data:application/octet-stream,hello" download="hello.txt">Download</a>
<button onclick="out.textContent='ordered'">Place order</button>
<p id=out>idle</p>`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-"));
fs.writeFileSync(path.join(dir, "page.html"), html);
fs.writeFileSync(path.join(dir, "upload.txt"), "x");
fs.writeFileSync(path.join(dir, "popup.html"), "<title>Popup</title>hi");
fs.writeFileSync(path.join(dir, "long.html"), `<title>Long</title><p>${"x".repeat(6000)}</p>`);
fs.writeFileSync(path.join(dir, "login.html"), '<title>Sign in</title><input id=u name=username placeholder="Email"><input id=p type=password placeholder="Password"><button>Sign in</button>');

// channel "chromium" = the full browser in headless mode (same engine as headed runs).
const browser = new BrowserSession({ headless: true, channel: "chromium", profileDir: path.join(dir, "profile"), downloadsDir: path.join(dir, "dl") });
await browser.start();
const control = new Control();
let approveNext = false;
const approvals = [];
const asked = [];
// A stand-in for the app's Vault: the "host" fills the page itself, like the Vault preload does.
const SECRET = "s3cret-Pa55";
let vaultLogins = [{ id: "v1", username: "ivan@example.com", origin: "file://", exact: true }];
const fakeVault = {
  logins: () => vaultLogins,
  fill: async (id) => { const page = await browser.active(); await page.fill("#u", "ivan@example.com"); await page.fill("#p", SECRET); return true; },
};
// A local http site for the site notes (file:// pages aren't a site).
const server = http.createServer((req, res) => { res.setHeader("content-type", "text/html"); res.end(`<title>Site ${req.url}</title><p>site page</p>`); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;
const siteNotes = new SiteNotes(path.join(dir, "memory"));
const skills = new Skills(path.join(dir, "memory"));
const { tools, newTask } = createBrowserServer(browser, {
  askUser: async (q) => (asked.push(q), /Which saved login/.test(q) ? "2" : `yes (to: ${q})`),
  requestApproval: async (req) => (approvals.push(req), approveNext),
  control,
  memory: new Memory(path.join(dir, "memory")),
  siteNotes,
  skills,
  vault: { logins: (url) => fakeVault.logins(url), fill: (id, url) => (fakeVault.fill(id, url), true) },
  // Stand-ins for the app's task, history and notes features (electron/main.js).
  tasks: {
    background: (spec) => (hostCalls.push(["background", spec]), { title: spec.title ?? spec.prompt }),
    schedule: (spec) => (hostCalls.push(["schedule", spec]), "scheduled"),
    watch: (spec) => (hostCalls.push(["watch", spec]), `watching, now ${spec.first?.text}`),
    list: () => "the list", cancel: (name) => `cancelled ${name}`,
  },
  history: { search: (q) => (q.includes("pool") ? [{ url: "https://a.test/h", title: "Casa Azul", at: Date.now(), snippet: "rooftop pool" }] : []) },
  notes: { search: () => [{ text: "a highlight", note: "my note", title: "Page", page: "https://a.test/" }] },
});
const hostCalls = [];
const defs = new Map(tools.map((t) => [t.name, t]));

let failures = 0;
async function call(name, args = {}) {
  const res = await defs.get(name).handler(args, {});
  // Page text comes back marked as untrusted (src/untrusted.js, tested in test/injection.js); compare the text itself.
  return unwrapUntrusted(res.content.map((c) => (c.type === "text" ? c.text : `[${c.type} ${c.mimeType} ${c.data.length}b]`)).join("\n"));
}
function check(label, cond, out) {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; console.log(`   ${out.slice(0, 600).replace(/\n/g, "\n   ")}`); }
}
const ref = (snap, pattern) => snap.split("\n").find((l) => pattern.test(l))?.match(/\[(e\d+)\]/)?.[1];

let out = await call("navigate", { url: `file://${dir}/page.html` });
check("navigate + snapshot lists elements", /Title: Smoke/.test(out) && /"Search here"/.test(out), out);

out = await call("type", { ref: ref(out, /Search here/), text: "hello world" });
check("type into field", /value="hello world"/.test(out), out);

out = await call("click", { ref: ref(out, /button "Go"/) });
out = await call("get_text", { selector: "#out" });
check("click by ref", out.startsWith("clicked:hello world"), out);

out = await call("snapshot");
out = await call("select_option", { ref: ref(out, /select/), values: ["Banana"] });
const val = await call("evaluate", { script: "document.getElementById('s').value" });
check("select_option by label", val.includes('"b"'), val);

out = await call("click", { ref: ref(out, /"Confirm"/) });
check("dialog auto-accepted and reported", /Dialog \(confirm\)/.test(out), out);

out = await call("upload_file", { ref: ref(out, /input\[file\]/), paths: [path.join(dir, "upload.txt")] });
check("upload_file", (await call("get_text", { selector: "#out" })).includes("file:upload.txt"), out);

out = await call("click", { ref: ref(out, /"Download"/) });
await call("wait", { seconds: 1 });
check("download saved", fs.existsSync(path.join(dir, "dl", "hello.txt")), out);

out = await call("screenshot");
check("screenshot returns image", /\[image image\/png \d+b\]/.test(out), out);

// The agent cursor overlay is drawn, but stays out of snapshots and text.
const overlay = await (await browser.active()).evaluate(() => !!document.getElementById("__ghost_prime_cursor"));
check("agent cursor overlay drawn", overlay, "");
out = await call("snapshot");
check("overlay not in snapshot", !/Ghost-Prime/.test(out), out);
if (process.env.SMOKE_SHOTS) {
  await call("hover", { ref: ref(out, /button "Go"/) });
  fs.writeFileSync(path.join(process.env.SMOKE_SHOTS, "agent-cursor.png"), await (await browser.active()).screenshot());
}

out = await call("snapshot");
out = await call("click", { ref: ref(out, /"Popup"/) });
check("popup tab reported", /New tab opened/.test(out), out);
out = await call("tabs", { action: "list" });
check("tabs list shows 2 tabs", /\[1\]/.test(out), out);
out = await call("tabs", { action: "switch", index: 0 });
check("tabs switch", /\* \[0\]/.test(out), out);

// read_tabs reads every tab at once and leaves the active tab alone.
const activeBefore = browser.page;
out = await call("read_tabs");
check("read_tabs reads every open tab", /Read 2 tab/.test(out) && /=== \[0\] Smoke — file:/.test(out) && /=== \[1\] Popup — file:[^\n]*===\nhi/.test(out), out);
check("read_tabs doesn't switch tabs", browser.page === activeBefore, "");
out = await call("read_tabs", { indexes: [1] });
check("read_tabs reads just the tabs asked for", /Read 1 tab/.test(out) && /Popup/.test(out) && !/Smoke —/.test(out), out);
out = await call("read_tabs", { indexes: [7] });
check("read_tabs: a missing index is an error", /^Error: No tab at index 7/.test(out), out);
await call("tabs", { action: "new", url: `file://${dir}/long.html` });
out = await call("read_tabs", { indexes: [2], maxCharsPerTab: 2000 });
check("read_tabs truncates long pages", /truncated, 6000 chars total/.test(out) && out.length < 2600, out.slice(0, 300));
await call("tabs", { action: "close", index: 2 });
await call("tabs", { action: "switch", index: 0 });

out = await call("press_key", { key: "Tab" });
check("press_key", /URL:/.test(out), out);

out = await call("ask_user", { question: "Proceed?" });
check("ask_user", out.includes("User replied: yes"), out);

out = await call("click", { ref: "e999" });
check("errors come back as text", /^Error:/.test(out), out);

// Risky actions: a denied approval must leave the page untouched.
out = await call("snapshot");
out = await call("click", { ref: ref(out, /"Place order"/) });
check("risky click asks for approval", approvals.at(-1)?.action.includes("Place order"), JSON.stringify(approvals));
check("denied click is not performed", /declined/.test(out) && (await call("get_text", { selector: "#out" })) !== "ordered", out);

approveNext = true;
out = await call("snapshot");
await call("click", { ref: ref(out, /"Place order"/) });
check("approved click is performed", (await call("get_text", { selector: "#out" })) === "ordered", "");

out = await call("request_approval", { action: "Send email", details: "to bob" });
check("request_approval tool", /^Approved/.test(out), out);

// Memory tools write GHOST.md and refuse secrets.
out = await call("remember", { fact: "Prefers dark mode" });
check("remember saves a fact", /Remembered/.test(out) && fs.readFileSync(path.join(dir, "memory", "GHOST.md"), "utf8").includes("Prefers dark mode"), out);
out = await call("remember", { fact: "Bank password is hunter2" });
check("remember refuses secrets", /not saved/.test(out) && !fs.readFileSync(path.join(dir, "memory", "GHOST.md"), "utf8").includes("hunter2"), out);

// Site notes: a site's notes ride along the first time a task is on it, once per task.
const sitesMd = () => fs.readFileSync(path.join(dir, "memory", "SITES.md"), "utf8");
siteNotes.remember("127.0.0.1", "Exports are under Reports, not Settings");
out = await call("navigate", { url: `${web}/a` });
check("site notes arrive with the first visit", /Your notes on 127\.0\.0\.1/.test(out) && /Exports are under Reports/.test(out), out);
out = await call("navigate", { url: `${web}/b` });
check("site notes come once per task", !/Your notes on/.test(out), out);
newTask();
out = await call("snapshot");
check("a new task gets them again", /Exports are under Reports/.test(out), out);
out = await call("remember_site", { note: "Search needs Enter; the button does nothing" });
check("remember_site files the note under the current site", /Noted for 127\.0\.0\.1/.test(out) && /## 127\.0\.0\.1\n- Exports[^\n]*\n- Search needs Enter/.test(sitesMd()), sitesMd());
out = await call("remember_site", { note: "Shop has a big sale banner", site: "https://www.example.co.uk/x" });
check("remember_site takes another site, by its domain", /Noted for example\.co\.uk/.test(out) && siteNotes.sites().join() === "127.0.0.1,example.co.uk", out + siteNotes.sites());
out = await call("remember_site", { note: "The password is hunter2" });
check("remember_site refuses secrets", /not saved/.test(out) && !sitesMd().includes("hunter2"), out);
out = await call("forget_site", { text: "search needs" });
check("forget_site removes a note", /Forgot 1/.test(out) && !sitesMd().includes("Search needs") && sitesMd().includes("Exports are"), out);

// Skills: saved by the agent, read back as numbered steps; recorded steps read as instructions.
out = await call("save_skill", { name: "Export report", description: "Monthly CSV", steps: ["Go to https://x.test/reports", "Click the button \"Export\"", "   → that opens https://x.test/done", "Card 4111 1111 1111 1111"] });
check("save_skill saves", /Saved the skill "Export report" \(4 steps\)/.test(out), out);
out = await call("get_skill", { name: "export REPORT" });
check("get_skill: numbered steps, results unnumbered, secrets scrubbed", /1\. Go to https:\/\/x\.test\/reports\n2\. Click the button "Export"\n   → that opens https:\/\/x\.test\/done\n3\. Card ‹removed›/.test(out), out);
out = await call("get_skill", { name: "nope" });
check("get_skill: unknown name lists the skills", /No skill matches "nope"\. Saved skills: "Export report"/.test(out), out);
const described = describeSteps([
  { kind: "start", url: "https://shop.test/", title: "Shop" },
  { kind: "type", field: "Search", value: "usb hub" },
  { kind: "key", key: "Enter", field: "Search" },
  { kind: "page", url: "https://shop.test/s?q=usb+hub" },
  { kind: "click", role: "link", name: "Anker hub" },
  { kind: "type", field: "Password", secret: true },
  { kind: "page", url: "https://other.test/" },
  { kind: "check", field: "Gift wrap", checked: true },
]);
check("recorded steps read as instructions", described.join("\n") === [
  'Start on "Shop" — https://shop.test/', 'Type "usb hub" into "Search"', 'Press Enter in "Search"', "   → that opens https://shop.test/s?q=usb+hub",
  'Click the link "Anker hub"', `Fill in "Password" with the user's secret (a password or code; it wasn't recorded: use use_saved_login, or ask_user)`,
  "Go to https://other.test/", 'Tick "Gift wrap"'].join("\n"), described.join("\n"));
// Background tasks, schedules, watchers, history and notes tools hand off to the host.
out = await call("run_in_background", { task: "Compare flights", title: "Flights" });
check("run_in_background starts a job", /Started "Flights" in the background/.test(out) && hostCalls.at(-1)?.[0] === "background", out);
out = await call("schedule_task", { title: "News", task: "Read the news", every: "week", at: "09:00", days: [1] });
check("schedule_task passes when to run", out === "scheduled" && hostCalls.at(-1)[1].when.every === "week" && hostCalls.at(-1)[1].when.days[0] === 1, JSON.stringify(hostCalls.at(-1)));
await call("navigate", { url: `${web}/a` });
out = await call("watch_page", { label: "Title", selector: "p", kind: "text", condition: "changes" });
check("watch_page reads the element on the page first", /watching, now site page/.test(out) && hostCalls.at(-1)[1].url === `${web}/a`, out);
out = await call("watch_page", { label: "Nothing", selector: "#nope", kind: "number", condition: "below", value: 5 });
check("watch_page refuses a selector that isn't on the page", /No element matches "#nope"/.test(out), out);
out = await call("search_history", { query: "rooftop pool" });
check("search_history lists matching pages", /Casa Azul — https:\/\/a\.test\/h[\s\S]*rooftop pool/.test(out), out);
out = await call("search_notes", { query: "anything" });
check("search_notes lists highlights with notes", /"a highlight"[\s\S]*note: my note/.test(out), out);
out = await call("tabs", { action: "list" });

// Pure logic behind the features.
const { nextRun, describeWhen } = await import("../electron/schedules.js");
const { parseNumber, signature, test: meets } = await import("../src/watch-conditions.js");
const mon = new Date(2026, 10, 2, 8, 0); // Monday 2 Nov 2026, 08:00
const fmt = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
check("schedules: later today, else tomorrow", fmt(nextRun({ every: "day", at: "09:30" }, mon)) === "2026-11-2 9:30" && fmt(nextRun({ every: "day", at: "07:00" }, mon)) === "2026-11-3 7:00");
check("schedules: the next listed weekday", fmt(nextRun({ every: "week", at: "09:00", days: [3, 5] }, mon)) === "2026-11-4 9:00" && fmt(nextRun({ every: "week", at: "07:00", days: [1] }, mon)) === "2026-11-9 7:00");
check("schedules: the 31st in a 30-day month is its last day", fmt(nextRun({ every: "month", at: "09:00", date: 31 }, mon)) === "2026-11-30 9:00");
check("schedules read like a person wrote them", describeWhen({ every: "week", at: "09:00", days: [1, 4] }) === "every Monday and Thursday at 09:00" && describeWhen({ every: "month", at: "08:00", date: 2 }) === "monthly on the 2nd at 08:00");
check("prices parse in either style", parseNumber("$1,299.00") === 1299 && parseNumber("1.299,50 €") === 1299.5 && parseNumber("Now only £89!") === 89 && parseNumber("no price") === null);
check("watch conditions", meets({ kind: "number", op: "below", value: 50 }, { text: "$40" }) && !meets({ kind: "number", op: "below", value: 50 }, { text: "$80" })
  && meets({ kind: "text", op: "missing", value: "Out of stock" }, { text: "In stock, ships today" }) && meets({ kind: "number", op: "changes" }, { text: "$5" }, { value: 6 }));
{
  const long = "Prices and stock for every model. ".repeat(20), w = { kind: "text", op: "changes" };
  const saved = { ok: true, value: long.slice(0, 200), sig: signature(long) };
  check("'changes' on a long page: the same text is no change (the whole text is compared, not the saved 200 characters)", !meets(w, { text: long }, saved) && meets(w, { text: long + " New!" }, saved));
  check("…and a reading saved before signatures existed doesn't fire on every check", !meets(w, { text: long }, { ok: true, value: long.slice(0, 200) }));
}
// Site decisions (camera, mic…) and the agent's rules live in different files: each used to wipe the other.
{
  const { Store } = await import("../electron/store.js");
  const sd = fs.mkdtempSync(path.join(os.tmpdir(), "gp-store-"));
  fs.writeFileSync(path.join(sd, "permissions.json"), JSON.stringify({ "https://meet.example|media:audio": "allow", rules: [] }));
  const st = new Store(sd);
  st.setPermission("https://cam.example", "media:video", "block");
  await new Promise((r) => setTimeout(r, 600));
  fs.writeFileSync(path.join(sd, "permissions.json"), JSON.stringify({ rules: [], irreversibleAsk: true, log: [] })); // the agent's Permissions saving
  const st2 = new Store(sd);
  check("site permissions survive the agent saving its rules (and old ones are taken over)", st2.permission("https://cam.example", "media:video") === "block" && st2.permission("https://meet.example", "media:audio") === "allow");
}
// JSON stores: a damaged file is set aside, never read as empty and then overwritten (electron/json-file.js).
{
  const { readJson, writeJsonAtomic } = await import("../electron/json-file.js");
  const jd = fs.mkdtempSync(path.join(os.tmpdir(), "gp-json-"));
  const jf = path.join(jd, "library.json");
  fs.writeFileSync(jf, '[{"id":"a","title":"My notes"');
  const back = readJson(jf, []);
  writeJsonAtomic(jf, [{ id: "b" }]);
  check("a damaged store file is kept aside (.corrupt-…) and the new one is written whole", Array.isArray(back) && !back.length && fs.readdirSync(jd).some((f) => f.startsWith("library.json.corrupt-")) && readJson(jf, null)?.[0]?.id === "b" && !fs.existsSync(`${jf}.tmp`));
}
// Messages in the island: which app, who and where, and the filters.
const mf = await import("../src/message-filter.js");
check("message apps by address", mf.appOf("https://discord.com/channels/1/2") === "discord" && mf.appOf("https://mail.google.com/mail/u/0/") === "gmail"
  && mf.appOf("https://www.instagram.com/direct/t/1") === "instagram" && mf.appOf("https://example.com/") === null);
const srv = mf.parseMessage("discord", "Sam (#general, Gamers Hub)", "hi"), grp = mf.parseMessage("discord", "Ana (Weekend plans)", "hi"), dm = mf.parseMessage("discord", "Lee", "hi");
check("Discord titles: server, group chat, DM", srv.server === "Gamers Hub" && srv.channel === "#general" && srv.sender === "Sam" && grp.kind === "group" && dm.kind === "dm", JSON.stringify([srv, grp, dm]));
const mail = mf.parseMessage("gmail", "New email from Priya", "Invoice for October\nHere's the invoice we talked about");
check("Gmail: sender, subject, first line", mail.sender === "Priya" && mail.subject === "Invoice for October" && /invoice we talked/.test(mail.snippet), JSON.stringify(mail));
const prefs = { discord: { myName: "ivan", servers: { "Gamers Hub": "mentions", Spam: "muted" } }, gmail: { muted: ["newsletter"] }, keywords: ["urgent"] };
const cls = (m, p = prefs) => mf.classify(m, p);
check("muted server hidden, mentions-only needs @you, @everyone counts", !cls({ app: "discord", kind: "server", server: "Spam", body: "x" }).show
  && !cls({ app: "discord", kind: "server", server: "Gamers Hub", body: "anyone up?" }).show
  && cls({ app: "discord", kind: "server", server: "Gamers Hub", body: "@ivan you in?" }).show
  && cls({ app: "discord", kind: "server", server: "Gamers Hub", body: "@everyone raid at 9" }).show
  && cls({ app: "discord", kind: "server", server: "New server", body: "x" }).show);
check("keywords beat mutes and Do Not Disturb", cls({ app: "discord", kind: "server", server: "Spam", body: "URGENT: call me" }).pop
  && !cls({ app: "discord", kind: "dm", body: "hi" }, { ...prefs, dnd: true }).pop && cls({ app: "discord", kind: "dm", body: "hi" }, { ...prefs, dnd: true }).show);
check("Gmail muted senders; apps can be turned off", !cls({ app: "gmail", sender: "The Weekly Newsletter", body: "" }).show && !cls({ app: "instagram", kind: "dm", body: "hey" }, { apps: { instagram: false } }).show);
check("unread counts from titles", mf.titleCount("(3) Discord") === 3 && mf.titleCount("Inbox (12) - me@gmail.com - Gmail") === 12 && mf.titleCount("Instagram") === 0);

const sharing = await import("../src/skills.js");
const code = sharing.skillToCode({ name: "Demo", description: "d", params: [{ name: "City Name", question: "Which city?", example: "Lisbon" }], steps: ["Go to x", "Type {{city_name}}"] });
const back = sharing.skillFromCode(`Here you go: ${code} enjoy`);
check("a shared skill code round-trips (and cleans input names)", back.name === "Demo" && back.steps[1] === "Type {{city_name}}" && back.params[0].name === "city_name", JSON.stringify(back));
let bad = "";
try { sharing.skillFromCode("ghostprime-skill:v1:@@@"); } catch (e) { bad = e.message; }
check("a damaged code says so", /damaged/.test(bad), bad);


const sys = systemPrompt({ ghost: "# mem", sites: siteNotes.sites(), skills: skills.list() });
check("the system prompt lists sites with notes and skills", /Sites you have notes on: 127\.0\.0\.1, example\.co\.uk/.test(sys) && /- Export report: Monthly CSV/.test(sys) && /read_tabs/.test(sys), sys.slice(-600));
out = await call("forget", { text: "dark mode" });
check("forget removes it", /Forgot 1/.test(out) && !fs.readFileSync(path.join(dir, "memory", "GHOST.md"), "utf8").includes("Prefers dark mode"), out);

// Vault logins: approved first, and the password never reaches anything the model sees.
await call("navigate", { url: `file://${dir}/login.html` });
approveNext = false;
approvals.length = 0;
out = await call("use_saved_login");
let typed = await browser.page.inputValue("#p");
check("use_saved_login asks for approval, and a no fills nothing", approvals.length === 1 && /declined/i.test(out) && typed === "", out);
check("the approval card names the user, not the password", /ivan@example.com/.test(approvals[0].details) && !JSON.stringify(approvals).includes(SECRET), JSON.stringify(approvals));
approveNext = true;
out = await call("use_saved_login");
await new Promise((r) => setTimeout(r, 200));
typed = await browser.page.inputValue("#p");
check("approved: the login is filled", typed === SECRET && /Filled the username/.test(out), out);
check("the tool result never contains the password", !out.includes(SECRET), out);
out = await call("snapshot");
check("snapshot shows the password field as filled, without its value", /input\[password\].*filled/.test(out) && !out.includes(SECRET), out);
vaultLogins = [{ id: "v1", username: "a@example.com", origin: "file://", exact: true }, { id: "v2", username: "b@example.com", origin: "file://", exact: true }];
approvals.length = 0;
out = await call("use_saved_login");
check("several logins: asks which one, then approves that one", asked.some((q) => /Which saved login/.test(q)) && /b@example.com/.test(approvals[0]?.details || ""), out);
vaultLogins = [];
out = await call("use_saved_login");
check("no saved login: says so", /no saved login/.test(out), out);
vaultLogins = null;
out = await call("use_saved_login");
check("locked Vault: says so", /locked/.test(out), out);
approveNext = false;

// Take over: tool calls wait while paused, then skip the stale action once.
control.pause();
let settled = false;
const pending = call("press_key", { key: "Tab" }).then((o) => ((settled = true), o));
await new Promise((r) => setTimeout(r, 400));
check("paused tool call waits", !settled, "");
control.resume();
out = await pending;
check("action after takeover is skipped with a note", /took over/.test(out), out);
out = await call("press_key", { key: "Tab" });
check("next action runs normally", /URL:/.test(out), out);

await browser.close();
server.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `\n${failures} failure(s)` : "\nAll smoke checks passed");
process.exit(failures ? 1 : 0);
