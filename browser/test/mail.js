// Unit tests for the mail checker's pure logic (electron/mail-core.js), without Electron or a browser:
// reading the page title, tidying rows, what is new since the last check, quiet hours and mute, when a
// check may run, and the words of the notification, the island moment and the read-aloud.
//   node test/mail.js
import assert from "node:assert/strict";
import {
  DEFAULTS, cleanMail, parseTitle, normaliseRows, rowKey, threadHex, diffNew, mergeSeen,
  inQuietHours, muteUntil, isMuted, intervalMs, nextDelayMs, shouldCheck, shouldAlert,
  notificationText, islandLine, speechText, accountUrl, threadUrl, probeVerdict, statusOf, isGmailUrl,
  badgeText, totalUnread, agentText, mailBase,
} from "../electron/mail-core.js";
import { classify } from "../src/permissions.js";
import { PLAN_TOOLS } from "../src/agent-mode.js";

let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`  ok  ${name}`); };
const at = (h, m = 0) => new Date(2026, 11, 14, h, m, 0);

check("the title gives the count and the account", () => {
  assert.deepEqual(parseTitle("Inbox (3) - ada@example.test - Gmail"), { gmail: true, count: 3, account: "ada@example.test", label: "Inbox" });
  assert.equal(parseTitle("Inbox (1,234) - ada@example.test - Gmail").count, 1234);
  assert.equal(parseTitle("Inbox (1.234) - ada@example.test - Gmail").count, 1234);
  assert.equal(parseTitle("Inbox (3) - ada@example.test - Gmail").count, 3);
});
check("no number in the title means nothing unread", () => {
  assert.equal(parseTitle("Inbox - ada@example.test - Gmail").count, 0);
});
check("other labels and languages keep their own count", () => {
  const t = parseTitle("Postvak IN (7) - ada@example.test - Gmail");
  assert.equal(t.count, 7); assert.equal(t.label, "Postvak IN");
});
check("a title that is not Gmail is not read", () => {
  assert.equal(parseTitle("Welcome to Mail").gmail, false);
  assert.equal(parseTitle("").gmail, false);
  assert.equal(parseTitle(null).gmail, false);
  assert.equal(parseTitle("Inbox (3) - a@b.test - Somewhere Else").gmail, false);
});
check("a thread title (a subject, not a count) has no count", () => {
  const t = parseTitle("Lunch on Thursday? - ada@example.test - Gmail");
  assert.equal(t.gmail, true); assert.equal(t.count, 0); assert.equal(t.label, "Lunch on Thursday?");
});
check("a Workspace title ending in Mail still counts", () => {
  assert.equal(parseTitle("Inbox (2) - ada@corp.test - Corp Mail").gmail, false); // only Gmail or Mail
  assert.equal(parseTitle("Inbox (2) - ada@corp.test - Mail").count, 2);
});

check("settings have calm defaults and are cleaned", () => {
  assert.equal(DEFAULTS.on, true); assert.equal(DEFAULTS.everyMinutes, 10); assert.equal(DEFAULTS.readAloud, false); assert.equal(DEFAULTS.whenClosed, true);
  const c = cleanMail({ everyMinutes: 1, quiet: { from: "25:00", to: "07:00" }, accounts: [{ index: 0, email: "a@b.test" }, { index: "x" }, { index: 9 }], mutedUntil: "soon", notify: "yes" });
  assert.equal(c.everyMinutes, 5, "never faster than 5 minutes");
  assert.deepEqual(c.quiet, { from: null, to: null }, "a quiet window needs both ends, and real times");
  assert.deepEqual(c.accounts, [{ index: 0, email: "a@b.test" }]);
  assert.equal(c.mutedUntil, 0);
  assert.equal(c.notify, true);
  assert.equal(cleanMail({ everyMinutes: 9999 }).everyMinutes, 120);
  assert.equal(cleanMail(undefined).everyMinutes, 10);
  assert.deepEqual(cleanMail({ quiet: { from: "22:00", to: "07:30" } }).quiet, { from: "22:00", to: "07:30" });
});
check("the checker can be muted but never switched off by cleaning", () => {
  assert.equal(cleanMail({ on: false }).on, true, "it is part of the browser");
});

check("quiet hours wrap past midnight", () => {
  const q = { from: "22:00", to: "07:00" };
  assert.equal(inQuietHours(at(23, 30), q), true);
  assert.equal(inQuietHours(at(3), q), true);
  assert.equal(inQuietHours(at(7), q), false, "the end is when it is over");
  assert.equal(inQuietHours(at(12), q), false);
  assert.equal(inQuietHours(at(22), q), true, "the start is when it begins");
});
check("quiet hours within one day, and off", () => {
  assert.equal(inQuietHours(at(13), { from: "12:00", to: "14:00" }), true);
  assert.equal(inQuietHours(at(15), { from: "12:00", to: "14:00" }), false);
  assert.equal(inQuietHours(at(3), { from: null, to: null }), false);
  assert.equal(inQuietHours(at(3), { from: "09:00", to: "09:00" }), false, "an empty window is no window");
  assert.equal(inQuietHours(at(3), undefined), false);
});

check("mute for an hour, until tomorrow, off, or not at all", () => {
  const now = at(21, 15).getTime();
  assert.equal(muteUntil("hour", now), now + 3_600_000);
  assert.equal(muteUntil("tomorrow", now), new Date(2026, 11, 15, 8, 0, 0).getTime());
  assert.equal(muteUntil("tomorrow", at(6).getTime()), new Date(2026, 11, 14, 8, 0, 0).getTime(), "before 8 it means this morning");
  assert.equal(muteUntil("off", now), -1);
  assert.equal(muteUntil("none", now), 0);
  assert.equal(isMuted({ mutedUntil: now + 1 }, now), true);
  assert.equal(isMuted({ mutedUntil: now }, now), false);
  assert.equal(isMuted({ mutedUntil: -1 }, now), true);
  assert.equal(isMuted({ mutedUntil: 0 }, now), false);
});

check("the interval is the setting, slower on battery, never faster than 5 minutes", () => {
  assert.equal(intervalMs({ everyMinutes: 10 }, { onBattery: false }), 600_000);
  assert.equal(intervalMs({ everyMinutes: 10 }, { onBattery: true }), 20 * 60_000);
  assert.equal(intervalMs({ everyMinutes: 30 }, { onBattery: true }), 30 * 60_000, "a slower setting stays");
});
check("failures back the next check off, up to an hour", () => {
  const s = { everyMinutes: 10 };
  assert.equal(nextDelayMs(s, { failures: 0 }), 600_000);
  assert.equal(nextDelayMs(s, { failures: 1 }), 1_200_000);
  assert.equal(nextDelayMs(s, { failures: 2 }), 2_400_000);
  assert.equal(nextDelayMs(s, { failures: 3 }), 3_600_000);
  assert.equal(nextDelayMs(s, { failures: 9 }), 3_600_000);
});

const base = { now: 1_000_000_000, lastAt: 0, settings: cleanMail({}), onBattery: false, failures: 0, locked: false, gaming: false, busy: false, tabs: 0, force: false };
check("a check is due when the interval has passed", () => {
  assert.deepEqual(shouldCheck({ ...base, lastAt: base.now - 700_000 }), { run: true, source: "hidden", reason: "due" });
  assert.deepEqual(shouldCheck({ ...base, lastAt: base.now - 60_000 }), { run: false, source: "hidden", reason: "not-due" });
  assert.equal(shouldCheck({ ...base, lastAt: 0 }).run, true, "the very first one");
});
check("never while locked, gaming, or another check runs; not even when forced", () => {
  for (const [k, reason] of [["locked", "locked"], ["gaming", "gaming"], ["busy", "busy"]]) {
    assert.deepEqual(shouldCheck({ ...base, [k]: true }), { run: false, source: "hidden", reason });
    assert.equal(shouldCheck({ ...base, [k]: true, force: true }).run, false);
  }
});
check("with a Gmail tab open it reads the tab and never opens a hidden window", () => {
  const r = shouldCheck({ ...base, tabs: 1, lastAt: base.now - 40_000 });
  assert.deepEqual(r, { run: true, source: "tab", reason: "due" });
  assert.equal(shouldCheck({ ...base, tabs: 1, lastAt: base.now - 5_000 }).run, false, "reading a tab is cheap but not constant");
  assert.equal(shouldCheck({ ...base, tabs: 2, force: true, lastAt: base.now - 1000 }).source, "tab");
});
check("the 'check when Gmail is closed' switch holds only the hidden check", () => {
  const s = cleanMail({ whenClosed: false });
  assert.deepEqual(shouldCheck({ ...base, settings: s }), { run: false, source: "hidden", reason: "closed-off" });
  assert.equal(shouldCheck({ ...base, settings: s, force: true }).run, true, "the refresh button still asks");
  assert.equal(shouldCheck({ ...base, settings: s, tabs: 1 }).run, true);
});
check("backoff and battery stretch the wait, force skips it", () => {
  assert.equal(shouldCheck({ ...base, lastAt: base.now - 700_000, onBattery: true }).run, false);
  assert.equal(shouldCheck({ ...base, lastAt: base.now - 700_000, failures: 1 }).run, false);
  assert.equal(shouldCheck({ ...base, lastAt: base.now - 700_000, failures: 1, force: true }).run, true);
});

const mk = (o) => ({ threadId: "18c2", sender: "Ada", senderEmail: "ada@x.test", subject: "Hi", snippet: "", time: "t", ...o });
check("rows are tidied and capped", () => {
  const rows = normaliseRows([
    { threadId: "18c2a0f0a1b2c3d4", sender: "  Grace   Hopper ", senderEmail: "GRACE@navy.test", subject: " Compiler\n notes ", snippet: " - The wire", time: "Mon", timeText: "5:01 PM" },
    { threadId: "", sender: "", senderEmail: "", subject: "", snippet: "", time: "" },
    { threadId: "x", sender: "A".repeat(500), subject: "S".repeat(500), snippet: "N".repeat(900) },
  ]);
  assert.equal(rows.length, 2, "a row with nothing in it goes");
  assert.equal(rows[0].sender, "Grace Hopper");
  assert.equal(rows[0].subject, "Compiler notes");
  assert.equal(rows[0].snippet, "The wire");
  assert.equal(rows[0].senderEmail, "grace@navy.test");
  assert.equal(rows[0].timeText, "5:01 PM");
  assert.ok(rows[1].sender.length <= 80 && rows[1].subject.length <= 160 && rows[1].snippet.length <= 200);
  assert.deepEqual(normaliseRows(null), []);
  assert.deepEqual(normaliseRows("nope"), []);
});
check("a row without a sender name uses the address, one without a subject says so", () => {
  const [r] = normaliseRows([{ senderEmail: "bob@x.test", snippet: "hey" }]);
  assert.equal(r.sender, "bob@x.test"); assert.equal(r.subject, "(no subject)");
});
check("thread ids become the form Gmail's address bar takes", () => {
  assert.equal(threadHex({ legacy: "18c2a0f0a1b2c3d4" }), "18c2a0f0a1b2c3d4");
  assert.equal(threadHex({ id: "#thread-f:1812345678901234567" }), BigInt("1812345678901234567").toString(16));
  assert.equal(threadHex({ id: "thread-f:255" }), "ff");
  assert.equal(threadHex({ legacy: "zz-not hex", id: "" }), "", "never a made-up address");
  assert.equal(threadHex({}), "");
});
check("a row's key is its thread, else sender, subject and time", () => {
  assert.equal(rowKey(mk({ threadId: "abc" }), 0), "0:abc");
  assert.equal(rowKey(mk({ threadId: "" }), 1), "1:ada@x.test|hi|t");
  assert.notEqual(rowKey(mk({ threadId: "" }), 0), rowKey(mk({ threadId: "", subject: "Other" }), 0));
});
check("what is new is what was not seen before", () => {
  const a = mk({ threadId: "a" }), b = mk({ threadId: "b", subject: "B" });
  assert.deepEqual(diffNew(new Set(["0:a"]), [a, b], 0).map((r) => r.threadId), ["b"]);
  assert.deepEqual(diffNew(new Set(["0:a", "0:b"]), [a, b], 0), []);
});
check("the first look at an account announces nothing", () => {
  assert.deepEqual(diffNew(null, [mk({ threadId: "a" })], 0), []);
  assert.deepEqual(diffNew(undefined, [mk({ threadId: "a" })], 0), []);
});
check("the same mail on another account is still new there", () => {
  assert.equal(diffNew(new Set(["0:a"]), [mk({ threadId: "a" })], 1).length, 1);
  assert.equal(diffNew(new Set(["1:a"]), [mk({ threadId: "a" })], 1).length, 0);
});
check("the seen list keeps what it saw, and stays short", () => {
  const s = mergeSeen(["0:a"], [mk({ threadId: "b" })], 0, 3);
  assert.deepEqual([...s], ["0:a", "0:b"]);
  const t = mergeSeen(s, [mk({ threadId: "c" }), mk({ threadId: "d" })], 0, 3);
  assert.deepEqual([...t], ["0:b", "0:c", "0:d"], "the oldest go first");
  assert.deepEqual([...mergeSeen(null, [], 0, 3)], []);
});

check("one new mail names the sender; several are one notification", () => {
  const one = notificationText([mk({ sender: "Grace Hopper", subject: "Compiler notes" })]);
  assert.deepEqual(one, { title: "Grace Hopper", body: "Compiler notes" });
  const three = notificationText([mk({ sender: "Grace Hopper", subject: "Compiler notes" }), mk({ sender: "Alan Turing", subject: "Lunch?" }), mk({ sender: "Payroll", subject: "Payslip" })]);
  assert.equal(three.title, "3 new mails");
  assert.equal(three.body, "Grace Hopper: Compiler notes\nAlan Turing: Lunch?\nPayroll: Payslip");
  const five = notificationText(Array.from({ length: 5 }, (_, i) => mk({ sender: `S${i}`, subject: `T${i}` })));
  assert.equal(five.title, "5 new mails");
  assert.match(five.body, /\+2 more$/);
  assert.equal(five.body.split("\n").length, 4);
});
check("the island line is short", () => {
  assert.deepEqual(islandLine([mk({ sender: "Grace Hopper", subject: "Compiler notes" })]), { sender: "New mail", where: "Gmail", preview: "Grace Hopper: Compiler notes" });
  assert.deepEqual(islandLine([mk({ sender: "A", subject: "x" }), mk({ sender: "B", subject: "y" })]), { sender: "2 new mails", where: "Gmail", preview: "A: x +1" });
});
check("read-aloud says the sender and the subject, nothing else", () => {
  const t = speechText([mk({ sender: "Grace Hopper", subject: "Compiler notes", snippet: "SECRET SNIPPET" })]);
  assert.equal(t, "New mail from Grace Hopper: Compiler notes.");
  assert.ok(!/SECRET/.test(t));
  const m = speechText([mk({ sender: "A", subject: "x" }), mk({ sender: "B", subject: "y" }), mk({ sender: "C", subject: "z" }), mk({ sender: "D", subject: "w" })]);
  assert.match(m, /^4 new mails\. From A: x\. From B: y\. From C: z\. And 1 more\.$/);
});
check("text from mail never carries control characters into a notification", () => {
  const t = notificationText([mk({ sender: "Eve\u0007‮", subject: "Hi\r\nthere" })]);
  assert.ok(!/[\u0000-\u0008\u000b-\u001f‮]/.test(t.title + t.body), JSON.stringify(t));
});

check("alerts honour on/off, mute, quiet hours and the Gmail tab you are looking at", () => {
  const s = cleanMail({ readAloud: true });
  const now = at(12).getTime();
  assert.deepEqual(shouldAlert({ settings: s, now, viewing: false }), { notify: true, island: true, speak: true });
  assert.deepEqual(shouldAlert({ settings: { ...s, notify: false }, now, viewing: false }), { notify: false, island: false, speak: false });
  assert.deepEqual(shouldAlert({ settings: { ...s, mutedUntil: now + 5 }, now, viewing: false }), { notify: false, island: false, speak: false });
  assert.deepEqual(shouldAlert({ settings: { ...s, quiet: { from: "11:00", to: "13:00" } }, now, viewing: false }), { notify: false, island: false, speak: false });
  assert.deepEqual(shouldAlert({ settings: s, now, viewing: true }), { notify: false, island: false, speak: false });
  assert.deepEqual(shouldAlert({ settings: cleanMail({}), now, viewing: false }), { notify: true, island: true, speak: false }, "read-aloud is off by default");
});

check("addresses: an account, a thread, the inbox when the thread is unknown", () => {
  assert.equal(accountUrl("https://mail.google.com", 1), "https://mail.google.com/mail/u/1/#inbox");
  assert.equal(threadUrl("https://mail.google.com", 1, "18c2a0f0a1b2c3d4"), "https://mail.google.com/mail/u/1/#inbox/18c2a0f0a1b2c3d4");
  assert.equal(threadUrl("https://mail.google.com", 0, ""), "https://mail.google.com/mail/u/0/#inbox");
  assert.equal(threadUrl("https://mail.google.com", 0, "no spaces/allowed"), "https://mail.google.com/mail/u/0/#inbox");
});
check("the base can be changed for tests only through GP_MAIL_BASE", () => {
  assert.equal(mailBase({}), "https://mail.google.com");
  assert.equal(mailBase({ GP_MAIL_BASE: "http://127.0.0.1:9999/" }), "http://127.0.0.1:9999");
  assert.equal(mailBase({ GP_MAIL_BASE: "javascript:alert(1)" }), "https://mail.google.com");
});
check("a Gmail tab is told by its address, with the account", () => {
  const b = "https://mail.google.com";
  assert.deepEqual(isGmailUrl("https://mail.google.com/mail/u/1/#inbox", b), { index: 1 });
  assert.deepEqual(isGmailUrl("https://mail.google.com/mail/u/0/", b), { index: 0 });
  assert.deepEqual(isGmailUrl("https://mail.google.com/mail/", b), { index: 0 });
  assert.equal(isGmailUrl("https://mail.google.com.evil.test/mail/u/0/", b), null);
  assert.equal(isGmailUrl("https://google.com/", b), null);
  assert.equal(isGmailUrl("not a url", b), null);
  assert.deepEqual(isGmailUrl("http://127.0.0.1:5000/mail/u/2/", "http://127.0.0.1:5000"), { index: 2 });
});
check("probing accounts stops at the first redirect to somewhere else", () => {
  const b = "https://mail.google.com";
  assert.equal(probeVerdict(b, 1, "https://mail.google.com/mail/u/1/#inbox"), "ok");
  assert.equal(probeVerdict(b, 2, "https://mail.google.com/mail/u/0/"), "stop", "sent back to an earlier account");
  assert.equal(probeVerdict(b, 0, "https://accounts.google.com/v3/signin/identifier"), "signed-out");
  assert.equal(probeVerdict(b, 0, "https://accounts.google.com/ServiceLogin?x=1"), "signed-out");
  assert.equal(probeVerdict(b, 0, "http://127.0.0.1:1/signin"), "stop");
  assert.equal(probeVerdict(b, 0, ""), "stop");
});

check("a reading becomes a status", () => {
  assert.equal(statusOf({ kind: "inbox", count: 3, rows: [{}], confidence: 1 }), "ok");
  assert.equal(statusOf({ kind: "inbox", count: 0, rows: [], confidence: 0.8 }), "ok");
  assert.equal(statusOf({ kind: "signed-out", confidence: 1 }), "signed-out");
  assert.equal(statusOf({ kind: "unknown", confidence: 0 }), "unreadable");
  assert.equal(statusOf({ kind: "loading" }), "unreadable");
  assert.equal(statusOf({ kind: "inbox", count: null, rows: [], confidence: 0.2 }), "unreadable");
  assert.equal(statusOf(null), "unreadable");
});

check("the badge is a number, 99+ at most, nothing at zero", () => {
  assert.equal(badgeText(0), ""); assert.equal(badgeText(7), "7"); assert.equal(badgeText(99), "99"); assert.equal(badgeText(100), "99+");
  assert.equal(badgeText(null), ""); assert.equal(badgeText(-2), "");
});
check("the total counts accounts that read fine and ignores the rest", () => {
  assert.equal(totalUnread([{ status: "ok", count: 3 }, { status: "ok", count: 2 }, { status: "signed-out", count: 9 }, { status: "unreadable", count: 4 }]), 5);
  assert.equal(totalUnread([]), 0);
});

check("the agent gets counts and the newest few, as plain text", () => {
  const txt = agentText({ accounts: [
    { index: 0, email: "ada@example.test", status: "ok", count: 12, checkedAt: 1000, rows: [mk({ sender: "Grace", subject: "Notes", snippet: "wire", timeText: "5:01 PM" }), mk({ sender: "Alan", subject: "Lunch" })] },
    { index: 1, email: "work@example.test", status: "signed-out", count: null, rows: [] },
  ] }, { now: 1000 + 120_000, perAccount: 1 });
  assert.match(txt, /ada@example\.test: 12 unread/);
  assert.match(txt, /Grace — Notes — wire/);
  assert.ok(!/Alan/.test(txt), "only the newest per account");
  assert.match(txt, /work@example\.test: signed out/);
  assert.match(txt, /checked 2 min ago/);
  assert.match(agentText({ accounts: [] }, { now: 1 }), /No mail account has been read yet/);
});

check("check_mail is read-only and gated as a read of Gmail", () => {
  assert.equal(PLAN_TOOLS.has("check_mail"), true);
  const c = classify("check_mail", {});
  assert.equal(c.category, "read");
});

console.log(`\n${n} checks passed`);
