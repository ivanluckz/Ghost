// Azure Speech and Translator (src/azure-speech.js): what is asked for, how long recordings are cut, and what each
// refusal says. fetch is replaced, so there is no network and no real Azure.
import assert from "node:assert/strict";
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
console.log("Azure Speech and Translator: all passed");
