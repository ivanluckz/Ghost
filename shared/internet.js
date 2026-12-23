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
const checkMs = () => 4 * everyMs(); // a line that is busy with an upload needs many seconds to answer

export function waitMinutes(env = process.env) {
  if (env.GP_OFFLINE && !env.GHOST_ONLINE_CHECK_URL) return 0; // the browser's own tests: nothing may look at the real internet
  const raw = env.GHOST_OFFLINE_WAIT_MINUTES;
  const n = raw == null || String(raw).trim() === "" ? 720 : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 720;
}

// A school's or a company's network may open https to filter it, under a certificate of its own. The computer knows that
// one, and so does the Claude CLI, but Node's fetch doesn't. Something did answer, though.
const FILTERED = /^(SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|UNABLE_TO_VERIFY_LEAF_SIGNATURE)$/;

/** Or the only way out is a proxy. The CLI takes it and Node's fetch doesn't, so what it can tell is whether that is there. */
function proxy() {
  const typed = process.env.HTTPS_PROXY || process.env.https_proxy;
  try {
    const { protocol, host } = new URL(typed.includes("://") ? typed : `http://${typed}`);
    return `${protocol}//${host}/`; // without the password that may be in it
  } catch {
    return null; // there is none
  }
}

/**
 * Does anything answer? true, false, or null: not in time, and a line that is full with an upload looks like that too.
 * Any answer counts, a refusal too: the way there works. (A Wi-Fi's own login page fails here, on its certificate.)
 * own: the address of the AI in use, if it isn't one of the three. A network can block them all and let that one through.
 */
async function look(own, signal) {
  const [first, ...others] = process.env.GHOST_ONLINE_CHECK_URL ? [process.env.GHOST_ONLINE_CHECK_URL] : [...PLACES, own, proxy()].filter(Boolean);
  const ask = (url) =>
    fetch(url, { method: "HEAD", redirect: "manual", cache: "no-store", signal: AbortSignal.any([AbortSignal.timeout(checkMs()), signal].filter(Boolean)) }).catch((err) => {
      if (!FILTERED.test(err.cause?.code)) throw err;
    });
  const from = Date.now();
  // One after the other: this also looks while an AI thinks, and somebody may pay for every megabyte.
  return ask(first).catch(() => Promise.any(others.map(ask))).then(() => true, () => (Date.now() - from < everyMs() / 2 ? false : null));
}
/** signal: ends a look that is still under way, as "no". Stop doesn't wait for it then. */
export const online = async (own, signal) => (await look(own, signal)) === true;

const words = (err) => [err, err.cause, err.cause?.cause].map((e) => `${e?.name || ""} ${e?.code || ""} ${e?.message || ""}`).join(" ");

/** Could this failure be a lost connection? Not if someone answered, even with an error. */
export function looksLost(err) {
  if (!err || err.status || err.lost === false) return false; // (lost: sendWhenOnline has looked)
  if (err.kind) return err.kind === "network"; // Azure says what it was (azure.js)
  return /connection error|fetch failed|network|socket|terminated|timed? ?out|EAI_AGAIN|ENOTFOUND|ETIMEDOUT|ECONN|ENET|EHOST|UND_ERR/i.test(words(err));
}
/** An answer that didn't come in the time a request has: asked again it would take as long again, and cost the same again. */
const tooSlow = (err) => /(^| )TimeoutError|request timed out|(HEADERS|BODY)_TIMEOUT/i.test(words(err));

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
export async function waitForInternet({ signal, onEvent, cap, own } = {}) {
  if (signal?.aborted) throw new Error("Request aborted");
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
    } while (!(await online(own, signal)));
  } finally {
    cap?.resume();
  }
  if (guessed) patience = Date.now() - since < 12 * everyMs() ? Math.min(2 * patience, 8) : 1;
  guessed = false;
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

// A slow line that is full with a big request (screenshots) lets nothing else through, and looks as dead as one that is.
// So when nothing answers in time, that has to go on for longer than when everything fails at once: it is a guess. If the
// internet was back within a minute then, it had probably never been gone, and the next guess takes twice as long.
let guessed = false;
let patience = 1;

/**
 * Calls onLost(guess) once it has been quiet for a while and nothing on the internet answers, several times in a row.
 * Without it a request can hang for many minutes: a computer isn't always told that its internet is gone (Linux on a
 * Chromebook never is). Tell it with heard() that something came in, and with end() that the request is over.
 * sure(): no guesses now. A request that was broken off by one gets through the next time, however slow the line is.
 */
export function watchLine(onLost, { busy = () => false, sure = () => false, own } = {}) {
  let quiet = true;
  let misses = 0; // in a row
  let clear = 0; // those of them that failed at once
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    if (!quiet || busy()) {
      quiet = true;
      misses = clear = 0;
      return;
    }
    checking = true;
    const seen = await look(own);
    checking = false;
    misses = seen ? 0 : misses + 1;
    clear = seen === false ? clear + 1 : 0;
    const guess = clear < 2;
    if (!quiet || (guess && (sure() || misses < 3 * patience))) return;
    guessed = guess;
    clearInterval(timer);
    onLost(guess);
  }, 3 * everyMs());
  timer.unref?.();
  return {
    heard: () => (quiet = false),
    end() {
      quiet = false; // a look that is still under way counts for nothing then
      clearInterval(timer);
    },
  };
}

/**
 * Sends a request, as often as it takes: when the internet goes away meanwhile, it waits and asks again. A line that
 * broke for a moment only (something answers) gets one more try. own: see look().
 */
export async function sendWhenOnline(send, { signal, onEvent, cap, onBack, own } = {}) {
  let again = false;
  let doubted = false; // a guess has broken it off
  for (;;) {
    const line = new AbortController();
    const lose = (guess) => {
      doubted ||= guess;
      line.abort();
    };
    const watch = watchLine(lose, { own, sure: () => doubted });
    try {
      return await send(signal ? AbortSignal.any([signal, line.signal]) : line.signal);
    } catch (err) {
      watch.end();
      if (signal?.aborted || !(line.signal.aborted || looksLost(err))) throw err;
      if (!line.signal.aborted && (await online(own, signal))) {
        if (again || tooSlow(err)) throw Object.assign(err, { lost: false });
        again = true;
        await pause(everyMs() / 5, signal);
        continue;
      }
    } finally {
      watch.end();
    }
    again = false;
    onBack?.(await waitForInternet({ signal, onEvent, cap, own }));
  }
}
