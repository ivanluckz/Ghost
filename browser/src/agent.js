#!/usr/bin/env node
// Terminal front end: a standalone Playwright Chromium window driven from a REPL.
import readline from "node:readline/promises";
import { BrowserSession } from "./browser.js";
import { createBrowserServer } from "./tools.js";
import { runAgent, DEFAULT_MODEL } from "./runner.js";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const optNames = new Set(["--model", "--profile", "--max-turns"]);
const task = args.filter((a, i) => !a.startsWith("--") && !optNames.has(args[i - 1])).join(" ");

const model = opt("--model", DEFAULT_MODEL);
const maxTurns = Number(opt("--max-turns", 150));

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const askUser = async (q) => {
  process.stdout.write("\n");
  return rl.question(`\x1b[33m🤖 Agent asks:\x1b[0m ${q}\n\x1b[33m> \x1b[0m`);
};

const browser = new BrowserSession({ headless: flag("--headless"), profileDir: opt("--profile", ".browser-profile") });
await browser.start();
const { server, toolNames } = createBrowserServer(browser, { askUser });

const dim = (s) => `\x1b[2m${s}\x1b[0m`;
let sessionId;
let abortController;

function onEvent(e) {
  if (e.type === "text") console.log(`\n${e.text}`);
  if (e.type === "tool_start") {
    const input = JSON.stringify(e.input);
    console.log(dim(`  → ${e.name} ${input.length > 140 ? `${input.slice(0, 140)}…` : input}`));
  }
  if (e.type === "result") {
    if (e.subtype !== "success") console.log(`\n\x1b[31m[stopped: ${e.subtype}]\x1b[0m`);
    if (e.turns != null) {
      const cost = e.cost != null ? `, $${e.cost.toFixed(4)}` : "";
      console.log(dim(`\n[${e.turns} turns, ${(e.durationMs / 1000).toFixed(1)}s${cost}]`));
    }
  }
}

async function run(prompt) {
  abortController = new AbortController();
  try {
    sessionId = await runAgent({ prompt, sessionId, server, toolNames, onEvent, model, maxTurns, abortController });
  } catch (err) {
    console.error(`\x1b[31mError: ${err.message}\x1b[0m`);
  } finally {
    abortController = null;
  }
}

async function shutdown() {
  rl.close();
  await browser.close();
  process.exit(0);
}
// Ctrl+C stops the current task; a second Ctrl+C (or one while idle) quits.
process.on("SIGINT", () => (abortController ? abortController.abort() : shutdown()));
rl.on("SIGINT", () => (abortController ? abortController.abort() : shutdown()));

console.log(dim(`Browser agent ready (model: ${model}). Type a task, "new" to start a fresh conversation, or "exit". Ctrl+C stops a running task.`));

if (task) {
  await run(task);
  if (flag("--once")) await shutdown();
}

while (true) {
  const line = (await rl.question("\n\x1b[36myou>\x1b[0m ")).trim();
  if (!line) continue;
  if (line === "exit" || line === "quit") break;
  if (line === "new") {
    sessionId = undefined;
    console.log(dim("Started a fresh conversation (browser state kept)."));
    continue;
  }
  await run(line);
}
await shutdown();
