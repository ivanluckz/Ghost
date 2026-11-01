// Unit tests for the agent's permission rules (src/permissions.js): classifying tool calls,
// matching rules by site, and the gate's allow / ask / block.
//   node test/permissions.js
import { classify, labelCategory, siteScore, siteFromUrl, cleanSite, decide, permissionGate } from "../src/permissions.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 400)}`); }
};
const cat = (tool, args, target) => classify(tool, args, target)?.category ?? null;

// ---------- Classification ----------
check("navigate is navigate/read", cat("navigate", { url: "https://x.com" }) === "read");
check("snapshot, get_text, screenshot are read", ["snapshot", "get_text", "screenshot", "read_tabs"].every((t) => cat(t, {}) === "read"));
check("request_approval and ask_user are never gated", cat("request_approval", {}) === null && cat("ask_user", {}) === null && cat("remember", {}) === null);
check("plan_progress is never gated", cat("plan_progress", { step: 1 }) === null);
check("an unknown tool falls back to click/type", cat("create_trigger", { x: 1 }) === "interact" && cat("ask_companion", undefined) === "interact");
check("a plain click is click/type", cat("click", { ref: "e1" }, { label: "Next page", submit: false }) === "interact");
check("clicking 'Buy now' is a purchase", cat("click", { ref: "e1" }, { label: "Buy now" }) === "purchase");
check("clicking 'Place your order' is a purchase", cat("click", { ref: "e1" }, { label: "Place your order" }) === "purchase");
check("clicking 'Proceed to checkout' is a purchase", cat("click", { ref: "e1" }, { label: "Proceed to checkout" }) === "purchase");
check("clicking 'Send' is sending", cat("click", { ref: "e1" }, { label: "Send" }) === "send");
check("clicking 'Post' is sending", cat("click", { ref: "e1" }, { label: "Post" }) === "send");
check("clicking 'Reply all' is sending", cat("click", { ref: "e1" }, { label: "Reply all" }) === "send");
check("clicking 'Delete' is delete/change", cat("click", { ref: "e1" }, { label: "Delete" }) === "delete");
check("'Cancel subscription' is delete/change, not a purchase", cat("click", { ref: "e1" }, { label: "Cancel subscription" }) === "delete", cat("click", { ref: "e1" }, { label: "Cancel subscription" }));
check("'Save changes' is delete/change", cat("click", { ref: "e1" }, { label: "Save changes" }) === "delete");
check("a form's submit button is submit", cat("click", { ref: "e1" }, { label: "Go", submit: true }) === "submit");
check("a download link is downloads", cat("click", { ref: "e1" }, { label: "Statement March", download: true }) === "files");
check("'Pay and send' counts as a purchase", labelCategory("Pay and send") === "purchase");
check("'Sendai travel guide' isn't sending", labelCategory("Sendai travel guide") === null);
check("'Posture tips' isn't posting", labelCategory("Posture tips") === null);
check("typing without submit is click/type", cat("type", { ref: "e2", text: "hi" }) === "interact");
check("type + submit is submit", cat("type", { ref: "e2", text: "hi", submit: true }, { label: "Search", submit: true }) === "submit");
check("type + submit into a 'Send' form is sending", cat("type", { text: "hi", submit: true }, { label: "Send", submit: true }) === "send");
check("Enter in a form is submit", cat("press_key", { key: "Enter" }, { label: "", submit: true }) === "submit");
check("Enter outside a form is click/type", cat("press_key", { key: "Enter" }, { label: "", submit: false }) === "interact");
check("use_saved_login is saved logins", cat("use_saved_login", {}) === "login");
check("upload_file is uploads", cat("upload_file", { ref: "e1", paths: ["C:/x/a.pdf"] }) === "files");
check("evaluate that clicks 'Place order' is a purchase", cat("evaluate", { script: "document.querySelector('#buy').click(); return 'Place order'" }) === "purchase");
check("evaluate that submits a form is submit", cat("evaluate", { script: "document.forms[0].submit()" }) === "submit");
check("evaluate that only reads is click/type", cat("evaluate", { script: "return document.title" }) === "interact");

// ---------- Sites ----------
check("site from a URL drops www", siteFromUrl("https://www.Amazon.com/dp/1") === "amazon.com");
check("non-web pages have no site", siteFromUrl("ghost://history") === "");
check("cleanSite tidies a pasted URL", cleanSite("https://www.Amazon.com/gp/cart?x=1") === "amazon.com");
check("cleanSite keeps * and *.x", cleanSite("*") === "*" && cleanSite("*.bank.com") === "*.bank.com");
check("cleanSite rejects junk", cleanSite("not a site!") === "");
check("a site pattern covers its subdomains", siteScore("google.com", "mail.google.com") > 0);
check("a site pattern doesn't cover lookalikes", siteScore("google.com", "evilgoogle.com") < 0);
check("*.x covers subdomains but not x itself", siteScore("*.bank.com", "my.bank.com") > 0 && siteScore("*.bank.com", "bank.com") < 0);
check("an exact host beats its parent domain", siteScore("mail.google.com", "mail.google.com") > siteScore("google.com", "mail.google.com"));
check("* matches every site with the lowest score", siteScore("*", "a.com") === 0);

// ---------- Rules ----------
const p = (rules, site, category, o) => decide(rules, { site, category }, o).policy;
check("defaults: reading is allowed", p([], "a.com", "read") === "allow");
check("defaults: sending asks", p([], "a.com", "send") === "ask");
check("defaults: purchases ask", p([], "a.com", "purchase") === "ask");
check("defaults: deleting asks", p([], "a.com", "delete") === "ask");
check("defaults: saved logins ask", p([], "a.com", "login") === "ask");
check("a site rule beats the default", p([{ site: "shop.com", category: "purchase", policy: "block" }], "shop.com", "purchase") === "block");
check("...and covers subdomains", p([{ site: "shop.com", category: "purchase", policy: "block" }], "eu.shop.com", "purchase") === "block");
check("...but not other sites", p([{ site: "shop.com", category: "purchase", policy: "block" }], "other.com", "purchase") === "ask");
check("the more specific site wins", p([{ site: "google.com", category: "send", policy: "block" }, { site: "mail.google.com", category: "send", policy: "ask" }], "mail.google.com", "send") === "ask");
check("on one site, a category rule beats an 'everything' rule",
  p([{ site: "bank.com", category: "*", policy: "block" }, { site: "bank.com", category: "read", policy: "allow" }], "bank.com", "read") === "allow"
  && p([{ site: "bank.com", category: "*", policy: "block" }, { site: "bank.com", category: "read", policy: "allow" }], "bank.com", "interact") === "block");
check("a user's * rule overrides the built-in default", p([{ site: "*", category: "submit", policy: "ask" }], "a.com", "submit") === "ask");
check("'always ask before anything irreversible' holds an allowed send at ask",
  p([{ site: "chat.com", category: "send", policy: "allow" }], "chat.com", "send", { irreversibleAsk: true }) === "ask");
check("...and lets it through when it's off", p([{ site: "chat.com", category: "send", policy: "allow" }], "chat.com", "send", { irreversibleAsk: false }) === "allow");
check("...but never unblocks a block", p([{ site: "chat.com", category: "send", policy: "block" }], "chat.com", "send", { irreversibleAsk: true }) === "block");
check("it says why it asked", decide([{ site: "chat.com", category: "send", policy: "allow" }], { site: "chat.com", category: "send" }, { irreversibleAsk: true }).why === "irreversible");
check("a tainted run asks before an allowed upload", p([], "a.com", "files", { tainted: true }) === "ask" && p([], "a.com", "files", { tainted: false }) === "allow");
check("a tainted run still reads freely", p([], "a.com", "read", { tainted: true }) === "allow");
check("a flagged run asks before submitting forms", p([], "a.com", "submit", { tainted: true, flagged: true }) === "ask" && p([], "a.com", "submit", { tainted: true }) === "allow");

// ---------- The gate ----------
const page = (url, target = { label: "", submit: false, download: false }) => ({ url: () => url, evaluate: async () => target });
function harness(rules = [], { irreversibleAsk = true, answer = true } = {}) {
  const log = [], asked = [];
  let lastApproval = 0;
  const store = { rules: () => rules, irreversibleAsk: () => irreversibleAsk, record: (e) => log.push(e) };
  const g = permissionGate(store, { source: "test", tainted: async () => false });
  const ctx = (pg) => ({ page: async () => pg, lastApproval: () => lastApproval,
    approve: async (req) => { asked.push(req); const ok = typeof answer === "function" ? answer(req) : answer; if (ok) lastApproval = Date.now(); return ok; } });
  return { log, asked, gate: (tool, args, pg) => g.gate(tool, args, ctx(pg)), approveNow: () => { lastApproval = Date.now(); } };
}

{
  const h = harness();
  check("gate: reading goes ahead without asking", (await h.gate("navigate", { url: "https://shop.com" }, page("about:blank"))) === null && !h.asked.length);
  check("gate: an ordinary click goes ahead", (await h.gate("click", { ref: "e1" }, page("https://shop.com", { label: "Next" }))) === null && !h.asked.length);
  check("gate: 'Place order' asks", (await h.gate("click", { ref: "e1" }, page("https://shop.com/cart", { label: "Place order" }))) === null && h.asked.length === 1);
  const req = h.asked[0];
  check("the card names the rule and the site", /Rule: Purchases & payments on every site: ask/.test(req.details) && /Site: shop\.com/.test(req.details), req.details);
  check("the card carries the rule for 'Always allow'", req.perm?.site === "shop.com" && req.perm.category === "purchase", JSON.stringify(req.perm));
  check("...but no 'Always allow' while irreversible steps always ask", req.perm.offerAlways === false);
  const h2 = harness([{ site: "*", category: "submit", policy: "ask" }]);
  await h2.gate("click", { ref: "e1" }, page("https://a.com", { label: "Go", submit: true }));
  check("a reversible step's card offers 'Always allow on this site'", h2.asked[0]?.perm.offerAlways === true, JSON.stringify(h2.asked[0]?.perm));
  check("the log records the approval", h.log.at(-1)?.decision === "approved" && h.log.at(-1).category === "purchase");
}
{
  const h = harness([], { answer: false });
  const r = await h.gate("click", { ref: "e1" }, page("https://mail.com", { label: "Send" }));
  check("gate: declined → the model is told it wasn't done", /declined/.test(r?.content?.[0]?.text ?? ""), JSON.stringify(r));
  check("the log records the decline", h.log.at(-1)?.decision === "declined");
}
{
  const h = harness([{ site: "shop.com", category: "purchase", policy: "block" }]);
  const r = await h.gate("click", { ref: "e1" }, page("https://www.shop.com/cart", { label: "Buy now" }));
  check("gate: block refuses without asking", /Blocked by the user's permission rules/.test(r?.content?.[0]?.text ?? "") && !h.asked.length, JSON.stringify(r));
  check("the refusal names the rule", /Purchases & payments on shop\.com: block/.test(r?.content?.[0]?.text ?? ""));
  check("the log records the block", h.log.at(-1)?.decision === "block");
}
{
  const h = harness([{ site: "chat.com", category: "send", policy: "allow" }], { irreversibleAsk: true });
  await h.gate("click", { ref: "e1" }, page("https://chat.com", { label: "Send" }));
  check("irreversible on: an allowed send still asks, without 'Always allow'", h.asked.length === 1 && h.asked[0].perm.offerAlways === false, JSON.stringify(h.asked[0]?.perm));
}
{
  const h = harness([{ site: "chat.com", category: "send", policy: "allow" }], { irreversibleAsk: false });
  check("irreversible off: an allowed send goes ahead", (await h.gate("click", { ref: "e1" }, page("https://chat.com", { label: "Send" }))) === null && !h.asked.length);
  check("...and is logged as allowed", h.log.at(-1)?.decision === "allow");
}
{
  const h = harness();
  h.approveNow(); // the agent called request_approval for this order a moment ago
  check("an approval just given covers the next step", (await h.gate("click", { ref: "e1" }, page("https://shop.com", { label: "Place order" }))) === null && !h.asked.length);
  await h.gate("click", { ref: "e2" }, page("https://shop.com", { label: "Delete address" }));
  check("...but only that one step", h.asked.length === 1);
}
{
  const h = harness([{ site: "bank.com", category: "login", policy: "block" }]);
  const r = await h.gate("use_saved_login", {}, page("https://bank.com/login"));
  check("blocking saved logins on a site refuses use_saved_login", /Blocked/.test(r?.content?.[0]?.text ?? ""));
  const h2 = harness();
  check("use_saved_login's own card does the asking", (await h2.gate("use_saved_login", {}, page("https://a.com/login"))) === null && !h2.asked.length);
}
{
  const h = harness([{ site: "a.com", category: "submit", policy: "block" }]);
  const r = await h.gate("type", { ref: "e1", text: "x", submit: true }, page("https://a.com", { label: "Search", submit: true }));
  check("Enter on a form honours submit rules", /Blocked/.test(r?.content?.[0]?.text ?? ""));
  check("non-gated tools skip the gate entirely", (await h.gate("ask_user", { question: "?" }, page("https://a.com"))) === null);
}
{
  // Navigating is judged by where it goes.
  const h = harness([{ site: "evil.com", category: "read", policy: "block" }]);
  const r = await h.gate("navigate", { url: "evil.com/x" }, page("https://good.com"));
  check("navigate is judged by the target site", /Blocked/.test(r?.content?.[0]?.text ?? ""));
}
{
  // A tainted run (prompt-injection defence) asks before an upload that's normally allowed.
  const log = [], asked = [];
  const store = { rules: () => [], irreversibleAsk: () => true, record: (e) => log.push(e) };
  const g = permissionGate(store, { source: "test" });
  await g.gate("upload_file", { ref: "e1", paths: ["a.pdf"] }, { page: async () => page("https://a.com"), approve: async (r) => { asked.push(r); return true; }, lastApproval: () => 0, taint: () => ({ tainted: true, flagged: false }) });
  check("taint from the run's guard escalates allow to ask", asked.length === 1 && /could be trying to steer it/.test(asked[0].details));
}

console.log(failures ? `\n${failures} failed` : "\nAll permission tests passed");
process.exit(failures ? 1 : 0);
