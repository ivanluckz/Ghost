// No internet? Then a task waits for it and goes on where it was, instead of failing with everything it had done.
// School Wi-Fi, a hotspot and the power come and go, and "connected" in the system's eyes only means that there is
// Wi-Fi. So when a request to an AI gets lost, this looks whether anything answers at all. If something does, it is
// the AI that can't be reached, and that is for the app (another AI) or the user.
// The same file runs in the PC app and the browser: change it in shared/, then node scripts/check-shared.mjs --sync.
//
//   GHOST_OFFLINE_WAIT_MINUTES   how long a task waits at most, default 720; 0 = it fails at once, as it used to
//   GHOST_ONLINE_CHECK_URL, GHOST_ONLINE_CHECK_SECONDS   the one address to try, and how often (tests)
//
// No imports, so it can be tested by itself. pc-app/scripts/smoke-internet.mjs and browser/test/internet.js do that.

// Google's address for just this question (Chrome asks it too). The two AIs are for a network that blocks that one.
const PLACES = ["https://www.gstatic.com/generate_204", "https://generativelanguage.googleapis.com/", "https://api.anthropic.com/"];
const everyMs = () => (Number(process.env.GHOST_ONLINE_CHECK_SECONDS) || 5) * 1000; // without internet a check costs no data
const checkMs = () => Math.min(6000, 10 * everyMs());

export function waitMinutes(env = process.env) {
  if (env.GP_OFFLINE && !env.GHOST_ONLINE_CHECK_URL) return 0; // the browser's own tests: nothing may look at the real internet
  const raw = env.GHOST_OFFLINE_WAIT_MINUTES;
  const n = raw == null || String(raw).trim() === "" ? 720 : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 720;
}

/** Any answer counts, a refusal too: the way there works. (A Wi-Fi's own login page fails here, on its certificate.) */
export async function online() {
  const [first, ...others] = process.env.GHOST_ONLINE_CHECK_URL ? [process.env.GHOST_ONLINE_CHECK_URL] : PLACES;
  const ask = (url) => fetch(url, { method: "HEAD", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(checkMs()) });
  // One after the other: this also looks while an AI thinks, and somebody may pay for every megabyte.
  return ask(first).catch(() => Promise.any(others.map(ask))).then(() => true, () => false);
}

/** Could this failure be a lost connection? Not if someone answered, even with an error. */
export function looksLost(err) {
  if (!err || err.status) return false;
  if (err.kind) return err.kind === "network"; // Azure says what it was (azure.js)
  const words = [err, err.cause, err.cause?.cause].map((e) => `${e?.name || ""} ${e?.code || ""} ${e?.message || ""}`).join(" ");
  return /connection error|fetch failed|network|socket|terminated|timed? ?out|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|ECONN|ENET|EHOST|UND_ERR/i.test(words);
}

const pause = (ms, signal) =>
  new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new Error("Request aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });

const clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export function howLong(ms) {
  const min = Math.round(ms / 60_000);
  if (min < 1) return `${Math.max(1, Math.round(ms / 1000))} s`;
  return min < 90 ? `${min} min` : `${Math.round(min / 60)} hours`;
}

/**
 * Waits until something answers again: tells the app ({ kind: "offline", since }, then { kind: "online", after }), and
 * stops the task's own clock (cap: the PC app's run-cap.js) for as long. Returns what the brain has to know then.
 * Throws when it gave up, or when the user stopped the task.
 */
export async function waitForInternet({ signal, onEvent, cap } = {}) {
  const since = Date.now();
  cap?.pause();
  onEvent?.({ kind: "offline", since });
  try {
    do {
      await pause(everyMs(), signal);
      if (Date.now() - since > waitMinutes() * 60_000) {
        const friendly = `There was no internet for ${howLong(Date.now() - since)}, so I stopped waiting. Send it again when you're back online.`;
        throw Object.assign(new Error(friendly), { kind: "offline", friendly });
      }
    } while (!(await online()));
  } finally {
    cap?.resume();
  }
  onEvent?.({ kind: "online", after: howLong(Date.now() - since) });
  return backNote(since);
}

/** The brain's own "now" is from before the wait: "in ten minutes" would come out wrong, and some things are too late. */
export function backNote(since, now = Date.now()) {
  const day = new Date(now).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  return (
    `[Note from Ghost-Prime, not from the user: there was no internet from ${clock(since)} until now, ${clock(now)} on ${day}. ` +
    `Times in the user's request ("in ten minutes") count from when they asked. If it is too late for something, ask before you do it.]`
  );
}

/**
 * Calls onLost once it has been quiet for a while and nothing on the internet answers, twice in a row. Without it a
 * request can hang for many minutes: a computer isn't always told that its internet is gone (Linux on a Chromebook
 * never is). Tell it with heard() that something came in, and with end() that the request is over.
 */
export function watchLine(onLost, { busy = () => false } = {}) {
  let quiet = true;
  let misses = 0;
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    if (!quiet || busy()) {
      quiet = true;
      misses = 0;
      return;
    }
    checking = true;
    misses = (await online()) ? 0 : misses + 1;
    checking = false;
    if (misses < 2 || !quiet) return;
    clearInterval(timer);
    onLost();
  }, 3 * everyMs());
  timer.unref?.();
  return { heard: () => (quiet = false), end: () => clearInterval(timer) };
}

/** Sends a request, as often as it takes: when the internet goes away meanwhile, it waits and asks again. */
export async function sendWhenOnline(send, { signal, onEvent, cap, onBack } = {}) {
  for (;;) {
    const line = new AbortController();
    const watch = watchLine(() => line.abort());
    try {
      return await send(signal ? AbortSignal.any([signal, line.signal]) : line.signal);
    } catch (err) {
      if (signal?.aborted || !(line.signal.aborted || (looksLost(err) && !(await online())))) throw err;
    } finally {
      watch.end();
    }
    onBack?.(await waitForInternet({ signal, onEvent, cap }));
  }
}
