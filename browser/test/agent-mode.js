// The sidebar agent's PLAN / AUTO / FULL modes (src/agent-mode.js), through the real permission gate
// (src/permissions.js) with fake pages. No Electron.   node test/agent-mode.js
import { MODES, PLAN_TOOLS, planBlock, modeGate, autoApproves, modeApproval, modeNote, autoLine } from "../src/agent-mode.js";
import { permissionGate } from "../src/permissions.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 400)}`); }
};

// ---------- PLAN: only looks ----------
check("three modes, Auto in the middle", MODES.join() === "plan,auto,full");
check("PLAN lets looking through", ["navigate", "snapshot", "screenshot", "get_text", "read_article", "read_tabs", "scroll", "search_history", "ask_user"].every((t) => planBlock(t, {}, "plan") === null));
check("PLAN refuses clicking, typing and keys", ["click", "type", "press_key", "select_option", "drag", "upload_file", "evaluate"].every((t) => planBlock(t, {}, "plan")));
check("PLAN refuses the agent's own changes", ["remember", "save_skill", "schedule_task", "run_in_background", "create_trigger", "boost_site", "make_app", "archive_tabs", "use_saved_login", "request_approval", "start_negotiation", "save_to_library"].every((t) => planBlock(t, {}, "plan")));
check("PLAN: listing and switching tabs is fine, opening and closing isn't",
  !planBlock("tabs", { action: "list" }, "plan") && !planBlock("tabs", { action: "switch", index: 1 }, "plan") && planBlock("tabs", { action: "new" }, "plan") && planBlock("tabs", { action: "close", index: 0 }, "plan"));
check("the refusal tells the AI to answer with a plan and how to switch", /NOT performed/.test(planBlock("click", {}, "plan")) && /Shift\+Tab/.test(planBlock("click", {}, "plan")));
check("AUTO and FULL never refuse", ["click", "type", "remember"].every((t) => planBlock(t, {}, "auto") === null && planBlock(t, {}, "full") === null));
check("every PLAN tool is a real name (no typos)", [...PLAN_TOOLS].every((t) => /^[a-z_]+$/.test(t)));

// ---------- The gate: PLAN before the user's rules; AUTO/FULL straight to them ----------
const page = (url, target = { label: "", submit: false, download: false }) => ({ url: () => url, evaluate: async () => target });
function harness(rules = [], mode = "auto") {
  const asked = [];
  let m = mode;
  const store = { rules: () => rules, irreversibleAsk: () => true, record: () => {} };
  const inner = permissionGate(store, { source: "test", tainted: async () => false });
  const g = modeGate(inner, () => m);
  const ctx = (pg) => ({ page: async () => pg, lastApproval: () => 0, approve: async (req) => { asked.push(req); return true; } });
  return { asked, setMode: (x) => (m = x), gate: (tool, args, pg) => g.gate(tool, args, ctx(pg)) };
}
{
  const h = harness([], "plan");
  const r = await h.gate("click", { ref: "e1" }, page("https://shop.com/cart", { label: "Place order" }));
  check("gate in PLAN: a click is refused before any card", /PLAN mode/.test(r?.content?.[0]?.text ?? "") && !h.asked.length);
  check("gate in PLAN: reading goes ahead", (await h.gate("navigate", { url: "https://shop.com" }, page("about:blank"))) === null);
  h.setMode("auto");
  check("gate follows the live mode: AUTO asks for 'Place order'", (await h.gate("click", { ref: "e1" }, page("https://shop.com/cart", { label: "Place order" }))) === null && h.asked.length === 1);
  check("the card carries what FULL needs to decide", h.asked[0].perm?.category === "purchase" && h.asked[0].perm.siteRule === false, JSON.stringify(h.asked[0].perm));
}
{
  const h = harness([{ site: "bank.com", category: "send", policy: "ask" }], "auto");
  await h.gate("click", { ref: "e1" }, page("https://bank.com", { label: "Send money" }));
  check("a site's own ask rule is marked siteRule", h.asked[0]?.perm?.siteRule === true, JSON.stringify(h.asked[0]?.perm));
  const b = harness([{ site: "shop.com", category: "purchase", policy: "block" }], "full");
  const r = await b.gate("click", { ref: "e1" }, page("https://shop.com", { label: "Buy now" }));
  check("FULL never unblocks a block", /Blocked by the user's permission rules/.test(r?.content?.[0]?.text ?? ""));
}

// ---------- FULL: which approvals it answers itself ----------
const perm = (category, extra = {}) => ({ action: "x", details: "Site: shop.com · Rule: …", perm: { site: "shop.com", category, siteRule: false, ...extra } });
check("FULL says yes to default purchase / send / delete asks", ["purchase", "send", "delete", "files", "submit"].every((c) => autoApproves(perm(c))));
check("FULL says yes to the agent's own request_approval", autoApproves({ action: "Place order for USB-C hub", kind: "agent" }));
check("FULL still asks for saved logins", !autoApproves(perm("login")) && !autoApproves({ action: "Sign in to shop.com with your saved login" }));
check("FULL still asks when a site has its own ask rule", !autoApproves(perm("send", { siteRule: true })));
check("FULL still asks once a page tried to instruct the AI", !autoApproves({ ...perm("purchase"), taint: { tainted: true, flagged: true } }) && !autoApproves({ kind: "agent", action: "x", taint: { flagged: true } }));
check("...but reading web pages alone doesn't stop it", autoApproves({ ...perm("purchase"), taint: { tainted: true, flagged: false } }));
check("FULL still asks for memory writes and held steps", !autoApproves({ action: "Remember this: …", kind: "untrusted" }));
check("FULL still shows setup proposals (connector, companion cards)", !autoApproves({ action: "Set up a connector", card: { id: "c1" }, kind: "agent" }));
check("FULL still asks for connector calls (no perm, no kind)", !autoApproves({ action: "Call github.create_issue" }));

{
  const cards = [], lines = [];
  let m = "full";
  const approve = modeApproval(async (req) => { cards.push(req); return "card"; }, (req) => lines.push(autoLine(req)), () => m);
  check("modeApproval in FULL: yes without a card, and a line for the sidebar", (await approve(perm("purchase"))) === true && !cards.length && lines.length === 1 && lines[0].type === "auto-approved");
  check("...the line shows the action and the first detail only", lines[0].action === "x" && lines[0].details === "Site: shop.com");
  check("modeApproval in FULL: a login still gets the card", (await approve(perm("login"))) === "card" && cards.length === 1);
  m = "auto";
  check("modeApproval in AUTO: always the card", (await approve(perm("purchase"))) === "card" && cards.length === 2 && lines.length === 1);
  m = "plan";
  check("modeApproval in PLAN: never yes, no card", (await approve(perm("purchase"))) === false && cards.length === 2);
}

// ---------- What the AI is told ----------
check("AUTO adds nothing to the prompt", modeNote("auto") === "");
check("PLAN tells the AI it's read-only and to answer with a plan", /PLAN mode is ON/.test(modeNote("plan")) && /numbered plan/.test(modeNote("plan")));
check("FULL tells the AI to be exact", /FULL mode is ON/.test(modeNote("full")) && /only what the user asked/.test(modeNote("full")));

console.log(failures ? `\n${failures} failed` : "\nAll agent mode tests passed");
process.exit(failures ? 1 : 0);
