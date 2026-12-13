// A fake Gmail for the mail checker's tests (never the real one). It serves the classic inbox markup
// (tr.zA.zE unread rows, tr.zA.yO read rows) at /mail/u/N/, two accounts by default, and a
// signed-out page; the test changes `fixture.state` and the next read sees it.
//   const fx = await startGmailFixture();  fx.base → "http://127.0.0.1:PORT";  fx.state.accounts[0].unread.push(row);  fx.close()
import http from "node:http";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const mail = (id, name, email, subject, snippet, time = "5:01 PM") => ({ id, name, email, subject, snippet, time, title: `Mon, Dec 14, 2026, ${time}` });

// Real Gmail puts the sender in td.yX .yW span[email][name], the subject in .y6 span.bog, the snippet in
// .y2 (its text starts with " - ") and the time in .xW span[title]; the thread id sits on a child.
export const row = (m, unread = true) => `
<tr class="zA ${unread ? "zE" : "yO"}" role="row" tabindex="-1">
  <td class="oZ-x3 xY"><div class="oZ-jc"></div></td>
  <td class="yX xY"><div class="yW"><span email="${esc(m.email)}" name="${esc(m.name)}" class="${unread ? "zF" : "yP"}">${esc(m.name)}</span></div></td>
  <td class="xY a4W"><div class="xS" role="link"><div class="xT"><div class="y6"><span class="bog"><span data-thread-id="#thread-f:${BigInt("0x" + m.id).toString(10)}" data-legacy-thread-id="${m.id}">${esc(m.subject)}</span></span></div><span class="y2"> - ${esc(m.snippet)}</span></div></div></td>
  <td class="xW xY"><span title="${esc(m.title)}">${esc(m.time)}</span></td>
</tr>`;

export function inboxPage({ email, unread = [], read = [], count = unread.length, hash = "#inbox" }) {
  const label = count ? `Inbox (${count})` : "Inbox";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${label} - ${email} - Gmail</title></head><body>
<div role="main"><table class="F cf zt"><tbody>${unread.map((m) => row(m, true)).join("")}${read.map((m) => row(m, false)).join("")}</tbody></table></div>
<script>if (!location.hash) location.hash = ${JSON.stringify(hash)};</script></body></html>`;
}

export const signedOutPage = () => `<!doctype html><html><head><meta charset="utf-8"><title>Sign in - Google Accounts</title></head><body>
<form><label for="identifierId">Email or phone</label><input id="identifierId" type="email" name="identifier"><button type="button">Next</button></form></body></html>`;

export const lookalikePage = () => `<!doctype html><html><head><title>Welcome to Mail</title></head><body><h1>Our mailing list</h1></body></html>`;

export const defaultState = () => ({
  signedOut: false,
  accounts: [
    { email: "ada@example.test", unread: [
      mail("18c2a0f0a1b2c3d4", "Grace Hopper", "grace@navy.test", "Compiler notes", "The nanosecond wire is attached", "5:01 PM"),
      mail("18c2a0f0a1b2c3d5", "Alan Turing", "alan@bletchley.test", "Lunch on Thursday?", "Is the usual place fine for you", "4:40 PM"),
    ], read: [mail("18c2a0f0a1b2c3d6", "Katherine Johnson", "kj@nasa.test", "Orbit table", "Checked twice", "Yesterday")] },
    { email: "ada.work@example.test", unread: [
      mail("18c2a0f0a1b2c3e1", "Payroll", "payroll@corp.test", "Your payslip is ready", "Open the portal to see it", "9:12 AM"),
    ], read: [] },
  ],
});

export async function startGmailFixture() {
  const fx = { state: defaultState(), hits: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    fx.hits.push(url.pathname);
    const html = (body, status = 200) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(body); };
    const m = url.pathname.match(/^\/mail\/u\/(\d+)\/?$/);
    if (url.pathname === "/signin") return html(signedOutPage());
    if (url.pathname === "/thread") return html(`<!doctype html><title>Compiler notes - ada@example.test - Gmail</title><div role="main"><h2>Compiler notes</h2></div>`);
    if (!m) return html("<!doctype html><title>Fixture</title><p>fixture", 404);
    const i = Number(m[1]);
    if (fx.state.signedOut) { res.writeHead(302, { location: "/signin" }); return res.end(); }
    const acct = fx.state.accounts[i];
    if (!acct) { res.writeHead(302, { location: "/mail/u/0/" }); return res.end(); } // an account that isn't signed in: Gmail sends you back to the first
    html(inboxPage({ email: acct.email, unread: acct.unread, read: acct.read, count: acct.count ?? acct.unread.length }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  fx.base = `http://127.0.0.1:${server.address().port}`;
  fx.close = () => new Promise((r) => server.close(r));
  return fx;
}
