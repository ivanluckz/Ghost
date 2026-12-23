// Azure Speech and Translator (src/azure-speech.js): what is asked for, how long recordings are cut, and what each
// refusal says. Then the browser's dictation with it (electron/stt.js) and saving its key (electron/ai-providers.js).
// fetch is replaced, so there is no network and no real Azure.
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { AiProviders } from "../electron/ai-providers.js";
import { createSpeechToText, STT_DEFAULTS } from "../electron/stt.js";
import { azureHear, azureRegion, azureSay, azureTranslate, azureVoices, parts, AZURE_VOICES } from "../src/azure-speech.js";

const seen = [];
let answer = () => new Response("{}");
globalThis.fetch = async (url, init = {}) => { seen.push({ url: String(url), h: init.headers, body: init.body, redirect: init.redirect }); return answer(seen.length); };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const at = { region: "South Africa North", key: "k" };
const ok = (what) => console.log(`ok  ${what}`);

// A tone with a silence of 0.4 s at each of the given seconds.
function wav(seconds, quiet = [], rate = 16000) {
  const b = Buffer.alloc(44 + seconds * rate * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + seconds * rate * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(seconds * rate * 2, 40);
  for (let i = 0; i < seconds * rate; i++) b.writeInt16LE(quiet.some((q) => Math.abs(i / rate - q) < 0.2) ? 0 : (i % 40 < 20 ? 6000 : -6000), 44 + i * 2);
  return b;
}

assert.deepEqual([azureRegion("South Africa North"), azureRegion("westeurope"), azureRegion("East US 2")], ["southafricanorth", "westeurope", "eastus2"]);
for (const bad of ["", "evil.example/", "a", "west europe#", "../x"]) assert.throws(() => azureRegion(bad), { kind: "region" });
ok("a region can be typed as Azure shows it, and can't turn into another address");

answer = () => json({ RecognitionStatus: "Success", DisplayText: "Habari ya asubuhi.", Offset: 1, Duration: 2 });
assert.equal(await azureHear({ ...at, wav: wav(2), language: "sw" }), "Habari ya asubuhi.");
assert.equal(seen.at(-1).url, "https://southafricanorth.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=sw-KE&format=simple&profanity=raw");
assert.deepEqual([seen.at(-1).h["ocp-apim-subscription-key"], seen.at(-1).h["content-type"], seen.at(-1).redirect, seen.at(-1).body.length], ["k", "audio/wav; codecs=audio/pcm; samplerate=16000", "manual", 44 + 64000]);
answer = () => json({ RecognitionStatus: "InitialSilenceTimeout", Offset: 1, Duration: 0 });
assert.equal(await azureHear({ ...at, wav: wav(1), language: "en" }), "", "silence is no words, not an error");
await assert.rejects(azureHear({ ...at, wav: wav(1), language: "auto" }), { kind: "language", message: /has to know the language/ });
await assert.rejects(azureHear({ ...at, wav: wav(1), language: "rw" }), { kind: "language", message: /Kinyarwanda/ });
await assert.rejects(azureHear({ ...at, wav: Buffer.from("not a wav file at all, sorry"), language: "en" }), { kind: "audio" });
ok("listening: address, headers, silence, and languages Azure can't do");

const long = wav(130, [50, 101.5]), cut = parts(new Uint8Array(long.buffer, long.byteOffset + 44, long.length - 44), 16000);
assert.deepEqual(cut.map((p) => Math.round(p.length / 3200) / 10), [50.2, 51.5, 28.3].map((x, i) => (Math.abs(x - Math.round(cut[i].length / 3200) / 10) < 0.4 ? Math.round(cut[i].length / 3200) / 10 : x)), "cut in the pauses");
assert.equal(cut.reduce((n, p) => n + p.length, 0), long.length - 44, "nothing is lost");
let n = 0;
answer = () => json({ RecognitionStatus: "Success", DisplayText: `part ${++n}.` });
const before = seen.length;
assert.equal(await azureHear({ ...at, wav: long, language: "en" }), "part 1. part 2. part 3.");
assert.ok(seen.slice(before).every((s) => s.body.length <= 44 + 55 * 32000), "never more than Azure takes at once");
ok("a recording of over a minute is cut in the pauses and joined again");

answer = () => new Response(new Uint8Array([1, 2, 3, 4]));
assert.equal((await azureSay({ ...at, text: "Tom & <Jerry>\u0007", voice: "sw-KE-ZuriNeural" })).length, 4);
assert.equal(seen.at(-1).body, "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='sw-KE'><voice name='sw-KE-ZuriNeural'>Tom &#38; &#60;Jerry&#62;</voice></speak>");
assert.deepEqual([seen.at(-1).url, seen.at(-1).h["x-microsoft-outputformat"]], ["https://southafricanorth.tts.speech.microsoft.com/cognitiveservices/v1", "raw-24khz-16bit-mono-pcm"]);
await assert.rejects(azureSay({ ...at, text: "x", voice: "x'/><audio src='http://evil'/>" }), { kind: "voice" });
answer = () => new Response(new Uint8Array(0));
await assert.rejects(azureSay({ ...at, text: "x" }), { message: /no sound/ });
answer = () => json([{ ShortName: "sw-KE-ZuriNeural", DisplayName: "Zuri", Locale: "sw-KE", Gender: "Female" }]);
assert.deepEqual(await azureVoices(at), [{ id: "sw-KE-ZuriNeural", name: "Zuri", locale: "sw-KE", gender: "Female" }]);
assert.ok(AZURE_VOICES.every((v) => /^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(v.id)));
ok("talking: the text can't break out of the request, and a voice that stays silent says so");

answer = () => json({ value: [{ detectedLanguage: { language: "en", score: 1 }, translations: [{ language: "rw", text: "Muraho", sourceCharacters: 5 }] }] });
assert.deepEqual(await azureTranslate({ key: "k", text: "Hello", to: "rw" }), { text: "Muraho", from: "en" });
assert.deepEqual([JSON.parse(seen.at(-1).body), "ocp-apim-subscription-region" in seen.at(-1).h], [{ inputs: [{ text: "Hello", targets: [{ language: "rw" }] }] }, false]);
await azureTranslate({ ...at, text: "Habari", from: "sw", to: "en" });
assert.deepEqual([JSON.parse(seen.at(-1).body).inputs[0].language, seen.at(-1).h["ocp-apim-subscription-region"]], ["sw", "southafricanorth"]);
await assert.rejects(azureTranslate({ key: "k", text: "x", to: "Kinyarwanda" }), { kind: "language", message: /rw/ });
ok("translating, Kinyarwanda included");

for (const [status, code, kind] of [[401, 401000, "key"], [403, 403001, "busy"], [429, 429001, "busy"], [400, 400036, "language"], [503, 0, "busy"], [307, 0, "other"]]) {
  answer = () => json({ error: { code: String(code), message: "said" } }, status);
  await assert.rejects(azureTranslate({ key: "secret-key", text: "x", to: "rw" }), (e) => e.kind === kind && e.status === status && !e.message.includes("secret-key"), `${status}`);
}
ok("each refusal says what to do, and never repeats the key");

// ---------- Dictation in the browser ----------
const keys = new Map(), settings = {};
const account = { getProviderKey: (id) => keys.get(id) ?? null, setProviderKey: (id, k) => keys.set(id, k), clearProviderKey: (id) => keys.delete(id) };
const providers = new AiProviders({ account, settings, saveSettings: () => {} });
const KEY = "speech-key-1234567";
answer = () => json([{ ShortName: "en-US-AvaMultilingualNeural" }]);
let asked = seen.length;
await assert.rejects(providers.connectSpeech({ region: "westeurope" }), /Paste the key/);
await assert.rejects(providers.connectSpeech({ key: "\u2022".repeat(32), region: "westeurope" }), /doesn't look like an Azure Speech key/, "copied from a field that shows dots");
await assert.rejects(providers.connectSpeech({ key: KEY, region: "" }), { kind: "region" });
await assert.rejects(providers.connectSpeech({ key: KEY, region: "0123456789abcdef0123456789abcdef" }), { kind: "region" });
assert.equal(seen.length, asked, "nothing is asked before both are right");
answer = () => json({ error: { code: "401000" } }, 401);
await assert.rejects(providers.connectSpeech({ key: KEY, region: "westeurope" }), (e) => e.kind === "key" && !e.message.includes(KEY));
assert.equal(keys.size, 0, "a refused key isn't kept");
answer = () => json([{ ShortName: "en-US-AvaMultilingualNeural" }]);
assert.deepEqual(await providers.connectSpeech({ key: ` ${KEY} `, region: "South Africa North" }), { region: "southafricanorth", note: null });
assert.deepEqual([seen.at(-1).url, seen.at(-1).h["ocp-apim-subscription-key"]], ["https://southafricanorth.tts.speech.microsoft.com/cognitiveservices/voices/list", KEY], "the check uses none of the free amount");
assert.deepEqual([...keys], [["azure-speech", KEY]]);
answer = () => json({}, 429);
assert.match((await providers.connectSpeech({ region: "westeurope" })).note, /couldn't be tested/, "busy: saved, and said");
assert.ok(!JSON.stringify([settings, providers.list()]).includes(KEY) && !providers.list().some((p) => p.id === "azure-speech"), "it isn't an AI to run on, and its key stays in the account");
ok("saving the Speech key: checked first, kept with the other keys, a refused one is not");

const prefs = { ...STT_DEFAULTS, engine: "azure", azureRegion: "southafricanorth" };
const stt = createSpeechToText({ dir: path.join(os.tmpdir(), "gp-no-speech-model"), prefs: () => prefs, providers });
const pcm = new Float32Array(48000).map((_, i) => Math.sin(i / 8) / 4), heard = (o) => stt.transcribe({ pcm, sampleRate: 48000 }, o);
let running = 0, most = 0;
answer = async (n) => { most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 20)); running--; return json({ RecognitionStatus: "Success", DisplayText: `Words ${n}.` }); };
assert.equal(stt.available(), "azure");
asked = seen.length;
const both = await Promise.all([heard(), heard({ language: "sw" })]);
assert.deepEqual(both.map((r) => [r.engine, r.language, /^Words/.test(r.text)]), [["azure", "en", true], ["azure", "sw", true]]);
assert.deepEqual(seen.slice(asked).map((s) => [new URL(s.url).host, new URL(s.url).searchParams.get("language"), s.h["ocp-apim-subscription-key"], s.body.length]),
  [["southafricanorth.stt.speech.microsoft.com", "en-US", KEY, 44 + 32000], ["southafricanorth.stt.speech.microsoft.com", "sw-KE", KEY, 44 + 32000]], "16 kHz mono, in the language that was picked");
assert.equal(most, 1, "one request at a time, as the free tier wants");
// What it can't do, it says. The offline model steps in once it's there, but never for a wrong key.
answer = () => json({ error: { code: "429001" } }, 429);
await assert.rejects(heard(), { kind: "busy" });
await assert.rejects(heard({ language: "auto" }), { message: /has to know the language first: pick one/ });
answer = () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); };
await assert.rejects(heard(), { message: "Azure Speech didn't answer in time. Try again." });
let whisper = true;
Object.defineProperty(stt.local, "downloaded", { get: () => whisper });
stt.local.transcribe = async (_pcm, { language }) => ({ text: "offline words", language });
assert.deepEqual([stt.available(), (await heard()).engine, (await heard({ language: "auto" })).text], ["azure", "local", "offline words"]);
answer = () => json({ error: { code: "429001" } }, 429);
assert.equal((await heard()).text, "offline words");
answer = () => json({ error: { code: "401000" } }, 401);
await assert.rejects(heard(), { kind: "key" });
// Its place among the others: chosen, or the last cloud service when nothing else is there.
prefs.engine = "auto";
assert.equal(stt.available(), "local");
whisper = false;
const order = [stt.available()];
keys.set("gemini", "AIza-x"); order.push(stt.available());
prefs.engine = "azure"; order.push(stt.available());
prefs.engine = "local"; order.push(stt.available());
Object.assign(prefs, { engine: "azure", azureRegion: "" }); order.push(stt.available()); // a key without its region
prefs.azureRegion = "southafricanorth"; providers.removeSpeech(); order.push(stt.available());
keys.clear(); order.push(stt.available());
assert.deepEqual(order, ["azure", "gemini", "azure", null, "gemini", "gemini", null]);
await assert.rejects(heard(), { code: "no-engine", message: /Azure Speech key/ });
stt.dispose();
ok("dictation: the picked language, one request at a time, plain words when it can't, and the offline model behind it");
console.log("Azure Speech and Translator: all passed");
