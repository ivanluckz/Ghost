// The mail checker's page reader (readGmailPage in electron/mail-core.js) run against fixture pages in a
// real headless Chromium, never the real Gmail: the classic inbox markup, two accounts, a signed-out page,
// a page that only looks a bit like Gmail, and markup that has drifted (renamed classes).
//   node test/mail-reader.js
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readerScript, readGmailPage, parseTitle, normaliseRows, statusOf } from "../electron/mail-core.js";
import { startGmailFixture, inboxPage, mail, lookalikePage } from "./fixtures/gmail-fixture.js";

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`  ok  ${name}`); };

const fx = await startGmailFixture();
// Whichever headless Chromium this machine has (GP_TEST_CHROME to choose one).
import fs from "node:fs";
import os from "node:os";
const exe = [process.env.GP_TEST_CHROME, `${os.homedir()}/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell`, "/usr/bin/google-chrome"].find((p) => p && fs.existsSync(p));
const browser = await chromium.launch(exe ? { executablePath: exe, args: ["--no-sandbox"] } : {});
const page = await browser.newPage();
const read = async (path) => { await page.goto(fx.base + path); return page.evaluate(readerScript()); };
const readHtml = async (html) => { await page.setContent(html); return page.evaluate(readerScript()); };

try {
  await check("an inbox gives the count, the account and the unread rows only", async () => {
    const r = await read("/mail/u/0/");
    assert.equal(r.kind, "inbox");
    assert.equal(r.count, 2);
    assert.equal(r.account, "ada@example.test");
    assert.equal(r.rows.length, 2, "the read row is not listed");
    assert.equal(r.confidence, 1);
    const rows = normaliseRows(r.rows);
    assert.deepEqual(rows[0], { threadId: "18c2a0f0a1b2c3d4", sender: "Grace Hopper", senderEmail: "grace@navy.test", subject: "Compiler notes",
      snippet: "The nanosecond wire is attached", time: "Mon, Dec 14, 2026, 5:01 PM", timeText: "5:01 PM" });
    assert.equal(rows[1].sender, "Alan Turing");
    assert.equal(statusOf(r), "ok");
  });
  await check("the second account reads on its own", async () => {
    const r = await read("/mail/u/1/");
    assert.equal(r.account, "ada.work@example.test");
    assert.equal(r.count, 1);
    assert.equal(normaliseRows(r.rows)[0].subject, "Your payslip is ready");
  });
  await check("an empty inbox is a calm zero, not an error", async () => {
    fx.state.accounts[1].unread = [];
    const r = await read("/mail/u/1/");
    assert.equal(r.kind, "inbox"); assert.equal(r.count, 0); assert.equal(r.rows.length, 0);
    assert.equal(statusOf(r), "ok");
    assert.ok(r.confidence >= 0.8);
  });
  await check("a count above the rows listed (a long inbox) still reads", async () => {
    fx.state.accounts[0].count = 120;
    fx.state.accounts[0].unread = Array.from({ length: 20 }, (_, i) => mail(`18c2a0f0a1b2${String(i).padStart(4, "0")}`, `Sender ${i}`, `s${i}@x.test`, `Subject ${i}`, "snippet"));
    const r = await read("/mail/u/0/");
    assert.equal(r.count, 120); assert.equal(r.rows.length, 20); assert.equal(r.confidence, 1);
  });
  await check("the signed-out page is recognised, with no rows", async () => {
    fx.state.signedOut = true;
    const r = await read("/mail/u/0/");
    assert.equal(r.kind, "signed-out"); assert.equal(r.rows.length, 0);
    assert.equal(statusOf(r), "signed-out");
  });
  await check("a page that only mentions mail is unknown, not Gmail", async () => {
    const r = await readHtml(lookalikePage());
    assert.equal(r.kind, "unknown"); assert.equal(statusOf(r), "unreadable");
  });
  await check("a Gmail that is still loading is not an error", async () => {
    const r = await readHtml(`<!doctype html><title>Gmail</title><div id="loading">Loading Gmail…</div>`);
    assert.equal(r.kind, "loading"); assert.equal(statusOf(r), "unreadable");
  });
  fx.state.signedOut = false; fx.state.accounts[0].count = undefined;
  await check("a mail open in the tab is 'other', so the last list is kept", async () => {
    const r = await read("/thread#inbox/18c2a0f0a1b2c3d4");
    assert.equal(r.kind, "other"); assert.equal(statusOf(r), "other");
  });
  await check("drifted markup: renamed row classes read as 'could not read', never as zero mail", async () => {
    const html = inboxPage({ email: "ada@example.test", unread: [mail("18c2a0f0a1b2c3d4", "Grace", "g@x.test", "Hi", "there")], count: 1 })
      .replaceAll("zE", "qq").replaceAll("yO", "ww").replaceAll("zF", "zz");
    const r = await readHtml(html);
    assert.equal(r.count, 1, "the title still says one");
    assert.equal(r.rows.length, 0);
    assert.ok(r.notes.some((x) => /rows: none/.test(x)), r.notes.join());
    assert.ok(r.confidence < 1);
  });
  await check("drifted markup: renamed sender and subject classes fall back, with notes", async () => {
    const html = inboxPage({ email: "ada@example.test", unread: [mail("18c2a0f0a1b2c3d4", "Grace", "g@x.test", "Hi there", "snip")], count: 1 })
      .replaceAll("yW", "pp").replaceAll("y6", "uu").replaceAll("bog", "bb");
    const r = await readHtml(html);
    const rows = normaliseRows(r.rows);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].senderEmail, "g@x.test");
    assert.ok(r.notes.length > 0);
  });
  await check("a hostile page cannot make the reader throw", async () => {
    const r = await readHtml(`<!doctype html><title>Inbox (1) - a@b.test - Gmail</title><table><tr class="zA zE"><td></td></tr></table>`);
    assert.ok(["inbox", "unknown"].includes(r.kind));
    const r2 = await page.evaluate(`(${readGmailPage})(null, ${parseTitle})`);
    assert.equal(r2.kind, "unknown"); assert.ok(r2.notes.join().includes("reader error"));
  });
  await check("text is capped and has no control characters", async () => {
    const r = await readHtml(inboxPage({ email: "a@b.test", unread: [mail("18c2a0f0a1b2c3d4", "E\u0007ve", "e@x.test", "S".repeat(900), "N".repeat(900))], count: 1 }));
    assert.ok(r.rows[0].subject.length <= 240 && r.rows[0].snippet.length <= 300);
    assert.ok(!/[\u0000-\u001f]/.test(r.rows[0].sender));
  });
} finally {
  await browser.close();
  await fx.close();
}
console.log(`\n${n} checks passed`);
