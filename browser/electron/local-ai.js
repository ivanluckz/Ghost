import { complete } from "../src/llm.js";
import { PROVIDERS } from "../src/providers.js";
import { LOCAL_ID, LOCAL_DEFAULT, LOCAL_EMPTY, RECOMMENDED, PULL_HINT, localRoot, localV1, listLocalModels, pickLocalModel, testLocalModel } from "../src/local-models.js";

/**
 * ghost://local-ai: local models (Ollama, LM Studio, llama.cpp…) and the privacy options.
 * Served through serveInternalPages' extraPage (its token check has passed when an action gets here).
 * ctx: { kit (internal.js's internalKit), settings, saveSettings, providers (AiProviders), getAuth, setAuth, onRouteChange }
 * settings.localAi: { small: local model for small features, private: never send page content to the cloud }
 */
export function setupLocalAi(ctx) {
  const { kit: K, settings } = ctx;
  let scan = null; // the last "Test connection": { root, server, models, error, test }

  const prov = () => ctx.providers();
  const connected = () => !!prov()?.connected(LOCAL_ID);
  const savedRoot = () => localRoot(prov()?.base(LOCAL_ID) || LOCAL_DEFAULT);

  function setPrivacy({ small, private: priv }) {
    const before = ctx.getAuth();
    settings.localAi = { small: !!small, private: !!priv && connected() };
    ctx.saveSettings();
    ctx.onRouteChange?.(before !== ctx.getAuth());
  }

  async function test(base, model) {
    const root = localRoot(base);
    scan = { root };
    try {
      Object.assign(scan, await listLocalModels(root));
      const m = model || pickLocalModel(scan.models);
      if (m && scan.models.length) scan.test = { model: m, ...(await testLocalModel(root, m, { complete })) };
    } catch (e) {
      scan.error = e.name === "TimeoutError" ? "The model took too long to answer. It may still be loading: try again in a minute." : e.message;
    }
  }

  function page(url, { action, form }) {
    if (url.host !== "local-ai") return null;
    return handle(url, action, form);
  }

  async function handle(url, action, form) {
    const done = (n) => K.back(`ghost://local-ai${n ? `?n=${encodeURIComponent(n)}` : ""}`);
    try {
      if (action === "test" && form) { await test(form.get("base"), String(form.get("model") ?? "").trim()); return done(); }
      if (action === "connect" && form) {
        const root = localRoot(form.get("base"));
        const found = await listLocalModels(root);
        const model = String(form.get("model") ?? "").trim() || pickLocalModel(found.models);
        if (!model) throw new Error(LOCAL_EMPTY);
        await prov().connect(LOCAL_ID, { base: localV1(root), model });
        scan = { root, ...found };
        if (form.has("agent")) ctx.setAuth(LOCAL_ID);
        return done("connected");
      }
      if (action === "use") { if (connected()) ctx.setAuth(LOCAL_ID); return done("using"); }
      if (action === "privacy" && form) {
        if (!connected() && (form.has("small") || form.has("private"))) throw new Error("Connect a local model first.");
        setPrivacy({ small: form.has("small"), private: form.has("private") });
        return done("privacy");
      }
      if (action === "remove") {
        prov().remove(LOCAL_ID);
        if (ctx.getAuth() === LOCAL_ID && !settings.localAi?.private) ctx.setAuth(null);
        setPrivacy({ small: false, private: false });
        return done("removed");
      }
    } catch (e) { return done(`error:${e.message}`); }
    if (action) return done();
    return K.html(render(url.searchParams.get("n") ?? ""));
  }

  function render(n) {
    const { esc, token: TOKEN } = K;
    const p = prov();
    const on = connected();
    const model = on ? p.model(LOCAL_ID) : "";
    const auth = ctx.getAuth();
    const la = settings.localAi ?? {};
    const root = scan?.root ?? savedRoot();
    const notice = { connected: "Local model saved.", using: "The agent now runs on the local model.", privacy: "Privacy options saved.", removed: "Local model removed." }[n]
      ?? (n.startsWith("error:") ? n.slice(6) : "");
    const code = (s) => `<code class="gp-code">${esc(s)}</code>`;
    const md = (s) => esc(s).replace(/`([^`]+)`/g, '<code class="gp-code">$1</code>').replace(/ollama\.com/, '<a href="https://ollama.com/download" style="color:var(--gp-accent-ink)">ollama.com</a>');

    // The picker: what the last test found, else what was saved when connecting.
    const models = scan?.models?.length ? scan.models : (p.models(LOCAL_ID) ?? []).map((id) => ({ id }));
    const tag = (m) => [m.tools ? "good at tools" : "", m.small ? "small: weaker at browsing" : "", m.gb ? `${m.gb} GB` : ""].filter(Boolean).join(" · ");
    const options = models.map((m) => `<option value="${esc(m.id)}"${m.id === (scan?.test?.model ?? model) ? " selected" : ""}>${esc(m.id)}${tag(m) ? ` (${esc(tag(m))})` : ""}</option>`).join("");
    const picked = models.find((m) => m.id === (scan?.test?.model ?? model));

    let result = "";
    if (scan?.error) result = `<p class="la-msg bad">${md(scan.error)}</p>`;
    else if (scan && !scan.models?.length) result = `<p class="la-msg bad">${md(LOCAL_EMPTY)}</p>`;
    else if (scan) result = `<p class="la-msg">Found ${scan.server === "ollama" ? "Ollama" : "an OpenAI-compatible server"} at ${code(scan.root)} with ${scan.models.length} model${scan.models.length === 1 ? "" : "s"}.${
      scan.test ? ` ${code(scan.test.model)} answered in ${(scan.test.ms / 1000).toFixed(1)} s.` : ""}</p>`;
    const warn = picked?.small ? `<p class="la-msg bad">${esc(picked.id)} is a small model: it's fine for summaries and tab names, but much weaker at browsing. For the agent, use a 7B or larger model that's good at tools.</p>`
      : picked && picked.tools === false ? `<p class="la-msg">${esc(picked.id)} may not support tool calls, which the agent needs. Qwen 2.5, Llama 3.1 and Mistral Nemo do.</p>` : "";

    const status = on ? `Connected · ${code(model)} at ${code(savedRoot())}${auth === LOCAL_ID ? " · runs the agent" : ""}` : "Not connected";
    const connectCard = `<div class="card danger-zone">
      <h2>Local model</h2>
      <p>Runs on this computer with <a href="https://ollama.com/download" style="color:var(--gp-accent-ink)">Ollama</a>, or any OpenAI-compatible server such as LM Studio (${code("http://localhost:1234")}) or llama.cpp's ${code("llama-server")} (${code("http://localhost:8080")}). Free, and nothing leaves this computer.</p>
      <p class="la-st">${status}</p>
      <form method="post" class="bar" style="margin:0 0 8px"><input type="hidden" name="t" value="${TOKEN}">
        <label class="search"><input name="base" value="${esc(root)}" placeholder="${LOCAL_DEFAULT}" spellcheck="false" aria-label="Server address"></label>
        ${models.length ? `<label class="search la-pick"><select name="model" aria-label="Model">${options}</select></label>`
          : `<label class="search la-pick"><input name="model" value="${esc(model)}" placeholder="Model (blank picks one)" spellcheck="false" aria-label="Model"></label>`}
        <button class="gp-btn gp-btn-glass sm" type="submit" formaction="ghost://local-ai/test">Test connection</button>
        <button class="gp-btn gp-btn-primary sm" type="submit" formaction="ghost://local-ai/connect">${on ? "Save" : "Connect"}</button>
        <label class="la-check"><input type="checkbox" name="agent"${auth === LOCAL_ID ? " checked" : ""}> Use it for the agent too</label>
      </form>
      ${result}${warn}
      <div class="btns">${on && auth !== LOCAL_ID ? `<a class="gp-btn gp-btn-glass sm" href="ghost://local-ai/use?t=${TOKEN}">Use it for the agent</a>` : ""}
        ${on ? `<a class="gp-btn gp-btn-ghost sm" href="ghost://local-ai/remove?t=${TOKEN}">Remove</a>` : ""}</div>
    </div>`;

    const privacyCard = `<div class="card danger-zone">
      <h2>Privacy</h2>
      <form method="post" action="ghost://local-ai/privacy" style="margin:0"><input type="hidden" name="t" value="${TOKEN}">
        <label class="la-opt"><input type="checkbox" name="small"${la.small ? " checked" : ""}${on ? "" : " disabled"}>
          <span><b>Use the local model for small features only</b><small>Summaries, link peeks, tab names, translations and suggestions run locally. The agent keeps the AI you chose${auth && auth !== LOCAL_ID ? ` (${esc(PROVIDERS[auth]?.label ?? "Claude")})` : ""}.</small></span></label>
        <label class="la-opt"><input type="checkbox" name="private"${la.private ? " checked" : ""}${on ? "" : " disabled"}>
          <span><b>Private mode: never send page content to the cloud</b><small>Everything, including the agent, runs on the local model. The sidebar shows a <b>Local AI</b> badge. If the local model stops answering, nothing falls back to the cloud.</small></span></label>
        <div class="btns" style="margin-top:10px"><button class="gp-btn gp-btn-primary sm" type="submit"${on ? "" : " disabled"}>Save</button>${on ? "" : "<small style=\"color:var(--gp-text-3)\">Connect a local model first.</small>"}</div>
      </form></div>`;

    const recCard = `<div class="card">
      <h2 style="margin:14px 14px 4px">Which model?</h2>
      <p style="margin:0 14px 10px">The agent needs a model that can call tools. Bigger is better at browsing; models under 7B are fine for the small features but get lost on multi-step tasks. Pull one in a terminal:</p>
      ${RECOMMENDED.map((r) => `<div class="row"><div class="main"><b>${esc(r.id)}</b><small>${esc(r.note)}</small></div>${code(`ollama pull ${r.id}`)}</div>`).join("")}
    </div>`;

    return K.page({ title: "Local AI", theme: ctx.store?.theme, style: STYLE, body: `
      <h1>Local AI<span>.</span></h1>
      <p class="lede">Run Ghost-Prime's AI on your own computer. Start with ${code(PULL_HINT)}, then Test connection. <a href="ghost://memory" style="color:var(--gp-accent-ink)">Cloud providers are on Memory &amp; account.</a></p>
      ${notice ? `<p class="la-msg${n.startsWith("error:") ? " bad" : ""}">${md(notice)}</p>` : ""}
      ${connectCard}${privacyCard}${recCard}` });
  }

  return { page, connected, setPrivacy }; // setPrivacy: the Settings hub's switches (electron/settings-hub.js)
}

const STYLE = `
  .la-st { color: var(--gp-text-2); font-size: 12.5px; }
  .la-pick { max-width: 320px; }
  .la-pick select { flex: 1; min-width: 0; height: 100%; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; }
  .la-pick select option { color: #111; }
  .la-check { display: flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--gp-text-2); }
  .la-msg { margin: 0 0 12px; font-size: 13px; color: var(--gp-text-2); }
  .la-msg.bad { color: var(--gp-danger, #e5484d); }
  .la-opt { display: flex; gap: 10px; align-items: flex-start; margin: 0 0 12px; cursor: pointer; }
  .la-opt input { margin-top: 3px; }
  .la-opt small { display: block; color: var(--gp-text-3); font-size: 12px; margin-top: 2px; }`;
