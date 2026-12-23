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
// enter: for keys and typed text, the keys held with Enter ("", "Control+", "Shift+"…); then it's what is at the ref, or
// what has the focus, and what Enter does there:
//   press   it's a button or link: Enter, Space, or the click before typing presses it
//   send    Enter sends what's written: a message field, or an editor outside a form that isn't a search box
//   breaks  how a line break in typed text goes in without sending it: "Shift+Enter", in documents "Enter"
//   name    what the field calls itself
export const DESCRIBE_TARGET = ({ ref, x, y, enter = null, element = false }) => {
  const tidy = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const nothing = { label: "", submit: false, download: false };
  let el = ref ? document.querySelector(`[data-agent-ref="${ref}"]`) : null;
  for (let root = ref ? null : document, i = 0; root && i < 20; i++) { // at the point, or with the focus; inside open shadow roots too
    const next = x != null ? root.elementFromPoint(x, y) : enter != null || element ? root.activeElement : null;
    if (!next || next === el) break;
    el = next;
    root = el.shadowRoot;
  }
  if (element) return el;
  if (!el) return nothing;
  if (/^I?FRAME$/.test(el.tagName)) { const r = el.getBoundingClientRect(); return { ...nothing, frame: { x: r.x + el.clientLeft, y: r.y + el.clientTop, width: r.width, height: r.height } }; } // describeTarget looks inside
  const FIELD = "textarea,select,[role=textbox],[role=searchbox],[contenteditable]:not([contenteditable=false]),input:not([type=button],[type=submit],[type=image],[type=reset])";
  if (enter != null && ref && !el.matches(FIELD)) el = el.control ?? el.querySelector(FIELD) ?? el.shadowRoot?.querySelector(FIELD) ?? el; // a label, or the box around the field
  if (enter == null || !(el.isContentEditable || el.matches(FIELD))) {
    el = el.closest("a,button,[role=button],[role=link],[role=menuitem],input,label,summary") ?? (enter == null || (el.tabIndex >= 0 && tidy(el.innerText).length < 40) ? el : null);
    if (!el) return nothing;
    const host = el.getRootNode().host, slotted = tidy(host?.getAttribute("aria-label") || host?.innerText); // <my-button>Send</my-button>: the button inside has no text of its own
    const label = el.getAttribute("aria-label") || el.getAttribute("title") || el.value || el.innerText || (slotted.length < 60 ? slotted : "");
    const type = (el.getAttribute("type") || "").toLowerCase();
    const submit = (el.tagName === "BUTTON" && (!type || type === "submit") && !!el.form) || (el.tagName === "INPUT" && (type === "submit" || type === "image"));
    const href = el.tagName === "A" ? el.getAttribute("href") || "" : "";
    const download = el.hasAttribute?.("download") || /\.(pdf|zip|csv|xlsx?|docx?|dmg|exe|msi|apk|tar|gz|7z|rar|mp[34]|mov)(\?|#|$)/i.test(href);
    return { label: tidy(label), submit, download, ...(enter != null && { press: true }) };
  }
  while (el.isContentEditable && el.parentElement?.isContentEditable) el = el.parentElement;
  const root = el.getRootNode(), role = el.getAttribute("role"), form = el.form ?? el.closest("form");
  const btn = form && [...root.querySelectorAll("button,input")].find((b) => b.form === form && /^(submit|image)$/.test(b.type)); // the one Enter presses
  const label = tidy((btn && (btn.innerText || btn.getAttribute("aria-label") || btn.title || (btn.tagName === "INPUT" && btn.value) || btn.alt)) || form?.getAttribute("aria-label"));
  const names = [el.getAttribute("aria-label"), ...(el.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => id && root.getElementById?.(id)?.innerText), el.labels?.[0]?.innerText, el.title,
    ...["placeholder", "aria-placeholder", "data-placeholder"].map((a) => el.getAttribute(a)), el.querySelector("[data-placeholder]")?.getAttribute("data-placeholder"), el.getAttribute("name"), el.id].map(tidy).filter(Boolean);
  const at = (re) => { const i = names.join(" ").search(re); return i < 0 ? Infinity : i; };
  const asMessage = at(/message|msg|repl(?:y|ies)|respond|comment|chat|\bposts?\b(?! ?code)|tweet|\bwrite|\bsay\b|compose|nachricht|antwort|schreib|kommentar|répon|écri|ujumbe|jibu|andika|maoni|ubutumwa|subiza/i);
  const search = el.type === "search" || role === "searchbox" || el.enterKeyHint === "search" || !!el.closest("[role=search],search") || at(/search|\bfind\b|filter|look ?up|query|\bq\b|recherch|cherch|\bsuche|buscar|tafuta|shakisha/i) < asMessage; // "Search messages", not "Message or search"
  const editor = !search && el.tagName !== "INPUT" && el.tagName !== "SELECT";
  // A document (Google Docs and Sheets, Office, or an editor at least half as tall as the window) that doesn't call itself a message: Enter alone is a new line there.
  let site = ""; try { for (let w = window; !(site = w.location.hostname) && w !== w.parent;) w = w.parent; } catch {} // Google Docs types into an empty frame
  const doc = editor && asMessage === Infinity && (/(^|\.)(docs\.google\.com|officeapps\.live\.com)$/.test(site) || el.getBoundingClientRect().height > innerHeight / 2);
  const held = /control|meta/i.test(enter), line = editor && !held && (doc || /shift|alt/i.test(enter)); // Ctrl+Enter and Cmd+Enter send in documents and mail too
  const send = !search && !line && (form ? !label && asMessage < Infinity : editor || asMessage < Infinity);
  return { label, submit: !!form && !line, download: false, send, breaks: editor ? (doc ? "Enter" : "Shift+Enter") : null, name: names[0] ?? "" };
};

/** What DESCRIBE_TARGET finds, also inside the frame that is at that place or has the focus (a chat widget, a rich text editor). */
export async function describeTarget(page, args) {
  let found = await page.evaluate(DESCRIBE_TARGET, args);
  for (let i = 0; found?.frame && i < 5; i++) {
    const inner = await (await page.evaluateHandle(DESCRIBE_TARGET, { ...args, element: true })).asElement()?.contentFrame();
    if (!inner) break;
    const { x, y, width, height } = found.frame;
    page = inner;
    args = args.ref ? { ...args, ref: null, x: width / 2, y: height / 2 } : args.x != null ? { ...args, x: args.x - x, y: args.y - y } : args;
    found = await page.evaluate(DESCRIBE_TARGET, args);
  }
  return found;
}

// Enter and Space, with what's held: what they do depends on what has the focus.
const PRESSES = /^(.*\+)?((?:numpad)?enter|space|[\r\n ])$/i;
/** The keys held with Enter ("" for none) when a press_key key is Enter, else null. */
export const enterKey = (key) => { const m = PRESSES.exec(String(key ?? "")); return m && !/^(space| )$/i.test(m[2]) ? m[1] ?? "" : null; };

/** The site an action happens on: the host without "www.", or "" for non-web pages. */
export function siteFromUrl(url) {
  try {
    const u = new URL(url);
    return /^(https?|file):$/.test(u.protocol) ? u.hostname.replace(/^www\./, "").toLowerCase() : "";
  } catch { return ""; }
}

/**
 * Classifies one tool call. target: what DESCRIBE_TARGET found ({ label, submit, download, press, send… }), when
 * the tool acts on an element. Returns { category, what } — what is a short human description — or
 * null for tools that are never gated.
 */
export function classify(tool, args = {}, target = null) {
  if (UNGATED.has(tool)) return null;
  const label = target?.label ?? "";
  const q = (s) => `"${String(s).slice(0, 80)}"`;
  if (tool === "navigate") return { category: "read", what: `Open ${String(args.url ?? "").slice(0, 120)}` };
  if (tool === "history" || tool === "tabs" || READS.has(tool)) return { category: "read", what: tool === "tabs" ? `Tabs: ${args.action}` : tool };
  if (tool === "use_saved_login") return { category: "login", what: "Sign in with a saved login from the Vault" };
  if (tool === "clipboard") return args.action === "read" ? { category: "files", what: "Read your clipboard" } : { category: "interact", what: args.action === "write" ? "Put something on your clipboard" : `${args.action[0].toUpperCase()}${args.action.slice(1)} in the page` };
  if (tool === "list_local_files") return { category: "files", what: args.recent ? "See your newest files (names only)" : args.folder ? `List the files in ${args.folder}` : `Look for ${args.pattern ? `"${args.pattern}"` : "files"} in your Downloads, Desktop and Documents` };
  if (tool === "resize_image") return { category: "files", what: `Make a resized copy of ${String(args.path ?? "").split(/[\\/]/).pop()}` };
  if (tool === "drop_file") return { category: "files", what: `Drop ${(args.paths ?? []).map((p) => String(p).split(/[\\/]/).pop()).join(", ")} onto the page` };
  if (tool === "upload_file") return { category: "files", what: `Upload ${(args.paths ?? []).map((p) => String(p).split(/[\\/]/).pop()).join(", ")}` };
  if (tool === "boost_site" || tool === "make_app") return { category: "interact", what: tool };
  // A button or link: clicked, or pressed by Enter, Space or the click before typing at it.
  if (tool === "click" || target?.press) {
    const byLabel = labelCategory(label);
    const category = byLabel ?? (target?.download ? "files" : target?.submit ? "submit" : "interact");
    const how = tool === "press_key" ? `Press ${args.key} on` : "Click";
    return { category, what: label ? `${how} ${q(label)}` : tool === "click" ? `Click at ${Math.round(args.x ?? 0)},${Math.round(args.y ?? 0)}` : `${how} a button` };
  }
  const into = label ? ` (${q(label)})` : target?.name ? ` in ${q(target.name)}` : "";
  if (tool === "type") {
    const enter = args.submit || (/[\r\n]/.test(args.text ?? "") && !target?.breaks); // a line break in the text presses Enter too
    if (!enter) return { category: "interact", what: "Type into a field" };
    if (target?.send) return { category: "send", what: `Type and send${into}` };
    return { category: labelCategory(label) ?? "submit", what: label ? `Type and submit (${q(label)})` : "Type and press Enter" };
  }
  if (tool === "press_key") {
    if (enterKey(args.key) == null || !(target?.submit || target?.send)) return { category: "interact", what: `Press ${args.key}` };
    if (target.send) return { category: "send", what: `Press ${args.key} to send${into}` };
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
      const site = siteFromUrl(tool === "navigate" ? withScheme(args.url) : url);
      const keys = tool === "press_key" ? PRESSES.exec(String(args.key ?? "")) : null;
      if (page && (tool === "click" ? args.ref || args.x != null : tool === "type" || keys)) { // for type: the field it's for, not what has the focus before it
        target = await describeTarget(page, { ref: args.ref ?? null, x: args.x ?? null, y: args.y ?? null, enter: tool === "click" ? null : keys?.[1] ?? "" }).catch(() => null);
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
        details: `Site: ${where} · Rule: ${ruleText(d.rule)}${d.why === "irreversible" ? " · Always asks: can't be undone" : d.why === "tainted" ? " · Asking because this task read content from the web that could be trying to steer it" : ""}${c.category === "send" && tool === "type" ? ` · Text: "${String(args.text ?? "").replace(/\s+/g, " ").trim().slice(0, 300)}"` : ""}`,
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
