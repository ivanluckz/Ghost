// A stand-in for an Azure OpenAI resource, used by the tests of every app. It is strict about the rules in
// Microsoft's API description, and each deployment name behaves like one family of models. Nothing leaves this
// computer, and passing here is not proof that a real resource agrees.
import http from "node:http";

export const KEY = "good-key";
export const HOST = "my-res.openai.azure.com";

// tools: "none"      Chat Completions takes tools only with reasoning_effort "none"
//        "responses" tools work on the Responses API only          false: no tools anywhere
// images: false      no pictures       "chat" none on the Responses API        chat: false  no Chat Completions at all
const DEPLOYMENTS = {
  plain: {},
  luna: { tools: "none" }, // like gpt-6-luna: both ways work
  chatonly: { tools: "none", responses: false }, // a gateway without the Responses API
  astra: { tools: "responses" },
  codex: { chat: false }, // like gpt-5-codex
  forgetful: { tools: "responses", carry: false }, // can't hand its thinking back
  stuck: { tools: "responses", responses: false }, // no way in for tools
  old: { old: true, responses: false }, // like Mistral or gpt-4o: max_tokens, no thinking
  notools: { tools: false },
  blind: { images: false },
  nosight: { tools: "responses", images: false },
  ponder: {}, // like gpt-5: a small limit is used up by its thinking, which it calls an error
  cut: {}, strict: {}, embed: {}, busy: {}, full: {}, noquota: {}, long: {}, moved: {},
};
const TOOLS = (m) => `Function tools with reasoning_effort are not supported for ${m} in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.`;
const CREATE_RESPONSE = new Set(["model", "input", "instructions", "tools", "tool_choice", "parallel_tool_calls", "max_output_tokens", "store", "include", "reasoning", "stream", "text", "metadata"]);
const textOf = (c) => (Array.isArray(c) ? c.map((p) => p.text ?? "").join("") : c ?? "");
const broken = (url) => !/^(https:|data:image\/\w+;base64,[\w+/]+=*$)/.test(url);
const NO_IMAGE = ["The image data you provided does not represent a valid image. Please check your input and try again.", { param: "input", code: "invalid_value" }];

/**
 * script(turn, last, tools): what the model does. turn: how many times it has called tools so far, last: the text
 * of the last tool result. Return [{ name, args }] to call tools, or a string to answer.
 * deployments: more of them, or other models behind the names above.
 */
const once = (turn, _last, tools) => (turn === 0 && tools.length ? [{ name: tools[0], args: {} }] : "ok");

export async function fakeAzure({ script = once, deployments = {} } = {}) {
  const all = { ...DEPLOYMENTS, ...deployments };
  const seen = [], leaked = [], thought = new Map();
  let busy = 0;
  const other = http.createServer((q, r) => { leaked.push(q.headers["api-key"] ?? q.headers.authorization ?? "no key"); r.end("{}"); });
  await new Promise((f) => other.listen(0, "127.0.0.1", f));

  const server = http.createServer(async (q, r) => {
    let raw = "";
    for await (const c of q) raw += c;
    const b = raw ? JSON.parse(raw) : {}, path = q.url.replace(/^\/openai\/v1/, "");
    seen.push({ path, url: q.url, key: q.headers["api-key"], auth: q.headers.authorization, body: b });
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (q.method === "OPTIONS") { r.writeHead(204, cors); return r.end(); }
    const json = (status, data, h = {}) => { r.writeHead(status, { "content-type": "application/json", ...cors, ...h }); r.end(JSON.stringify(data)); };
    const bad = (message, more = {}) => json(400, { error: { message, type: "invalid_request_error", param: null, code: null, ...more } });

    if (b.model === "moved") { r.writeHead(307, { location: `http://localhost:${other.address().port}/x`, ...cors }); return r.end(); }
    if (q.headers["api-key"] !== KEY) return json(401, { error: { code: "401", message: "Access denied due to invalid subscription key or wrong API endpoint. Make sure to provide a valid key for an active subscription and use a correct regional API endpoint for your resource." } });
    if (path === "/models") return json(200, { data: [{ id: "gpt-6-luna" }, { id: "gpt-4.1-mini" }] });
    if (path !== "/chat/completions" && path !== "/responses") return json(404, { error: { code: "404", message: "Resource not found" } });
    const d = Object.hasOwn(all, b.model) ? all[b.model] : null;
    if (!d) return json(404, { error: { code: "DeploymentNotFound", message: "The API deployment for this resource does not exist. If you created the deployment within the last 5 minutes, please wait a moment and try again." } });
    if (b.model === "strict") return bad("The response was filtered due to the prompt triggering Azure OpenAI's content management policy. Please modify your prompt and retry.", { code: "content_filter", param: "prompt", type: null, innererror: { code: "ResponsibleAIPolicyViolation", content_filter_result: { hate: { filtered: false, severity: "safe" }, jailbreak: { filtered: true, detected: true } } } });
    if (d.chat === false && path === "/chat/completions") return bad("The requested operation is unsupported.", { code: "OperationNotSupported" });
    if (b.model === "embed") return bad("The chatCompletion operation does not work with the specified model, embed. Please choose different model and try again.", { code: "OperationNotSupported" });
    if (b.model === "long") return bad("This model's maximum context length is 128000 tokens. However, your messages resulted in 200000 tokens.", { code: "context_length_exceeded", param: "messages" });
    if (b.model === "busy" && busy++ % 3 < 2) return json(429, { error: { code: "429", message: "Requests have exceeded the token rate limit of your current pricing tier." } }, { "retry-after-ms": "20", "retry-after": "1" });
    if (b.model === "full") return json(429, { error: { code: "429", message: "Requests have exceeded the token rate limit." } }, { "retry-after": "3600" });
    if (b.model === "noquota") return json(429, { error: { code: "insufficient_quota", message: "Insufficient quota available for instant inference." } });

    const usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18, completion_tokens_details: { reasoning_tokens: 3 } };
    if (path === "/chat/completions") {
      const tools = b.tools ?? [], has = (f) => f in b;
      if (has("tools") && !tools.length) return bad("[] is too short - 'tools'");
      if (!tools.length && has("tool_choice")) return bad("'tool_choice' is only allowed when 'tools' are specified.");
      if (d.old) {
        if (has("max_completion_tokens")) return bad("Unrecognized request argument supplied: max_completion_tokens");
        if (has("reasoning_effort")) return bad("Unrecognized request argument supplied: reasoning_effort");
      } else {
        if (has("max_tokens")) return bad("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", { param: "max_tokens", code: "unsupported_parameter" });
        for (const f of ["temperature", "top_p"]) if (has(f)) return bad(`Unsupported value: '${f}' does not support ${b[f]} with this model. Only the default (1) value is supported.`, { param: f, code: "unsupported_value" });
      }
      if (tools.length && d.tools === false) return bad("'tools' is not supported with this model.", { param: "tools", code: "unsupported_parameter" });
      if (tools.length && d.tools === "none" && b.reasoning_effort !== "none") return bad(TOOLS(b.model), { param: "reasoning_effort" });
      if (tools.length && d.tools === "responses") return bad(b.reasoning_effort === "none" ? "Unsupported value: 'reasoning_effort' does not support 'none' with this model." : TOOLS(b.model), { param: "reasoning_effort" });
      const pictures = b.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p) => p.type === "image_url");
      if (d.images === false && pictures.length) return bad("Invalid content type. image_url is only supported by certain models.", { param: "messages" });
      if (pictures.some((p) => broken(p.image_url.url))) return bad(...NO_IMAGE);
      const open = new Set();
      for (const m of b.messages) {
        if (m.role === "tool") { if (!open.delete(m.tool_call_id)) return bad("messages with role 'tool' must be a response to a preceeding message with 'tool_calls'."); continue; }
        if (open.size) return bad("An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'.");
        for (const c of m.tool_calls ?? []) open.add(c.id);
      }
      if (b.model === "ponder" && b.max_completion_tokens < 1000) return bad("Could not finish the message because max_tokens or model output limit was reached. Please try again with higher max_tokens.");
      const turn = b.messages.filter((m) => m.tool_calls?.length).length, last = b.messages.filter((m) => m.role === "tool").at(-1);
      const say = b.model === "cut" ? "" : b.tool_choice === "none" ? "ok" : script(turn, textOf(last?.content), tools.map((t) => t.function.name));
      const calls = Array.isArray(say) ? say.map((c, i) => ({ id: `call_${turn}_${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })) : null;
      const finish = b.model === "cut" ? "content_filter" : calls ? "tool_calls" : "stop";
      if (b.stream) {
        r.writeHead(200, { "content-type": "text/event-stream", ...cors });
        const chunks = [{ choices: [], id: "", model: "", prompt_filter_results: [{ prompt_index: 0, content_filter_results: { hate: { filtered: false, severity: "safe" } } }] },
          ...(say || "").split(/(?<= )/).map((t) => ({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] })),
          { choices: [{ index: 0, finish_reason: null, content_filter_results: { hate: { filtered: false, severity: "safe" } }, content_filter_offsets: { check_offset: 0, start_offset: 0, end_offset: 8 } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: finish }] }, ...(b.stream_options?.include_usage ? [{ choices: [], usage }] : [])];
        return r.end(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n");
      }
      return json(200, { id: "chatcmpl-1", object: "chat.completion", created: 1, model: `${b.model}-2026`, prompt_filter_results: [], usage,
        choices: [{ index: 0, finish_reason: finish, logprobs: null, content_filter_results: {}, message: { role: "assistant", content: calls ? null : say, refusal: null, ...(calls ? { tool_calls: calls } : {}) } }] });
    }

    // ---- /responses
    if (d.responses === false) return bad("This model is not supported by Responses API.");
    const extra = Object.keys(b).find((k) => !CREATE_RESPONSE.has(k));
    if (extra) return bad(`Unknown parameter: '${extra}'.`, { param: extra, code: "unknown_parameter" });
    if ((b.tools ?? []).some((t) => !t.name || t.function)) return bad("Missing required parameter: 'tools[0].name'.", { param: "tools[0].name", code: "missing_required_parameter" });
    if (b.include?.includes("reasoning.encrypted_content") && d.carry === false) return bad("Encrypted content is not supported with this model.", { param: "include" });
    if (d.tools === false && b.tools?.length) return bad("Hosted tools and function tools are not supported with this model.", { param: "tools" });
    const pictures = b.input.flatMap((x) => (Array.isArray(x.content) ? x.content : [])).filter((p) => p.type === "input_image");
    if ("images" in d && pictures.length) return bad("Image input is not supported with this model.", { param: "input" });
    if (pictures.some((p) => broken(p.image_url))) return bad(...NO_IMAGE);
    const calls = new Map(), done = new Set(), ids = new Set(b.input.filter((x) => x.type === "reasoning").map((x) => x.id));
    for (const x of b.input) {
      if (!["message", "reasoning", "function_call", "function_call_output"].includes(x.type)) return bad(`Invalid value: '${x.type}'.`, { param: "input" });
      if (x.type === "message" && Array.isArray(x.content) && x.content.some((p) => !["input_text", "input_image", "output_text"].includes(p.type))) return bad(`Invalid value: '${x.content.find((p) => !/^(in|out)put_/.test(p.type))?.type}'. Supported values are: 'input_text', 'input_image'.`, { param: "input" });
      if (x.type === "reasoning" && (thought.get(x.id) !== x.encrypted_content || !x.encrypted_content.startsWith(`gAAA-${b.model}-`))) return bad(`The encrypted content for item ${x.id} could not be verified.`, { code: "invalid_encrypted_content" });
      if (x.type === "function_call") { if (x.id && d.carry !== false && !ids.has(x.id.replace("fc_", "rs_"))) return bad(`Item '${x.id}' of type 'function_call' was provided without its required 'reasoning' item: '${x.id.replace("fc_", "rs_")}'.`, { param: "input" }); calls.set(x.call_id, x); }
      if (x.type === "function_call_output") { if (!calls.has(x.call_id)) return bad(`No tool call found for function call output with call_id ${x.call_id}.`, { param: "input" }); done.add(x.call_id); }
    }
    for (const id of calls.keys()) if (!done.has(id)) return bad(`No tool output found for function call ${id}.`, { param: "input" });
    const turn = new Set([...calls.keys()].map((id) => id.split("_")[1])).size, last = b.input.filter((x) => x.type === "function_call_output").at(-1);
    const say = b.tool_choice === "none" ? "ok" : script(turn, textOf(last?.output), (b.tools ?? []).map((t) => t.name));
    const n = `${thought.size + 1}`, output = [];
    if (d.carry !== false) { const sealed = `gAAA-${b.model}-${n}`; thought.set(`rs_${n}`, sealed); output.push({ type: "reasoning", id: `rs_${n}`, summary: [], encrypted_content: sealed }); }
    if (Array.isArray(say)) for (const [i, c] of say.entries()) output.push({ type: "function_call", id: `fc_${n}`, call_id: `call_${turn}_${i}`, name: c.name, arguments: JSON.stringify(c.args ?? {}), status: "completed" });
    else output.push({ type: "message", id: `msg_${n}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: say, annotations: [], logprobs: [] }] });
    json(200, { id: `resp_${n}`, object: "response", created_at: 1, status: "completed", error: null, incomplete_details: null, instructions: b.instructions ?? null, model: `${b.model}-2026`, output, parallel_tool_calls: true, tool_choice: b.tool_choice ?? "auto", tools: b.tools ?? [], temperature: null, top_p: null, metadata: {},
      usage: { input_tokens: 11, input_tokens_details: { cached_tokens: 0 }, output_tokens: 7, output_tokens_details: { reasoning_tokens: 3 }, total_tokens: 18 } });
  });
  await new Promise((f) => server.listen(0, "127.0.0.1", f));
  const local = `http://127.0.0.1:${server.address().port}`, real = globalThis.fetch;
  return {
    base: `${local}/openai/v1`, seen, leaked,
    last: () => seen.at(-1),
    /** The apps keep using the real https address; from here on this process ends up at the stand-in instead. */
    install(host = HOST) { globalThis.fetch = (url, init) => real(String(url).replace(`https://${host}`, local), init); },
    close() { globalThis.fetch = real; for (const s of [server, other]) { s.close(); s.closeAllConnections(); } },
  };
}
