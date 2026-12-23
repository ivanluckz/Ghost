// A run that has to wait shows it as the step the agent's own `wait` tool has, so every place that shows a run (the
// sidebar, the island, Discord, the ghost command, a background task) already knows how to.
import { looksLost, sendWhenOnline, waitMinutes } from "./internet.js";

let seq = 0;
/** Starts such a step: "Waiting for <what>". → end(), or end(true) when it came to nothing. */
export function waitStep(onEvent, what) {
  const id = `wait_${++seq}`;
  onEvent({ type: "tool_start", id, name: "wait", input: { text: what } });
  return (failed = false) => onEvent({ type: "tool_end", id, isError: failed });
}

/** What internet.js tells while it waits, as that step. */
export function internetStep(onEvent) {
  let end = null;
  return ({ kind }) => {
    if (kind === "offline") end = waitStep(onEvent, "the internet");
    else end?.();
  };
}

// A server on this computer or in this network doesn't need the internet: if it doesn't answer, it isn't running.
const NEAR = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[)|\.(local|lan|home|internal)$|^[^.]+$/i;

/**
 * Sends one request of a run: send(signal). Without internet it waits, as long as it takes, and sends it again; onBack
 * gets a note for the AI then (how long it took), to put into what is sent. A line that only broke for a moment gets
 * one more try.
 */
export async function sendPatiently(send, { base, signal, onEvent, onBack }) {
  let host = "";
  try { host = new URL(base).hostname; } catch {}
  if (!waitMinutes() || (NEAR.test(host) && !process.env.GHOST_ONLINE_CHECK_URL)) return send(signal);
  const patient = () => sendWhenOnline(send, { signal, onEvent: internetStep(onEvent), onBack });
  try {
    return await patient();
  } catch (err) {
    if (signal.aborted || err.name === "TimeoutError" || !looksLost(err)) throw err;
    return patient();
  }
}
