// Reaching the app's main process from an e2e test without a hook in the app: start it with `--inspect=0`, then
// evaluate in the main process. electron/state.js is imported through the main context's own ESM loader, so `S` is the
// app's own shared state, not a copy.
//   const main = await attachMain(appLog);      // appLog: the lines the app printed (the inspector address is in them)
//   await main("return S.win.getBounds();");     // the body runs with S in scope; the result must be JSON
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const STATE_URL = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../electron/state.js")).href;

export async function attachMain(appLog, { waitMs = 60000 } = {}) {
  const end = Date.now() + waitMs;
  let url = null;
  while (!url && Date.now() < end) { url = /ws:\/\/127\.0\.0\.1:\d+\/[\w-]+/.exec(appLog.join(""))?.[0]; if (!url) await new Promise((r) => setTimeout(r, 250)); }
  if (!url) throw new Error("the app printed no inspector address (start it with --inspect=0)");
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const pending = new Map();
  let nextId = 0;
  ws.onmessage = (m) => { const d = JSON.parse(m.data); pending.get(d.id)?.(d); };
  const main = async (body) => {
    const expression = `(() => { const vm = process.getBuiltinModule("vm");
      const load = new vm.Script(${JSON.stringify(`import(${JSON.stringify(STATE_URL)})`)}, { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER }).runInThisContext();
      return load.then(async ({ S }) => JSON.stringify(await (async () => { ${body} })())); })()`;
    const id = ++nextId;
    const reply = await new Promise((r) => { pending.set(id, r); ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } })); });
    pending.delete(id);
    if (reply.result?.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? "evaluate failed");
    const v = reply.result.result.value;
    return v === undefined ? undefined : JSON.parse(v);
  };
  main.close = () => { try { ws.close(); } catch {} };
  return main;
}
