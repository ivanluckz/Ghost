import { safeStorage } from "electron";
import { internalKit as K } from "./internal.js";
import { Connectors, CATALOGUE, ONE_CLICK, MASK, commandLine, runLine } from "./connectors.js";

// ghost://connectors: the user's MCP servers (electron/connectors.js). Like the other ghost://
// pages it has no script: every action is a token-carrying link or form that is performed here
// before redirecting back. "Test" waits for the server (up to a minute) before the page returns.
//
// connectorsUi({ connectors, theme(), auth() → current auth mode, providerLabel(id) → name or null,
//   openTab(url) → close() (a one-click sign-in's tab), refresh() (reload open ghost://connectors tabs) })
//   → { page(url, { action, form }) → Response | Promise | null }
// createConnectors({ dir, ...those }) → { store: Connectors, page }: the store with its secrets
// encrypted by the system keychain (safeStorage), and its page.

export function createConnectors({ dir, ...ui }) {
  const crypt = {
    available: () => safeStorage.isEncryptionAvailable(),
    backend: () => safeStorage.getSelectedStorageBackend?.() ?? "",
    encrypt: (s) => safeStorage.encryptString(s),
    decrypt: (b) => safeStorage.decryptString(b),
  };
  const store = new Connectors({ dir, crypt });
  return { store, page: connectorsUi({ connectors: store, ...ui }).page };
}

// Proposals from the agent (electron/ghost-builds.js propose_connector), by id: ghost://connectors?proposal=<id>
// opens the form filled in from one. They only prefill: the user types the secrets, saves and confirms the command.
export const proposals = new Map();

const TYPE_LABEL = { stdio: "Local command", http: "HTTP", sse: "SSE" };
const ago = (ts) => {
  const s = Math.round((Date.now() - ts) / 1000);
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(ts).toLocaleDateString();
};

export function connectorsUi({ connectors: c, theme = () => "night", auth = () => null, providerLabel = () => null, openTab = null, refresh = () => {} }) {
  const { esc, token } = K;
  const go = (q = "") => K.back(`ghost://connectors${q}`);
  const note = (n) => go(`?n=${encodeURIComponent(n)}`);

  // One-click sign-in runs in the background: the page returns at once, and reloads when it's done.
  const signInErrors = new Map(); // id → why the last sign-in didn't finish
  function startSignIn(id) {
    if (c.signingIn.has(id)) return;
    if (!openTab) throw new Error("Sign-in isn't available here.");
    signInErrors.delete(id);
    let close = null;
    c.connect(id, { open: (u) => { close = openTab(u); } })
      .catch((err) => signInErrors.set(id, String(err?.message ?? err).slice(0, 300)))
      .finally(() => { try { close?.(); } catch {} refresh(); });
  }

  // Synchronously null for other pages, so it can sit in main.js's chain of page handlers.
  const page = (url, o) => (url.host === "connectors" ? handle(url, o) : null);

  async function handle(url, { action, form }) {
    const p = (k) => form?.get(k) ?? url.searchParams.get(k);
    const id = p("id");
    const s = id ? c.get(id) : null;
    try {
      if (action === "save" && form) {
        const input = { id: id || undefined, name: p("name"), type: p("type"), command: p("command"), args: p("args"), env: p("env") ?? "",
          url: p("url"), headers: p("headers") ?? "", ask: form.get("ask") === "1", catalog: p("catalog") || undefined };
        const saved = c.save(input);
        // A local command that hasn't been confirmed yet: show exactly what will run first.
        return c.confirmed(saved) ? note(`saved:${saved.id}`) : go(`?run=${saved.id}`);
      }
      if (action === "confirm" && s) {
        if (!c.confirm(id, p("line"))) return note("error:The command changed; check it again.");
        await c.test(id);
        return note(`tested:${id}`);
      }
      if (action === "test" && s) {
        if (!c.confirmed(s)) return go(`?run=${id}`);
        await c.test(id);
        return note(`tested:${id}`);
      }
      if (action === "oneclick") { const added = c.addOneClick(p("key")); startSignIn(added.id); return go(`?n=signing#c-${added.id}`); }
      if (action === "signin" && s) { startSignIn(id); return go(`?n=signing#c-${id}`); }
      if (action === "signout" && s) { c.signOut(id); return go(`#c-${id}`); }
      if (action === "toggle" && s) { c.setEnabled(id, !s.enabled); return go(`#c-${id}`); }
      if (action === "ask" && s) { c.setAsk(id, s.ask === false); return go(`#c-${id}`); }
      if (action === "tool" && s) { c.setTool(id, p("tool"), p("on") === "1"); return go(`#c-${id}`); }
      if (action === "remove" && s) { c.remove(id); return note("removed"); }
    } catch (err) {
      return note(`error:${err.message}`);
    }
    if (action) return go();
    return K.html(render(url));
  }

  // ---------- Rendering ----------

  function statusLine(s) {
    if (c.signingIn.has(s.id)) return '<small data-status="signing-in">Waiting for you to sign in, in the new tab…</small>';
    if (s.auth === "oauth" && !c.signedIn(s.id)) {
      const why = signInErrors.get(s.id);
      return `<small class="err" data-status="sign-in">${why ? `${esc(why)} ` : ""}Not signed in: Connect to use it.</small>`;
    }
    if (c.testing.has(s.id)) return '<small>Testing…</small>';
    if (s.type === "stdio" && !c.confirmed(s)) return '<small class="err">Not started yet: confirm its command first (Test).</small>';
    const st = s.status;
    if (!st) return "<small>Not tested yet. Test connects and lists its tools.</small>";
    if (!st.ok) return `<small class="err" data-status="error">Error: ${esc(st.error)} · ${ago(st.at)}</small>`;
    const n = st.tools.length;
    return `<small data-status="connected">Connected${st.server?.name ? ` to ${esc(st.server.name)}${st.server.version ? ` ${esc(st.server.version)}` : ""}` : ""} · <b class="n-tools">${n}</b> tool${n === 1 ? "" : "s"} · tested ${ago(st.at)}</small>`;
  }

  function serverCard(s) {
    const blocked = new Set(s.blocked ?? []);
    const tools = s.status?.tools ?? [];
    const where = s.type === "stdio" ? commandLine(s.command, s.args) : s.url;
    const toolRows = tools.map((t) => {
      const on = !blocked.has(t.name);
      return `<div class="row tool${on ? "" : " off"}" data-tool="${esc(t.name)}"><div class="main"><span class="tn">${esc(t.name)}</span>${t.description ? `<small>${esc(t.description)}</small>` : ""}</div>
        <div class="actions"><a class="gp-btn ${on ? "gp-btn-primary" : "gp-btn-glass"} sm" title="${on ? "The agent can use this tool. Click to switch it off." : "Switched off: the agent never sees it."}"
          href="ghost://connectors/tool?id=${s.id}&tool=${encodeURIComponent(t.name)}&on=${on ? 0 : 1}&t=${token}">${on ? "On" : "Off"}</a></div></div>`;
    }).join("");
    return `<div class="card conn${s.enabled ? "" : " off"}" id="c-${s.id}" data-id="${s.id}" data-name="${esc(s.name)}">
      <div class="row head"><span class="fav">${esc((s.name[0] || "·").toUpperCase())}</span>
        <div class="main"><span class="cn">${esc(s.name)} <i class="kind">${TYPE_LABEL[s.type]}</i></span><small class="mono">${esc(where)}</small>${statusLine(s)}</div>
        <div class="actions">${s.auth === "oauth" ? (c.signedIn(s.id)
          ? `<a class="gp-btn gp-btn-glass sm signout" href="ghost://connectors/signout?id=${s.id}&t=${token}" title="Forget this sign-in">Sign out</a>`
          : `<a class="gp-btn gp-btn-primary sm signin" href="ghost://connectors/signin?id=${s.id}&t=${token}">Connect</a>`) : ""}
          <a class="gp-btn gp-btn-glass sm test" href="ghost://connectors/test?id=${s.id}&t=${token}">Test</a>
          <a class="gp-btn ${s.enabled ? "gp-btn-primary" : "gp-btn-glass"} sm toggle" href="ghost://connectors/toggle?id=${s.id}&t=${token}" title="Turn ${s.enabled ? "off" : "on"} for the agent">${s.enabled ? "On" : "Off"}</a>
          <a class="gp-btn gp-btn-glass sm" href="ghost://connectors?edit=${s.id}">Edit</a>
          <a class="gp-ibtn sm del" title="Remove" aria-label="Remove" href="ghost://connectors?remove=${s.id}">${K.ICON.x}</a></div></div>
      <div class="row sub"><div class="main"><small>${s.ask === false
        ? "<b>Calls run without asking.</b> Ghost-Prime uses this connector's tools without checking with you first."
        : "Ghost-Prime asks you before each call to this connector."}</small></div>
        <div class="actions"><a class="gp-btn gp-btn-glass sm ask" href="ghost://connectors/ask?id=${s.id}&t=${token}">${s.ask === false ? "Ask before each call" : "Stop asking"}</a></div></div>
      ${toolRows ? `<p class="day">Tools · switch off any the agent shouldn't have</p>${toolRows}` : ""}</div>`;
  }

  function pairsText(s, kind) {
    const keys = s?.keys ?? [];
    const sec = s ? c.full(s.id)?.[kind] ?? {} : {};
    return keys.map((k) => `${k}${kind === "env" ? "=" : ": "}${sec[k] ? MASK : ""}`).join("\n");
  }

  function editor(url) {
    const editId = url.searchParams.get("edit");
    const pid = url.searchParams.get("proposal");
    const prop = pid ? proposals.get(pid) : null; // the agent's proposal (electron/ghost-builds.js): a prefill, nothing more
    const from = CATALOGUE.find((x) => x.id === url.searchParams.get("new")) ?? (prop ? { id: prop.catalog ?? "", name: prop.name, type: prop.type, command: prop.command, args: prop.args, url: prop.url,
      env: prop.secretKind === "env" ? Object.fromEntries(prop.secrets.map((k) => [k, ""])) : {}, headers: prop.secretKind === "headers" ? prop.headerPrefill : {},
      note: [prop.why && `Ghost-Prime suggested this: ${prop.why}`, prop.note].filter(Boolean).join(" "), docs: prop.docs ?? "", proposal: true } : null);
    const s = editId ? c.get(editId) : null;
    if (!s && !url.searchParams.has("new") && !prop) return "";
    const asked = url.searchParams.get("type");
    const type = TYPE_LABEL[asked] ? asked : TYPE_LABEL[s?.type] ? s.type : TYPE_LABEL[from?.type] ? from.type : "stdio"; // never echo the query string into the page
    const v = s ? { ...s, env: pairsText(s, "env"), headers: pairsText(s, "headers"), args: (s.args ?? []).join("\n") }
      : from ? { name: from.name, command: from.command, args: (from.args ?? []).join("\n"), url: from.url,
        env: Object.entries(from.env ?? {}).map(([k, x]) => `${k}=${x}`).join("\n"),
        headers: Object.entries(from.headers ?? {}).map(([k, x]) => `${k}: ${x}`).join("\n"), ask: true } : { ask: true };
    const base = `ghost://connectors?${s ? `edit=${s.id}` : prop ? `proposal=${esc(pid)}` : `new=${esc(from?.id ?? "1")}`}`;
    const tabs = Object.entries(TYPE_LABEL).map(([t, label]) => `<a class="gp-chip${t === type ? " is-selected" : ""}" href="${base}&type=${t}">${label}</a>`).join("");
    const field = (name, value, ph, extra = "") => `<label class="search"><input name="${name}" value="${esc(value ?? "")}" placeholder="${ph}" spellcheck="false" ${extra}></label>`;
    const area = (name, value, ph, rows = 3) => `<textarea name="${name}" rows="${rows}" spellcheck="false" placeholder="${ph}">${esc(value ?? "")}</textarea>`;
    const fields = type === "stdio"
      ? `<label class="lbl">Command</label>${field("command", v.command, "npx, node, uvx, python…", "required")}
         <label class="lbl">Arguments, one per line</label>${area("args", v.args, "-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\you\\Documents", 4)}
         <label class="lbl">Environment, one NAME=value per line (kept encrypted)</label>${area("env", v.env, "API_KEY=…")}
         <p class="hint">Before it first runs, you'll see the exact command and confirm it. Changing the command or its arguments asks again.</p>`
      : `<label class="lbl">Server address</label>${field("url", v.url, "https://example.com/mcp", "required")}
         <label class="lbl">Headers, one Name: value per line (kept encrypted)</label>${area("headers", v.headers, "Authorization: Bearer …")}`;
    return `<div class="card danger-zone editor"><h2>${s ? `Edit ${esc(s.name)}` : from ? `Set up ${esc(from.name)}` : "Add a connector"}</h2>
      ${from?.note ? `<p>${esc(from.note)}${from.docs ? ` <a href="${esc(from.docs)}">Docs</a>` : ""}</p>` : ""}
      ${from?.proposal ? `<p class="hint proposal">Filled in by Ghost-Prime. Check it, type any secrets yourself (Ghost-Prime never sees them), then Save.${type === "stdio" ? " You'll see the exact command and confirm it before anything runs." : ""}${prop.known ? "" : " <b>This server isn't in Ghost-Prime's list</b>: check its docs and that you trust it."}</p>` : ""}
      <div class="bar types">${tabs}</div>
      <form method="post" action="ghost://connectors/save"><input type="hidden" name="t" value="${token}"><input type="hidden" name="type" value="${type}">
        ${s ? `<input type="hidden" name="id" value="${s.id}">` : ""}${from ? `<input type="hidden" name="catalog" value="${from.id}">` : ""}
        <label class="lbl">Name</label>${field("name", v.name, "GitHub, Notion, My server…", "required autofocus")}
        ${fields}
        <label class="check"><input type="checkbox" name="ask" value="1" ${v.ask === false ? "" : "checked"}> Ask me before each call (recommended)</label>
        <div class="btns"><button class="gp-btn gp-btn-primary sm" type="submit">Save</button><a class="gp-btn gp-btn-glass sm" href="ghost://connectors">Cancel</a></div></form></div>`;
  }

  function render(url) {
    const n = url.searchParams.get("n") ?? "";
    const run = c.get(url.searchParams.get("run") ?? "");
    const doomed = c.get(url.searchParams.get("remove") ?? "");
    const mode = auth();
    const provider = mode && !["key", "token", "login"].includes(mode) ? providerLabel(mode) ?? mode : null;
    const banners = [
      provider ? `<div class="confirm warn" data-note="claude-only"><p><b>Connectors work with Claude.</b> Ghost-Prime is running on ${esc(provider)} now, so the agent won't use these until you switch back to Claude on <a href="ghost://memory">Memory &amp; account</a>.</p></div>` : "",
      c.locked ? '<div class="confirm"><p>Saved connector secrets couldn\'t be unlocked this session (is the system keychain locked?). Connectors with tokens stay off, and nothing can be changed until it unlocks.</p></div>' : "",
      n.startsWith("error:") ? `<div class="confirm" role="alert"><p>${esc(n.slice(6))}</p></div>` : "",
    ].join("");
    const runCard = run && run.type === "stdio" ? `<div class="confirm run" data-id="${run.id}"><p><b>Run this command on your computer?</b> ${esc(run.name)} is a local program: Ghost-Prime will start exactly this, now (to test it) and whenever the agent works with this connector on.
        <code class="gp-code cmd">${esc(runLine(run))}</code>${/^(npx|uvx|pnpx|bunx)$/i.test(run.command) ? "This downloads the package from the internet if it isn't cached, and runs it with your user's access. Only continue if you trust it." : "It runs with your user's access. Only continue if you trust it."}</p>
      <a class="gp-btn gp-btn-glass sm" href="ghost://connectors">Not now</a>
      <a class="gp-btn gp-btn-primary sm allow" href="ghost://connectors/confirm?id=${run.id}&line=${encodeURIComponent(commandLine(run.command, run.args))}&t=${token}">Run it and test</a></div>` : "";
    const removeCard = doomed ? `<div class="confirm"><p>Remove the connector <b>${esc(doomed.name)}</b> and its saved secrets?</p>
      <a class="gp-btn gp-btn-glass sm" href="ghost://connectors">Cancel</a><a class="gp-btn gp-btn-primary sm" href="ghost://connectors/remove?id=${doomed.id}&t=${token}">Remove</a></div>` : "";
    const ed = editor(url);
    const list = c.all();
    const cards = list.map(serverCard).join("");
    // One click: Connect adds the server and opens the service's sign-in; nothing else to fill in.
    const oneClick = ONE_CLICK.map((x) => {
      const have = list.find((s) => s.url === x.url);
      const state = !have ? "connect" : c.signingIn.has(have.id) ? "waiting" : c.signedIn(have.id) ? "connected" : "connect";
      const btn = state === "connected" ? `<a class="gp-btn gp-btn-glass sm" href="#c-${have.id}">Connected ✓</a>`
        : state === "waiting" ? '<span class="gp-btn gp-btn-glass sm" aria-disabled="true">Signing in…</span>'
        : `<a class="gp-btn gp-btn-primary sm connect" href="ghost://connectors/oneclick?key=${x.key}&t=${token}">Connect</a>`;
      return `<div class="cat oc" data-oneclick="${x.key}" data-state="${state}"><b><span class="fav">${esc(x.name[0])}</span>${esc(x.name)}</b><small>${esc(x.blurb)}</small><div class="btns">${btn}</div></div>`;
    }).join("");
    const catalogue = CATALOGUE.map((x) => `<div class="cat" data-catalog="${x.id}"><b>${esc(x.name)}</b><small>${esc(x.blurb)}</small>
      <small class="mono">${esc(x.type === "stdio" ? commandLine(x.command, x.args) : x.url)}</small>
      <div class="btns"><a class="gp-btn gp-btn-glass sm" href="ghost://connectors?new=${x.id}">Set up</a><a class="gp-btn gp-btn-glass sm" href="${esc(x.docs)}">Docs</a></div></div>`).join("");
    return K.page({ title: "Connectors", theme: theme(), style: STYLE, body: `
      <h1>Connectors<span>.</span></h1><p class="lede">Give Ghost-Prime more than the browser: MCP servers for your files, GitHub, Notion, Slack, search and more. Their tools sit next to the browser tools, and Ghost-Prime asks you before each call unless you say otherwise. Secrets are kept encrypted${c.storage() === "keychain" ? " with your system keychain" : ""}.</p>
      ${banners}${runCard}${removeCard}${ed}
      ${n === "signing" ? '<div class="confirm" data-note="signing"><p><b>Sign in in the new tab.</b> When you approve Ghost-Prime there, the tab closes and this page shows the connector ready to use.</p></div>' : ""}
      ${ed ? "" : `<div class="card danger-zone oneclick"><h2>Connect in one click</h2><p>Sign in with the service and you're done: no keys or setup. Ghost-Prime asks you before each call it makes.</p><div class="cats">${oneClick}</div></div>`}
      ${ed ? "" : '<div class="bar"><a class="gp-btn gp-btn-primary sm add" href="ghost://connectors?new=1">Add a connector</a></div>'}
      ${cards || `<div class="card">${K.emptyState("No connectors yet.", "Add your own, or set one up from the list below.")}</div>`}
      <div class="card danger-zone"><h2>Popular servers</h2><p>These fill in the form for you; nothing is installed or started until you save it and confirm the command. Community servers are made by others: check their docs first.</p>
        <div class="cats">${catalogue}</div></div>` });
  }

  return { page };
}

const STYLE = `
  .conn { padding: 10px; }
  .conn.off .head .main, .conn.off .head .fav { opacity: .55; }
  .conn .head { align-items: flex-start; padding-top: 10px; }
  .conn .head .fav { width: 32px; height: 32px; border-radius: 11px; font-size: 13px; }
  .conn .cn { font-size: 14.5px; font-weight: 600; color: var(--gp-text-1); }
  .conn .kind { font: 500 11.5px/1 var(--gp-ui); font-style: normal; color: var(--gp-text-3); margin-left: 8px; }
  .mono, .tn { font-family: var(--gp-mono) !important; font-size: 12px !important; }
  .tn { color: var(--gp-text-1); font-size: 12.5px !important; }
  .row.tool { min-height: 44px; }
  .row.tool.off .main { opacity: .5; }
  .row.tool .main small { white-space: normal; }
  .row.sub { min-height: 40px; }
  .row.sub small { color: var(--gp-text-2); }
  .editor .lbl { display: block; margin: 16px 0 7px 2px; font: 500 12.5px/1.2 var(--gp-ui); color: var(--gp-text-2); }
  .editor .search { margin-bottom: 4px; }
  .editor .hint { margin: 7px 0 0 2px; font-size: 12.5px; color: var(--gp-text-3); }
  .editor .check { display: flex; gap: 12px; align-items: center; margin: 18px 0; font-size: 13.5px; color: var(--gp-text-1); cursor: pointer; }
  .editor .types { margin: 6px 0 4px; }
  .editor p a, .confirm a:not(.gp-btn) { color: var(--gp-accent-ink); }
  .confirm .cmd { display: block; margin: 10px 0; padding: 12px 14px; border-radius: 14px; white-space: pre-wrap; word-break: break-all; background: var(--lg-well); box-shadow: var(--lg-dent), var(--lg-line); }
  .cats { display: grid; grid-template-columns: repeat(auto-fill, minmax(226px, 1fr)); gap: 12px; }
  .cat { display: flex; flex-direction: column; gap: 6px; padding: 15px 16px 16px; border-radius: 17px; background: var(--lg-tile); box-shadow: var(--lg-lip), var(--lg-line); }
  .cat b { font-size: 13.5px; font-weight: 600; }
  .cat small { color: var(--gp-text-2); font-size: 12.5px; line-height: 1.45; }
  .cat small.mono { color: var(--gp-text-3); word-break: break-all; }
  .cat .btns { margin-top: auto; padding-top: 8px; }
  .cat .gp-btn-primary:not(:focus-visible) { color: color-mix(in srgb, var(--gp-accent-ink) 60%, var(--gp-text-1)); text-shadow: none; background: var(--lg-tile-hot); box-shadow: var(--lg-lip), var(--lg-line); }
  .cat:hover .gp-btn-primary { color: var(--gp-text-on-accent); background: linear-gradient(180deg, rgba(255, 255, 255, .30) 0%, rgba(255, 255, 255, .03) 44%, rgba(255, 255, 255, .10) 100%), linear-gradient(160deg, var(--gp-ember), var(--gp-accent) 38%, var(--gp-accent-2)); }
  .oc b { display: flex; align-items: center; gap: 10px; }
  .oc .fav { width: 28px; height: 28px; border-radius: 10px; font-size: 12px; }
  .oc[data-state="connected"] { box-shadow: var(--lg-lip), inset 0 0 0 1px color-mix(in srgb, var(--gp-accent) 60%, transparent), 0 6px 18px -8px color-mix(in srgb, var(--gp-accent) 60%, transparent); }
`;
