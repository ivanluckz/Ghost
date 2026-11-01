// Unit tests for the Ghost-Prime lock's pure parts: the hash, constant-time compare, backoff,
// the lock file and the greeting (electron/lock-core.js). No Electron.
//   node test/lock.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hashSecret, verifySecret, safeEqual, backoffMs, checkNewSecret, greetingText, LockStore, DEFAULT_GREETING, GREETING_ALTERNATIVES } from "../electron/lock-core.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 400)}`); }
};

// Hash and verify.
const rec = await hashSecret("correct horse");
check("the hash is scrypt with a salt", rec.alg === "scrypt" && Buffer.from(rec.salt, "base64").length === 16 && Buffer.from(rec.hash, "base64").length === 32);
check("the hash doesn't contain the secret", !JSON.stringify(rec).includes("correct horse"));
check("the right secret verifies", await verifySecret("correct horse", rec));
check("a wrong secret doesn't", !(await verifySecret("correct horsE", rec)));
check("an empty secret doesn't", !(await verifySecret("", rec)));
const rec2 = await hashSecret("correct horse");
check("the same secret gets a different salt and hash", rec2.salt !== rec.salt && rec2.hash !== rec.hash);
check("a broken record never verifies", !(await verifySecret("x", { alg: "md5", hash: "a" })) && !(await verifySecret("x", null)));
check("a tampered cost is refused", !(await verifySecret("correct horse", { ...rec, N: 2 ** 24 })));
check("unicode is normalised (é vs e+◌́)", await verifySecret("café", await hashSecret("café")));

// Constant-time compare.
check("safeEqual: equal", safeEqual(Buffer.from("abc"), Buffer.from("abc")));
check("safeEqual: different", !safeEqual(Buffer.from("abc"), Buffer.from("abd")));
check("safeEqual: different length", !safeEqual(Buffer.from("abc"), Buffer.from("abcd")));

// Rules for a new secret.
check("too short is refused", !!checkNewSecret("123"));
check("a 4-digit PIN is fine", checkNewSecret("1234") === null);
check("very long is refused", !!checkNewSecret("x".repeat(300)));

// Backoff.
check("no wait for the first 3 wrong tries", backoffMs(0) === 0 && backoffMs(2) === 0);
check("then 2 s, 4 s, 8 s", backoffMs(3) === 2000 && backoffMs(4) === 4000 && backoffMs(5) === 8000);
check("capped at 5 minutes", backoffMs(40) === 300000);

// The store: password, wrong tries, persistence.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-lock-unit-"));
let now = 1_000_000;
const s = new LockStore(dir, { now: () => now });
check("defaults: off, no password", !s.config.startup && !s.hasPassword && s.config.greeting.text === DEFAULT_GREETING && s.config.greeting.speak);
await s.setPassword("pin-2468");
check("the file has only a hash", !fs.readFileSync(s.file, "utf8").includes("pin-2468") && s.hasPassword);
check("right password", (await s.checkPassword("pin-2468")).ok);
for (let i = 0; i < 3; i++) await s.checkPassword("nope");
const r = await s.checkPassword("pin-2468");
check("after 3 wrong tries the next is held back", !r.ok && r.throttled && r.retryIn === 2000, JSON.stringify(r));
const reopened = new LockStore(dir, { now: () => now });
check("the backoff survives a restart", reopened.retryIn() === 2000);
now += 2001;
check("after the wait the right password works", (await s.checkPassword("pin-2468")).ok);
check("…and the counter is reset", s.data.failures === 0 && s.retryIn() === 0);
s.set({ startup: true, idleMinutes: 10, onPcLock: true, greeting: { text: "Hey", random: true }, password: null, failures: 99 });
const again = new LockStore(dir);
check("settings persist", again.config.startup && again.config.idleMinutes === 10 && again.config.onPcLock && again.config.greeting.text === "Hey" && again.config.greeting.random);
check("set() can't touch the password or counters", again.hasPassword && again.data.failures === 0);
s.clearPassword();
const cleared = new LockStore(dir);
check("reset removes the password and turns the lock off", !cleared.hasPassword && !cleared.config.startup && !cleared.config.onPcLock && cleared.config.idleMinutes === 0);
fs.writeFileSync(path.join(dir, "lock.json"), "{not json");
check("a broken lock file reads as defaults", !new LockStore(dir).config.startup);
fs.rmSync(dir, { recursive: true, force: true });

// Greeting.
const evening = new Date(2026, 9, 31, 20, 0);
check("default greeting", greetingText({}) === DEFAULT_GREETING);
check("custom text", greetingText({ text: "Hello there" }) === "Hello there");
check("time of day", greetingText({ text: DEFAULT_GREETING, timeOfDay: true }, evening) === "Good evening, strongest of today");
check("time of day, morning, other text", greetingText({ text: "The strongest has returned", timeOfDay: true }, new Date(2026, 9, 31, 8)) === "Good morning. The strongest has returned");
check("random picks an alternative", GREETING_ALTERNATIVES.includes(greetingText({ random: true }, evening, () => 0.5)));

console.log(failures ? `\n${failures} check(s) failed` : "\nAll lock unit checks passed");
process.exit(failures ? 1 : 0);
