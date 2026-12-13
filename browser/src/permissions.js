// Permission rules for the agent's actions: by site (a host pattern) × what kind of action it is,
// each "allow", "ask" or "block". Every browser tool call is classified before it runs
// (classify), the most specific matching rule decides (decide), and permissionGate() enforces it
// inside the tools (src/tools.js): allow runs it, ask shows the approval card, block refuses with a
// message to the model. The rules themselves are kept by the host (electron/permissions.js).

export const CATEGORIES = {
  read: { label: "Navigate & read", desc: "open pages, read text, take snapshots and screenshots" },
  interact: { label: "Click & type", desc: "ordinary clicks, typing, scrolling, menus" },
  submit: { label: "Submit forms", desc: "Enter in a form, Submit / Sign up / Save buttons" },
  send: { label: "Send messages & posts", desc: "Send, Post, Reply, Tweet, Publish, emails" },
  purchase: { label: "Purchases & payments", desc: "Buy, Place order, Pay, Check out, Subscribe, Transfer" },
  files: { label: "Downloads & uploads", desc: "attaching local files, download links" },
  login: { label: "Use saved logins", desc: "filling a password from the Vault" },
  delete: { label: "Delete or change records", desc: "Delete, Remove, Cancel order, Close account, change settings" },
};
export const POLICIES = ["allow", "ask", "block"];
// Categories that can't be undone; "always ask before anything irreversible" holds these at ask.
export const IRREVERSIBLE = new Set(["send", "purchase", "delete"]);
// Categories that ask instead of running on their own in a run that has read untrusted content
// (and forms too, once a page in the run tried to instruct the AI).
export const SENSITIVE = new Set(["send", "purchase", "files", "login", "delete"]);

export const DEFAULT_RULES = [
  { site: "*", category: "read", policy: "allow" },
  { site: "*", category: "interact", policy: "allow" },
  { site: "*", category: "submit", policy: "allow" },
  { site: "*", category: "send", policy: "ask" },
  { site: "*", category: "purchase", policy: "ask" },
  { site: "*", category: "files", policy: "allow" },
  { site: "*", category: "login", policy: "ask" },
  { site: "*", category: "delete", policy: "ask" },
];

// Tools that don't touch a site at all (the agent's own memory, tasks, notes…), and the ones that
// already are the user's say (request_approval, ask_user): never gated.
const UNGATED = new Set(["request_approval", "ask_user", "remember", "forget", "remember_site", "forget_site", "get_skill", "save_skill",
  "list_tasks", "cancel_task", "search_history", "run_in_background", "schedule_task", "save_to_library", "plan_progress", "buddy_animate", "ghost_help", "pause_for"]); // ghost_help: the manual, no site
// Any other tool (ones added later: research…) counts as click/type.
const READS = new Set(["snapshot", "screenshot", "get_text", "read_tabs", "wait", "scroll", "hover", "watch_page"]);

// What a button or link's label says it does. Order matters: paying beats sending ("Pay and send").
const LABELS = [
  ["purchase", /\b(buy|buy now|place (your )?order|pay( now)?|purchase|check ?out|confirm (order|purchase|payment|booking)|submit order|complete (order|purchase|payment)|book now|reserve now|subscribe|upgrade( now)?|donate|transfer( money| funds)?|add to order|start (free )?trial)\b/i],
  ["delete", /\b(delete|remove|trash|erase|discard|empty (trash|bin)|unsubscribe|close (my )?account|deactivate|terminate|revoke|cancel (my )?(order|subscription|membership|booking|reservation|plan|account)|change (password|email)|reset password|save changes|update (account|profile|password|email|settings))\b/i],
  ["send", /\b(send|post|publish|tweet|reply|retweet|repost|toot|share post|comment|submit (comment|review|post))\b/i],
  ["submit", /\b(submit|sign up|register|create account|apply|confirm|save)\b/i],
];

export const labelCategory = (label) => LABELS.find(([, re]) => re.test(label ?? ""))?.[0] ?? null;

// Page-side: what is at a ref or point (the button/link's label, whether it submits a form, whether
// it's a download link). Runs in the page through page.evaluate, so it can't use anything outside.
export const DESCRIBE_TARGET = ({ ref, x, y, enter }) => {
  const tidy = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (enter) { // Enter in a field: the form's submit button, if it's in a form
    const form = document.activeElement?.form;
    const btn = form?.querySelector("button[type=submit],input[type=submit],button:not([type])");
    return { label: tidy(btn?.innerText || btn?.value || btn?.getAttribute("aria-label") || form?.getAttribute("aria-label") || ""), submit: !!form, download: false };
  }
  let el = ref ? document.querySelector(`[data-agent-ref="${ref}"]`) : (x != null ? document.elementFromPoint(x, y) : null);
  if (!el) return { label: "", submit: false, download: false };
  el = el.closest("a,button,[role=button],[role=link],[role=menuitem],input,label,summary") ?? el;
  const label = el.getAttribute("aria-label") || el.getAttribute("title") || el.value || el.innerText || "";
  const type = (el.getAttribute("type") || "").toLowerCase();
  const submit = (el.tagName === "BUTTON" && (!type || type === "submit") && !!el.form) || (el.tagName === "INPUT" && (type === "submit" || type === "image"));
  const href = el.tagName === "A" ? el.getAttribute("href") || "" : "";
  const download = el.hasAttribute?.("download") || /\.(pdf|zip|csv|xlsx?|docx?|dmg|exe|msi|apk|tar|gz|7z|rar|mp[34]|mov)(\?|#|$)/i.test(href);
  return { label: tidy(label), submit, download };
};

/** The site an action happens on: the host without "www.", or "" for non-web pages. */
export function siteFromUrl(url) {
  try {
    const u = new URL(url);
    return /^(https?|file):$/.test(u.protocol) ? u.hostname.replace(/^www\./, "").toLowerCase() : "";
  } catch { return ""; }
}

/**
 * Classifies one tool call. target: what DESCRIBE_TARGET found ({ label, submit, download }), when
 * the tool acts on an element. Returns { category, what } — what is a short human description — or
 * null for tools that are never gated.
 */
export function classify(tool, args = {}, target = null) {
  if (UNGATED.has(tool)) return null;
  const label = target?.label ?? "";
  const q = (s) => `"${String(s).slice(0, 80)}"`;
  if (tool === "check_mail") return { category: "read", what: "Read your unread mail (senders, subjects, snippets)" };
  if (tool === "navigate") return { category: "read", what: `Open ${String(args.url ?? "").slice(0, 120)}` };
  if (tool === "history" || tool === "tabs" || READS.has(tool)) return { category: "read", what: tool === "tabs" ? `Tabs: ${args.action}` : tool };
  if (tool === "use_saved_login") return { category: "login", what: "Sign in with a saved login from the Vault" };
  if (tool === "clipboard") return args.action === "read" ? { category: "files", what: "Read your clipboard" } : { category: "interact", what: args.action === "write" ? "Put something on your clipboard" : `${args.action[0].toUpperCase()}${args.action.slice(1)} in the page` };
  if (tool === "list_local_files") return { category: "files", what: args.recent ? "See your newest files (names only)" : args.folder ? `List the files in ${args.folder}` : `Look for ${args.pattern ? `"${args.pattern}"` : "files"} in your Downloads, Desktop and Documents` };
  if (tool === "resize_image") return { category: "files", what: `Make a resized copy of ${String(args.path ?? "").split(/[\\/]/).pop()}` };
  if (tool === "drop_file") return { category: "files", what: `Drop ${(args.paths ?? []).map((p) => String(p).split(/[\\/]/).pop()).join(", ")} onto the page` };
  if (tool === "upload_file") return { category: "files", what: `Upload ${(args.paths ?? []).map((p) => String(p).split(/[\\/]/).pop()).join(", ")}` };
  if (tool === "boost_site" || tool === "make_app" || tool === "make_extension") return { category: "interact", what: tool };
  if (tool === "click") {
    const byLabel = labelCategory(label);
    const category = byLabel ?? (target?.download ? "files" : target?.submit ? "submit" : "interact");
    return { category, what: label ? `Click ${q(label)}` : `Click at ${Math.round(args.x ?? 0)},${Math.round(args.y ?? 0)}` };
  }
  if (tool === "type") {
    if (!args.submit) return { category: "interact", what: "Type into a field" };
    return { category: labelCategory(label) ?? "submit", what: label ? `Type and submit (${q(label)})` : "Type and press Enter" };
  }
  if (tool === "press_key") {
    if (!/(^|\+)Enter$/i.test(String(args.key ?? "")) || !target?.submit) return { category: "interact", what: `Press ${args.key}` };
    return { category: labelCategory(label) ?? "submit", what: label ? `Press Enter to submit (${q(label)})` : "Press Enter to submit a form" };
  }
  if (tool === "select_text") return { category: "interact", what: "Select text" };
  if (tool === "select_option" || tool === "drag") return { category: "interact", what: tool === "drag" ? "Drag" : "Choose an option" };
  if (tool === "evaluate") {
    const s = String(args.script ?? "");
    // Scripts that click or submit get read for the same words as a button label.
    const words = [...s.matchAll(/["'`]([^"'`]{2,60})["'`]/g)].map((m) => m[1]).join(" ");
    if (/\.(submit|requestSubmit)\s*\(|\.click\s*\(|method\s*:\s*["'`](post|put|delete|patch)/i.test(s)) {
      return { category: labelCategory(words) ?? (/(post|put|delete|patch)/i.test(s) || /submit/i.test(s) ? "submit" : "interact"), what: "Run a script that clicks or submits" };
    }
    return { category: "interact", what: "Run a script in the page" };
  }
  return { category: "interact", what: tool };
}

/** How well a rule's site pattern matches a site: -1 no match, higher is more specific. */
export function siteScore(pattern, site) {
  const p = String(pattern ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  if (!p || p === "*") return 0;
  if (!site) return -1;
  if (p.startsWith("*.")) { const base = p.slice(2); return site !== base && site.endsWith(`.${base}`) ? base.length * 2 : -1; }
  if (site === p) return p.length * 2 + 1;
  return site.endsWith(`.${p}`) ? p.length * 2 : -1; // "google.com" covers mail.google.com
}

/** Tidies a site pattern typed by the user: "https://www.Amazon.com/x" → "amazon.com". */
export function cleanSite(pattern) {
  const p = String(pattern ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  return p === "*" || /^(\*\.)?[a-z0-9.-]+$/.test(p) ? p : "";
}

/**
 * The rule that decides an action. rules: [{ site, category, policy }] (category "*" = every
 * category on that site). The most specific site wins; on the same site a rule for the category
 * beats a "*" one. irreversibleAsk: send, purchase and delete never go ahead without asking.
 * tainted: the run has read untrusted content, so sensitive categories ask instead of running;
 * flagged: some of it tried to instruct the AI, so form submits ask too.
 * Returns { policy, rule, why }.
 */
export function decide(rules, { site, category }, { irreversibleAsk = true, tainted = false, flagged = false } = {}) {
  let best = null, bestScore = -1;
  for (const r of [...(rules ?? []), ...DEFAULT_RULES]) {
    if (!POLICIES.includes(r.policy) || (r.category !== category && r.category !== "*")) continue;
    const s = siteScore(r.site, site);
    if (s < 0) continue;
    const score = s * 2 + (r.category === category ? 1 : 0);
    if (score > bestScore) { best = r; bestScore = score; }
  }
  const rule = best ?? { site: "*", category, policy: "ask" };
  let policy = rule.policy, why = null;
  if (policy === "allow" && irreversibleAsk && IRREVERSIBLE.has(category)) { policy = "ask"; why = "irreversible"; }
  if (policy === "allow" && ((tainted && SENSITIVE.has(category)) || (flagged && category === "submit"))) { policy = "ask"; why = "tainted"; }
  return { policy, rule, why };
}

export const ruleText = (r) => `${CATEGORIES[r.category]?.label ?? (r.category === "*" ? "Everything" : r.category)} on ${r.site === "*" ? "every site" : r.site}: ${r.policy}`;

// The prompt-injection defence (src/untrusted.js), when it's there: whether this run has read
// untrusted content. Looked up once, and quietly skipped when the module doesn't exist.
// flagged: some of that content looked like instructions aimed at the AI.
let untrusted;
async function taintOf(ctx, override) {
  try {
    if (override) return { tainted: !!(await override()), flagged: false };
    if (ctx.taint) { const s = ctx.taint(); return { tainted: !!s?.tainted, flagged: !!s?.flagged }; }
    if (untrusted === undefined) untrusted = await import("./untrusted.js").catch(() => null);
    const s = untrusted?.taintOf?.(ctx.runId);
    return { tainted: !!(s?.tainted ?? untrusted?.isTainted?.(ctx.runId)), flagged: !!s?.flagged };
  } catch { return { tainted: false, flagged: false }; }
}

/**
 * The gate one set of browser tools runs every call through (createBrowserServer's `permissions`).
 * store: { rules() → [...], irreversibleAsk() → bool, record(entry) } (electron/permissions.js)
 * source: who is acting, for the log ("sidebar", "background").
 * gate(tool, args, { page() → Playwright page, approve(req) → bool, lastApproval() → when the user last
 *   approved something }) → null to go ahead, or a tool result to send back instead. An approval the
 *   agent asked for with request_approval in the last minute covers the next step that would ask.
 */
export function permissionGate(store, { source = "agent", tainted = null } = {}) {
  let spent = 0; // the approval that last let an action through (each covers one)
  let afterLogin = false;
  const say = (s) => ({ content: [{ type: "text", text: s }] });
  return {
    async gate(tool, args, ctx) {
      if (afterLogin) { afterLogin = false; spent = ctx.lastApproval?.() ?? spent; } // a sign-in approval covers only the sign-in
      if (tool === "use_saved_login") afterLogin = true;
      if (UNGATED.has(tool)) return null;
      let page = null, url = "", target = null;
      try { page = await ctx.page(); url = page.url(); } catch { /* no page yet */ }
      const site = tool === "check_mail" ? "mail.google.com" : siteFromUrl(tool === "navigate" ? withScheme(args.url) : url); // check_mail reads Gmail, whichever tab is open: a rule blocking Gmail blocks it
      const onElement = (tool === "click" && (args.ref || args.x != null)) || (tool === "type" && args.submit) || (tool === "press_key" && /(^|\+)Enter$/i.test(String(args.key ?? "")));
      if (page && onElement) {
        const enter = tool !== "click";
        target = await page.evaluate(DESCRIBE_TARGET, { ref: args.ref ?? null, x: args.x ?? null, y: args.y ?? null, enter }).catch(() => null);
        if (tool === "type" && target) target.submit = true; // submit=true always presses Enter
      }
      const c = classify(tool, args, target);
      if (!c) return null;
      const t = await taintOf(ctx, tainted);
      const taint = t.tainted;
      const d = decide(store.rules(), { site, category: c.category }, { irreversibleAsk: store.irreversibleAsk(), tainted: taint, flagged: t.flagged });
      const entry = { at: Date.now(), source, tool, site, category: c.category, what: c.what, rule: ruleText(d.rule), why: d.why };
      const where = site || "this page";
      const cat = CATEGORIES[c.category].label.toLowerCase();
      if (d.policy === "allow") {
        if (c.category !== "read" && c.category !== "interact") store.record({ ...entry, decision: "allow" }); // the log keeps what matters
        return null;
      }
      if (d.policy === "block") {
        store.record({ ...entry, decision: "block" });
        return say(`Blocked by the user's permission rules: ${cat} is not allowed on ${where} (${ruleText(d.rule)}). This action was NOT performed. Don't try to do it another way; tell the user it's blocked, and that they can change it on ghost://permissions.`);
      }
      // ask. use_saved_login asks for itself; an approval the user just gave for this exact step
      // (request_approval moments ago) covers it, unless a page in this run tried to instruct the AI.
      const last = ctx.lastApproval?.() ?? 0;
      const covered = !t.flagged && last !== spent && Date.now() - last < 60_000;
      if (tool === "use_saved_login" || covered) {
        if (covered && tool !== "use_saved_login") spent = last;
        store.record({ ...entry, decision: tool === "use_saved_login" ? "ask" : "approved", note: tool === "use_saved_login" ? "its own approval card" : "covered by the approval just given" });
        return null;
      }
      // "Always allow" would change nothing while irreversible steps always ask.
      const offerAlways = !(store.irreversibleAsk() && IRREVERSIBLE.has(c.category));
      const ok = await ctx.approve({
        action: `${CATEGORIES[c.category].label}: ${c.what}`,
        details: `Site: ${where} · Rule: ${ruleText(d.rule)}${d.why === "irreversible" ? " · Always asks: can't be undone" : d.why === "tainted" ? " · Asking because this task read content from the web that could be trying to steer it" : ""}`,
        perm: { site, category: c.category, label: CATEGORIES[c.category].label, rule: ruleText(d.rule), offerAlways: offerAlways && !!site,
          siteRule: !!d.rule && d.rule.site !== "*" }, // a site's own rule: FULL mode still asks (electron/agent-mode.js)
      });
      spent = ctx.lastApproval?.() ?? 0; // this approval is used up by this action
      store.record({ ...entry, decision: ok ? "approved" : "declined" });
      return ok ? null : say("The user declined this action, so it was not performed. Do not retry it; ask the user how they want to proceed.");
    },
  };
}

const withScheme = (url) => (/^[a-z]+:/i.test(String(url ?? "")) ? String(url) : `https://${url}`);
