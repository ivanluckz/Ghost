// Azure Speech (listening and talking) and Azure Translator. Unlike the chat models these have a free amount
// every month: 5 hours of listening, 500,000 characters of talking and 2 million characters of translation, on
// their own small "F0" resources, each with its own key and region.
//
// Languages: Azure listens and talks in English, French and Swahili (and many more) but not in Kinyarwanda; its
// Translator does know written Kinyarwanda ("rw").
//
// One file, no imports: this is shared/azure-speech.js, and `node scripts/check-shared.mjs --sync` copies it to
// browser/src and pc-app/src/main/voice.

/** The short codes the apps use -> the ones Azure listens in. */
const LOCALES = { en: "en-US", fr: "fr-FR", sw: "sw-KE", de: "de-DE", es: "es-ES", it: "it-IT", pt: "pt-BR", nl: "nl-NL", pl: "pl-PL", ru: "ru-RU", uk: "uk-UA", tr: "tr-TR", ar: "ar-EG", hi: "hi-IN", am: "am-ET", so: "so-SO", zu: "zu-ZA", af: "af-ZA", zh: "zh-CN", ja: "ja-JP", ko: "ko-KR" };
/** Voices worth offering first. The whole list comes from azureVoices(). */
export const AZURE_VOICES = [
  { id: "en-US-AvaMultilingualNeural", name: "Ava", language: "English" }, { id: "en-US-AndrewMultilingualNeural", name: "Andrew", language: "English" },
  { id: "en-ZA-LeahNeural", name: "Leah", language: "English (South Africa)" }, { id: "en-KE-AsiliaNeural", name: "Asilia", language: "English (Kenya)" },
  { id: "fr-FR-DeniseNeural", name: "Denise", language: "French" }, { id: "fr-FR-RemyMultilingualNeural", name: "Rémy", language: "French" },
  { id: "sw-KE-ZuriNeural", name: "Zuri", language: "Swahili (Kenya)" }, { id: "sw-TZ-DaudiNeural", name: "Daudi", language: "Swahili (Tanzania)" },
];

const fail = (kind, text, more) => Object.assign(new Error(text), { kind, friendly: text, ...more });

/** "South Africa North" or "southafricanorth" -> the name in Azure's addresses. It becomes part of a host name, so nothing else gets through. */
export function azureRegion(typed) {
  const r = String(typed ?? "").toLowerCase().replace(/[\s_-]+/g, "");
  if (!/^[a-z]{4,24}[0-9]?$/.test(r)) throw fail("region", "Enter the resource's region, like southafricanorth or westeurope.");
  return r;
}

async function call(service, url, init, signal) {
  let r;
  try { r = await fetch(url, { ...init, redirect: "manual", signal }); } catch (err) { // a redirect would take the key along
    if (signal.aborted || err?.name === "AbortError" || err?.name === "TimeoutError") throw err;
    throw fail("network", `Couldn't reach ${service}. Check the region, and that you're online.`, { cause: err });
  }
  if (r.ok) return r;
  const j = await r.json().catch(() => ({})), code = Number(j?.error?.code), said = String(j?.error?.message ?? "").slice(0, 200);
  const more = { status: r.status };
  if (r.status === 429 || code === 403001) throw fail("busy", `${service} says that's enough for now: this month's free amount may be used up, or the requests came too fast.`, more);
  if (r.status === 401 || r.status === 403) throw fail("key", `${service} didn't accept the key. The key and the region must belong to the same resource.`, more);
  if (r.status === 400) throw fail("language", `${service} couldn't use that: it may not know this language or voice.${said ? ` (${said})` : ""}`, more);
  throw fail(r.status >= 500 ? "busy" : "other", r.status >= 500 ? `${service} is busy right now. Try again in a minute.` : `${service} error ${r.status}${said ? `: ${said}` : ""}`, more);
}
const within = (signal, ms) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms));

// ---------- Listening ----------

/** The samples of a 16-bit mono WAV file. */
function samples(wav) {
  const b = new Uint8Array(wav.buffer ?? wav, wav.byteOffset ?? 0, wav.byteLength), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 12, rate = 16000;
  while (at + 8 <= b.length) {
    const id = String.fromCharCode(...b.subarray(at, at + 4)), size = v.getUint32(at + 4, true);
    if (id === "fmt ") { rate = v.getUint32(at + 12, true); if (v.getUint16(at + 10, true) !== 1 || v.getUint16(at + 22, true) !== 16) break; }
    // A recorder that was stopped may never have filled in the size: then it is everything that follows.
    if (id === "data") return { rate, pcm: b.subarray(at + 8, Math.min(b.length, at + 8 + (size || Infinity)) & ~1) };
    at += 8 + size + (size & 1);
  }
  throw fail("audio", "That recording isn't 16-bit mono WAV.");
}
function wavOf(pcm, rate) {
  const out = new Uint8Array(44 + pcm.length), v = new DataView(out.buffer);
  const text = (at, s) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  text(0, "RIFF"); v.setUint32(4, 36 + pcm.length, true); text(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, "data"); v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}
/** Azure takes a minute at a time: cut longer recordings at the quietest spot of each part's last seconds. */
export function parts(pcm, rate, most = 55, look = 8) {
  const out = [], step = Math.round(rate / 50) * 2; // 20 ms
  let from = 0;
  while (pcm.length - from > most * rate * 2) {
    const end = from + most * rate * 2, v = new DataView(pcm.buffer, pcm.byteOffset);
    let best = end, calm = Infinity;
    for (let at = end - look * rate * 2; at + step <= end; at += step) {
      let loud = 0;
      for (let i = at; i < at + step; i += 8) loud += Math.abs(v.getInt16(i, true));
      if (loud <= calm) { calm = loud; best = at + step / 2 - ((step / 2) % 2); }
    }
    out.push(pcm.subarray(from, best));
    from = best;
  }
  out.push(pcm.subarray(from));
  return out;
}

/** A 16-bit mono WAV -> the words in it ("" when nobody spoke). language: a short code (en, fr, sw…) or a locale; Azure can't guess it. */
export async function azureHear({ region, key, wav, language, signal }) {
  const locale = LOCALES[language] ?? (/^[a-z]{2,3}-[A-Z]{2}$/.test(language ?? "") ? language : null);
  if (!locale) throw fail("language", language === "rw" ? "Azure Speech doesn't understand Kinyarwanda." : "Azure Speech has to know the language first: pick one in the voice settings.");
  const host = `${azureRegion(region)}.stt.speech.microsoft.com`, { rate, pcm } = samples(wav), said = [];
  for (const part of parts(pcm, rate)) { // one after the other: the free tier takes one request at a time
    const r = await call("Azure Speech", `https://${host}/speech/recognition/conversation/cognitiveservices/v1?language=${locale}&format=simple&profanity=raw`, {
      method: "POST", body: wavOf(part, rate),
      headers: { "ocp-apim-subscription-key": key, "content-type": `audio/wav; codecs=audio/pcm; samplerate=${rate}`, accept: "application/json" },
    }, within(signal, 60_000));
    const j = await r.json();
    if (j.RecognitionStatus === "Success") said.push(String(j.DisplayText ?? "").trim());
    else if (!["NoMatch", "InitialSilenceTimeout", "BabbleTimeout", "EndOfDictation"].includes(j.RecognitionStatus)) throw fail("other", `Azure Speech couldn't write that down (${j.RecognitionStatus}).`);
  }
  return said.filter(Boolean).join(" ");
}

// ---------- Talking ----------

const xml = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Text -> audio bytes. format: one of Azure's names; raw 16-bit mono at 24 kHz unless given. */
export async function azureSay({ region, key, text, voice = AZURE_VOICES[0].id, format = "raw-24khz-16bit-mono-pcm", signal }) {
  if (!/^[a-z]{2,3}-[A-Z][A-Za-z-]{1,60}$/.test(voice)) throw fail("voice", "That isn't the name of an Azure voice.");
  const r = await call("Azure Speech", `https://${azureRegion(region)}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST",
    headers: { "ocp-apim-subscription-key": key, "content-type": "application/ssml+xml", "x-microsoft-outputformat": format, "user-agent": "ghost" },
    body: `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${voice.split("-").slice(0, 2).join("-")}'><voice name='${voice}'>${xml(text)}</voice></speak>`,
  }, within(signal, 60_000));
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (!bytes.length) throw fail("language", "Azure Speech sent no sound: this voice doesn't speak that language.");
  return bytes;
}

/** Every voice of the region: [{ id, name, locale, gender }]. Also the cheapest way to check a key: it uses none of the free amount. */
export async function azureVoices({ region, key, signal }) {
  const r = await call("Azure Speech", `https://${azureRegion(region)}.tts.speech.microsoft.com/cognitiveservices/voices/list`, { headers: { "ocp-apim-subscription-key": key } }, within(signal, 20_000));
  const list = await r.json().catch(() => null);
  if (!Array.isArray(list)) throw fail("other", "Azure Speech didn't send its list of voices.");
  return list.map((v) => ({ id: v.ShortName, name: v.DisplayName ?? v.LocalName ?? v.ShortName, locale: v.Locale, gender: v.Gender }));
}

// ---------- Translating ----------

// Swahili is not recognised by itself, so a guess of the language would be wrong without a word of warning.
/** Text -> { text, from }. from: a code, or null to let Azure find out (give it for Swahili). region: only when the resource isn't "Global". */
export async function azureTranslate({ key, region = "", text, from = null, to, signal }) {
  for (const c of [to, from ?? "en"]) if (!/^[a-z]{2,3}(-[A-Za-z]{2,8})?$/.test(c ?? "")) throw fail("language", `"${c}" isn't a language code. Kinyarwanda is rw, Swahili sw, French fr, English en.`);
  const r = await call("Azure Translator", "https://api.cognitive.microsofttranslator.com/translate?api-version=2026-06-06", {
    method: "POST",
    headers: { "ocp-apim-subscription-key": key, ...(region && region !== "global" ? { "ocp-apim-subscription-region": azureRegion(region) } : {}), "content-type": "application/json" },
    body: JSON.stringify({ inputs: [{ text: String(text), ...(from ? { language: from } : {}), targets: [{ language: to }] }] }),
  }, within(signal, 30_000));
  const v = (await r.json().catch(() => null))?.value?.[0], t = v?.translations?.[0]?.text;
  if (typeof t !== "string") throw fail("other", "Azure Translator sent nothing back.");
  return { text: t, from: from ?? v.detectedLanguage?.language ?? null };
}
