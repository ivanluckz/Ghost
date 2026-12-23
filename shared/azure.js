// Azure AI (Azure OpenAI and AI Foundry resources) for every Ghost app. What sets it apart from the other
// OpenAI-style servers: the address is the user's own resource, the key goes in an api-key header, the "model"
// is the name of a deployment, and each model family accepts different fields. A request that is refused for
// its form is changed and sent again, and what worked is remembered per deployment.
//
//   azureAddress(typed)               what people paste from the portal -> the one address the API lives at
//   azureChat({ base, key, body })    a chat request -> a Response in Chat Completions shape, always
//   azureCheck({ base, key, model })  one tiny message with a tool: do key, address, deployment and tools work?
//
// One file, no imports: this is shared/azure.js, and `node scripts/check-shared.mjs --sync` copies it to
// browser/src, pc-app/src/main/agent and extension. The phone app has the same rules in Azure.kt.

const NAME = "[a-z0-9][a-z0-9-]{0,62}[a-z0-9]";
const LIKE = "like https://my-resource.openai.azure.com";
/** Microsoft's own addresses for a resource. Anything else would be handed the key too: only when the user says so. */
export const AZURE_HOST = new RegExp(`^(${NAME})\\.(openai|services\\.ai|cognitiveservices)\\.azure\\.com$`);

/**
 * What the user typed or pasted -> { base, host, known, deployment }. Takes the resource's name or address, a
 * deployment's whole "target URI", a Foundry project address, or the ready-made /openai/v1 address.
 * known: false means it isn't one of Microsoft's hosts. Throws a plain sentence when it can't be used.
 */
export function azureAddress(typed) {
  const s = String(typed ?? "").trim();
  if (!s) throw new Error(`Enter your Azure resource's address, ${LIKE}`);
  // As a name it would be looked up on the internet, and anyone on the way could read it.
  if (/^([0-9a-f]{32}|[a-z0-9]{65,})$/i.test(s)) throw new Error(`That looks like a key. This field is for the address, ${LIKE}`);
  if (new RegExp(`^${NAME}$`, "i").test(s)) return azureAddress(`https://${s}.openai.azure.com`);
  const whole = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  let u = null;
  try { u = new URL(whole ? s : `https://${s}`); } catch {}
  if (!u || (!whole && !u.hostname.includes("."))) throw new Error(`That isn't a web address. It should look ${LIKE}`);
  if (u.protocol !== "https:") throw new Error("The Azure address must start with https://, so the key is never sent in the open.");
  if (u.username || u.password) throw new Error("Paste the address without a user name or password in it.");
  const own = u.port ? null : u.hostname.match(AZURE_HOST);
  // The portal still shows some addresses on cognitiveservices; the chat API is documented on openai.azure.com.
  const host = own?.[2] === "cognitiveservices" ? `${own[1]}.openai.azure.com` : u.host;
  let deployment = u.pathname.match(/\/deployments\/([^/]+)/)?.[1] ?? "";
  try { deployment = decodeURIComponent(deployment); } catch {}
  const path = u.pathname.replace(/\/(?:chat\/completions|responses|models)?\/*$/, ""); // a company gateway keeps its own path
  return { base: `https://${host}${own || !path ? "/openai/v1" : path}`, host, known: !!own, deployment };
}

// ---------- What each deployment accepts ----------

// `${base}|${deployment}` -> what its refusals taught us. Kept for this run of the app.
//   oldLimit    wants max_tokens           noEffort   refuses reasoning_effort (it doesn't think)
//   responses   true: tools only work on the Responses API · false: this address or model has no such API
//   works       the Responses API has answered here: what it refuses from then on says nothing about the deployment
//   effortNone  takes tools on Chat Completions only while it doesn't think
//   noTools     refuses tools everywhere   noCarry    can't hand its thinking back · noUsage: refuses stream_options
const learned = new Map();
const idOf = (base, model) => `${String(base).replace(/\/+$/, "")}|${model}`;
/** Test only: as if the app had just started. */
export const forgetAzure = () => { learned.clear(); thoughts.clear(); };

const CHANGES = 5; // to one request; a deployment needs three at most
const ROOM = 2048; // small jobs: the thinking counts against the limit too, so leave some space for it

const textOf = (c) => (Array.isArray(c) ? c.map((p) => p?.text ?? "").join("") : c ?? "");

function chatBody(q, body, limit, quick) {
  // Models that think refuse temperature and top_p, and the limit has two names.
  const { temperature: _t, top_p: _p, max_tokens: _m, max_completion_tokens: _c, ...rest } = body;
  const tools = !!rest.tools?.length;
  if (!tools) { delete rest.tools; delete rest.tool_choice; delete rest.parallel_tool_calls; }
  if (q.noUsage) delete rest.stream_options;
  if (tools && q.effortNone) rest.reasoning_effort = "none";
  else if (quick && !tools) rest.reasoning_effort ??= "low";
  if (q.noEffort) delete rest.reasoning_effort;
  if (limit) rest[q.oldLimit ? "max_tokens" : "max_completion_tokens"] = limit + (quick && !q.noEffort ? ROOM : 0);
  return rest;
}

/** After a refused chat request (message: the error's code and text): what to change, or null when changing its form won't help. */
function fromChat(q, message, sent) {
  // A model that writes code (gpt-…-codex) can be on the Responses API only. Speech, pictures and embeddings are refused there too.
  if (sent.tools && q.responses == null && /OperationNotSupported|operation does not work with the specified model/i.test(message)) return { responses: true };
  if (sent.tools && /\/v1\/responses|responses api/i.test(message)) {
    if (q.effortNone) return { noTools: true };
    return q.responses === false ? { effortNone: true } : { responses: true }; // there it can think and use tools
  }
  if ("max_completion_tokens" in sent && /max_completion_tokens/.test(message) && !/use '?max_completion_tokens/i.test(message)) return { oldLimit: true };
  if ("max_tokens" in sent && /max_tokens/.test(message)) return { oldLimit: false };
  if ("reasoning_effort" in sent && /reasoning.?effort/i.test(message)) return sent.reasoning_effort === "none" ? { noTools: true } : { noEffort: true };
  if (sent.stream_options && /stream_options/.test(message)) return { noUsage: true };
  return null;
}

// ---------- The Responses API ----------
// The newest models only take tools here. The apps keep their conversations in Chat Completions form, so both
// directions are translated in this file and nobody else needs to know.

// The model's thinking has to go back untouched with the tool calls it led to. It comes encrypted and is of no use
// to any other deployment, so it stays here, under the deployment and the first call's id, instead of in the
// conversation: a chat can move to another deployment, or another AI, at any point.
const thoughts = new Map();
const KEEP = 200; // turns
function dropThoughts(id) { for (const k of [...thoughts.keys()]) if (k.startsWith(`${id}|`)) thoughts.delete(k); }

const inputPart = (p) => (p.type === "text" ? { type: "input_text", text: p.text }
  : p.type === "image_url" ? { type: "input_image", image_url: p.image_url.url, detail: p.image_url.detail ?? "auto" } : p);

function responsesBody(q, { model, messages, tools, tool_choice: choice, parallel_tool_calls: parallel }, limit, id) {
  const input = [];
  let instructions = "";
  for (const m of messages) {
    if (m.role === "system" || m.role === "developer") {
      if (!input.length) instructions += `${instructions && "\n\n"}${textOf(m.content)}`;
      else input.push({ type: "message", role: "developer", content: textOf(m.content) });
    } else if (m.role === "tool") input.push({ type: "function_call_output", call_id: m.tool_call_id, output: textOf(m.content) });
    else if (m.role === "assistant") {
      const kept = thoughts.get(`${id}|${m.tool_calls?.[0]?.id}`);
      if (kept) { input.push(...kept); continue; }
      const said = textOf(m.content);
      if (said) input.push({ type: "message", role: "assistant", content: said });
      for (const c of m.tool_calls ?? []) input.push({ type: "function_call", call_id: c.id, name: c.function.name, arguments: c.function.arguments || "{}" });
    } else input.push({ type: "message", role: "user", content: Array.isArray(m.content) ? m.content.map(inputPart) : textOf(m.content) });
  }
  return {
    model, input, ...(instructions ? { instructions } : {}),
    tools: tools.map(({ function: f }) => ({ type: "function", name: f.name, description: f.description, parameters: f.parameters ?? { type: "object", properties: {} }, strict: false })),
    ...(choice ? { tool_choice: choice.function ? { type: "function", name: choice.function.name } : choice } : {}),
    ...(parallel == null ? {} : { parallel_tool_calls: parallel }),
    ...(limit ? { max_output_tokens: Math.max(16, limit) } : {}),
    store: false, // Microsoft would keep the conversation otherwise
    ...(q.noCarry ? {} : { include: ["reasoning.encrypted_content"] }),
  };
}

function asChat(j, id) { // (Microsoft's API description calls a message "output_message"; OpenAI's own API says "message")
  const out = j.output ?? [], calls = out.filter((x) => x.type === "function_call");
  const text = out.filter((x) => /^(output_)?message$/.test(x.type)).flatMap((x) => x.content ?? []).map((p) => p.text ?? p.refusal ?? "").join("");
  if (calls.length && out.some((x) => x.type === "reasoning" && x.encrypted_content)) {
    thoughts.set(`${id}|${calls[0].call_id}`, out);
    if (thoughts.size > KEEP) thoughts.delete(thoughts.keys().next().value);
  }
  const cut = j.incomplete_details?.reason, u = j.usage;
  return {
    id: j.id, object: "chat.completion", model: j.model,
    choices: [{
      index: 0, finish_reason: cut ? (cut === "content_filter" ? cut : "length") : calls.length ? "tool_calls" : "stop",
      message: { role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.call_id, type: "function", function: { name: c.name, arguments: c.arguments } })) } : {}) },
    }],
    ...(u ? { usage: { prompt_tokens: u.input_tokens, completion_tokens: u.output_tokens, total_tokens: u.total_tokens, completion_tokens_details: { reasoning_tokens: u.output_tokens_details?.reasoning_tokens ?? 0 } } } : {}),
  };
}

// ---------- Errors ----------

const TOO_LONG = /context.?(length|window)|maximum context|too (long|large|many tokens)/i;

/**
 * Azure's refusal in words a person can act on: { kind, text }. kind: filter, address, deployment, key, quota,
 * busy, model, long or other. error is the "error" object of the answer. Never contains the key.
 */
export function azureProblem(status, error, model) {
  const code = String(error?.code ?? ""), inner = error?.innererror ?? {}, msg = String((typeof error === "string" ? error : error?.message) ?? "").replace(/\s+/g, " ").trim();
  const said = msg ? ` (Azure said: ${msg.slice(0, 200)})` : "";
  if (code === "content_filter" || inner.code === "ResponsibleAIPolicyViolation") {
    const why = Object.entries(inner.content_filter_result ?? inner.content_filter_results ?? {}).filter(([, v]) => v?.filtered || v?.detected).map(([k]) => k.replace(/_/g, " "));
    return { kind: "filter", text: `Azure's content filter blocked this${why.length ? ` (${why.join(", ")})` : ""}. It can be wrong: try other words or a new chat. How strict it is, is set on the deployment in Azure.` };
  }
  if (!status || (status >= 300 && status < 400)) return { kind: "address", text: "That address sends requests on to another site, so Ghost-Prime stopped before giving it the key. Check the Azure address." };
  if (code === "DeploymentNotFound") return { kind: "deployment", text: `Azure has no deployment called "${model}" on this resource. Use the deployment's own name, not the model's. A new one can take five minutes to work.` };
  if (status === 404) return { kind: "deployment", text: `Azure found nothing at that address for "${model}". Check the address (it usually ends in .openai.azure.com) and the deployment's name.${said}` };
  if (status === 401) return { kind: "key", text: "Azure didn't accept the key. The key and the address must belong to the same resource." };
  if (status === 403) return { kind: "key", text: `Azure refused access. The resource may only allow certain networks, or have keys turned off.${said}` };
  if (status === 429 && /insufficient.?quota|exceeded your current quota/i.test(`${code} ${msg}`)) return { kind: "quota", text: "This Azure account has no quota left for that model, so waiting won't help. Raise the quota in Azure AI Foundry, or use another deployment." };
  if (status === 429) return { kind: "busy", text: "The Azure deployment reached its limit for this minute. Wait a little, or raise its tokens per minute in Azure." };
  if (status >= 500) return { kind: "busy", text: "Azure is busy right now. Try again in a minute." };
  if (code === "OperationNotSupported" || /operation does not work with the specified model/i.test(msg)) return { kind: "model", text: `"${model}" can't chat: it may be a speech, image or embedding model. Pick another deployment.` };
  if (TOO_LONG.test(`${code.replace(/_/g, " ")} ${msg}`)) return { kind: "long", text: `This got too long for "${model}". Start a new chat, or use a deployment with more room.${said}` };
  if (/\btools?\b|function.?call/i.test(msg)) return { kind: "model", text: cantAct(model) + said };
  return { kind: "other", text: `Azure error ${status}${said}` };
}

// Chat Completions without thinking: the other way in for tools when the Responses API refuses.
const OTHER_WAY = { responses: false, effortNone: true };
/** Whether the Responses API refused as such, or for this model, and not because of something in this one request. */
const notHere = (status, said) => status === 404 || (/responses api|operation|not supported|unsupported/i.test(said) && !/image/i.test(said));

const cantAct = (model) => `"${model}" can't use Ghost-Prime's tools. Pick another deployment, such as gpt-6-luna or gpt-6-sol.`;
const failed = (kind, text, more = {}) => Object.assign(new Error(text), { kind, friendly: text, ...more });

// ---------- Sending ----------

const BUSY = new Set([429, 500, 502, 503, 504]);
const WAITS = [2000, 5000, 10000];
const LONGEST = 60_000;

/** How long to wait before asking again, in ms: Azure's own number when it gives one. */
export function azureWait(headers, attempt) {
  const ms = Number(headers.get("retry-after-ms")), s = Number(headers.get("retry-after"));
  return ms > 0 ? ms : s > 0 ? s * 1000 : WAITS[attempt] ?? WAITS.at(-1);
}

const sleep = (ms, signal) => new Promise((done, stop) => {
  const quit = () => { clearTimeout(timer); stop(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", quit); done(); }, ms);
  signal?.addEventListener("abort", quit, { once: true });
});

/**
 * Sends one chat request the way this deployment wants it. → a Response in Chat Completions shape (JSON, or an
 * event stream when body.stream is set and there are no tools).
 * body:    an ordinary Chat Completions request; body.model is the deployment's name
 * limit:   the most tokens to write (leave it out in agent loops) · quick: a small job, so think only a little
 * retries: how often to wait and ask again while Azure is busy
 * bearer:  true for OpenAI's own API, which has the same rules for its models but takes the key as a Bearer token
 * explain: turns a refusal into { kind, text } (azureProblem unless given)
 * onWait:  called with (ms, why) before each wait, so the app can say what it is waiting for
 * Throws errors with .kind (see azureProblem, plus "network"), .status and .said (the server's own words).
 * An aborted or timed-out signal throws its own reason, unchanged.
 */
export async function azureChat({ base, key, headers = {}, body, limit = 0, quick = false, retries = 3, bearer = false, explain = azureProblem, onWait, signal }) {
  const at = String(base).replace(/\/+$/, ""), model = body.model, id = idOf(base, model);
  const learn = (more) => learned.set(id, { ...learned.get(id), ...more });
  // Copied from a field that shows dots, for example. No request can carry it, which would look like a lost connection.
  if (/[^\x21-\x7e]/.test(String(key ?? "").trim())) throw failed("key", "That can't be the key: it has characters in it that no key has. Copy it again.");
  let refused = null; // by the Responses API, while the other way in is being tried
  for (let changes = 0, waits = 0; ;) {
    const q = { ...learned.get(id), ...(refused && OTHER_WAY) }, modern = !!body.tools?.length && q.responses === true;
    const sent = modern ? responsesBody(q, body, limit, id) : chatBody(q, body, limit, quick);
    let r;
    try {
      r = await fetch(`${at}/${modern ? "responses" : "chat/completions"}`, {
        method: "POST", signal, redirect: "manual", // a redirect would take the key along to another site
        headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${key}` } : { "api-key": key }), ...headers },
        body: JSON.stringify(sent),
      });
    } catch (err) {
      if (signal?.aborted || err?.name === "AbortError" || err?.name === "TimeoutError") throw err;
      throw failed("network", `Couldn't reach ${new URL(at).host}. Check the address, and that you're online.`, { cause: err });
    }
    if (r.ok && !modern) { if (refused && !q.works) learn(OTHER_WAY); return r; } // only what worked is remembered
    const j = await r.json().catch((err) => {
      if (signal?.aborted) throw err;
      // A refusal says enough with its number. Half an answer isn't an empty one: a task would end here and look finished.
      if (r.ok) throw failed("network", "The connection to Azure broke off halfway through the answer. Ask again.", { cause: err });
      return {};
    });
    if (r.ok && j.status !== "failed" && !j.error) {
      if (!q.works) learn({ works: true });
      return new Response(JSON.stringify(asChat(j, id)), { headers: { "content-type": "application/json" } });
    }

    const status = r.ok ? 500 : r.status; // the Responses API reports some failures inside a normal answer
    const error = typeof j?.error === "string" ? { message: j.error } : j?.error ?? { message: j?.message ?? (j?.detail ? JSON.stringify(j.detail) : "") };
    const said = String(error.message ?? ""), { kind, text } = explain(status, error, model);
    if ((status === 400 || (modern && status === 404)) && kind !== "filter" && kind !== "long" && changes++ < CHANGES) {
      if (modern) {
        // Thinking it can't read (any more) is left out once. A model that can't hand over any isn't asked for it again.
        if (/encrypted/i.test(said) && !q.noCarry) {
          if (sent.input.some((x) => x.type === "reasoning")) dropThoughts(id); else learn({ noCarry: true });
          continue;
        }
        refused = { kind, text, status, said };
        continue;
      } else {
        const more = fromChat(q, `${error.code ?? ""} ${said}`, sent);
        if (more?.noTools) {
          // Neither way works. If the first refusal was about something in this request, that is what the user can change.
          if (refused && !notHere(refused.status, refused.said)) throw failed(refused.kind, refused.text, refused);
          learned.delete(id); // another model may have been put behind the name: the next message finds out again
          throw failed("model", cantAct(model), { status, said });
        }
        if (more) { learn(more); continue; }
      }
    }
    if (BUSY.has(status) && kind !== "quota" && waits < retries) {
      const ms = azureWait(r.headers, waits++);
      if (ms <= LONGEST) { onWait?.(ms, status === 429 ? "Azure's limit for this minute is reached" : "Azure is busy"); await sleep(ms, signal); continue; }
    }
    throw failed(kind, text, { status, said });
  }
}

/**
 * Tries a deployment with one tiny message and one tool, which is what the agent needs of it. Costs a fraction of
 * a cent. → null when all is well, or a sentence when Azure was too busy to tell. Throws what is wrong otherwise.
 * It starts from nothing: another model may have been put behind the same name.
 */
export async function azureCheck({ base, key, model, signal = AbortSignal.timeout(45_000) }) {
  learned.delete(idOf(base, model));
  dropThoughts(idOf(base, model));
  const tools = [{ type: "function", function: { name: "ready", description: "Say that everything works.", parameters: { type: "object", properties: {} } } }];
  try {
    const r = await azureChat({ base, key, signal, retries: 0, limit: 64, body: { model, messages: [{ role: "user", content: "Reply with OK." }], tools, tool_choice: "auto" } });
    if (!Array.isArray((await r.json().catch(() => null))?.choices)) throw failed("address", "Something answered at that address, but not Azure's chat API. Check the address.");
    return null;
  } catch (err) {
    if (/output limit was reached/i.test(err.said)) return null; // cut short while it was thinking, so everything works
    if (err.kind === "busy") return `${err.message} It couldn't be tested just now.`;
    throw err?.name === "TimeoutError" ? failed("network", "Azure didn't answer in time. Try again in a minute.") : err;
  }
}
