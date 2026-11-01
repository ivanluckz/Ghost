// Real 3D models for "Show me": search free libraries, download a model once, keep it in a cache
// with its licence beside it.
//
// INTEGRATION (electron/showme.js already does this through findModel()):
//   import { searchModels, getModel, getModelInfo, credit } from "./model-library.js";
//   const hits = await searchModels("apollo lunar module");  // [{ id, name, source, url, license, author, attribution, thumbnail, draco? }]
//   const fileUrl = await getModel(hits[0].id);              // file:///…/models/<hash>.glb (validated, cached)
//   credit(await getModelInfo(hits[0].id))                    // "Model: Apollo Lunar Module by NASA (NASA media guidelines)"
// Optional settings (pass with configure({ settings }) or keep in the settings object you give it):
//   settings.polyPizzaKey      a free Poly Pizza API key (poly.pizza → account → API): adds Poly Pizza (CC0 / CC-BY)
//   settings.smithsonianApiKey a free api.data.gov key: checks Smithsonian licences (DEMO_KEY is used otherwise)
// Models load in sandboxed frames that have no network, so callers read the bytes (readModel) and pass
// them in. For a page that would rather fetch, there's gp-model://: add MODEL_SCHEME to the app's one
// protocol.registerSchemesAsPrivileged([...]) call (before ready) and call registerModelProtocol(session).
//
// Sources (checked October 2026, no paid key needed for any):
//   nasa        github.com/nasa/NASA-3D-Resources, ~250 GLBs (spacecraft, rovers, planets); public domain-ish
//               (NASA media usage guidelines). Listing: GitHub's git tree API, cached for a week.
//   smithsonian 3d-api.si.edu content/file/search (no key): Smithsonian 3D Digitization, mostly CC0.
//               Prefers the plain "Download3D" GLBs; the "Web3D" ones are Draco-compressed (flagged draco: true).
//   khronos     KhronosGroup/glTF-Sample-Assets (model-index.json + metadata.json licences): test models.
//   polypizza   api.poly.pizza/v1.1 (x-auth-token header): only with settings.polyPizzaKey.
//   Sketchfab is not used: its download API needs each user's OAuth login.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

export const MODEL_SCHEME = { scheme: "gp-model", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } };
export const MAX_MODEL_BYTES = 30 * 1024 * 1024;
export const MAX_CACHE_BYTES = 500 * 1024 * 1024;
const LISTING_TTL = 7 * 24 * 3600 * 1000;
const SEARCH_TIMEOUT = 12000;
// Long: Smithsonian's server can be slow (~10 KB/s at times). A caller that gives up early still
// gets the file cached for next time, since the download carries on.
const DOWNLOAD_TIMEOUT = 300000;

const DEFAULT_ENDPOINTS = {
  nasaTree: "https://api.github.com/repos/nasa/NASA-3D-Resources/git/trees/master?recursive=1",
  nasaRaw: "https://raw.githubusercontent.com/nasa/NASA-3D-Resources/master/",
  nasaPage: "https://github.com/nasa/NASA-3D-Resources/tree/master/",
  khronos: "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/",
  khronosPage: "https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/",
  smithsonian: "https://3d-api.si.edu/api/v1.0/content/file/search",
  smithsonianPage: "https://3d.si.edu/object/",
  siOpenAccess: "https://api.si.edu/openaccess/api/v1.0/search",
  polyPizza: "https://api.poly.pizza/v1.1/",
};

const cfg = { dir: null, settings: {}, endpoints: { ...DEFAULT_ENDPOINTS }, allowHttp: new Set(), maxModel: MAX_MODEL_BYTES, maxCache: MAX_CACHE_BYTES, sources: null };
const known = new Map(); // id → hit (from searches this session)
const inflight = new Map(); // id → Promise<file URL>

/** Overrides for tests or the app: { dir, settings, endpoints, allowHttpHosts: ["127.0.0.1:1234"], maxModelBytes, maxCacheBytes, sources: ["nasa", …] } */
export function configure(o = {}) {
  if (o.dir) cfg.dir = o.dir;
  if (o.settings) cfg.settings = o.settings;
  if (o.endpoints) cfg.endpoints = { ...cfg.endpoints, ...o.endpoints };
  if (o.allowHttpHosts) cfg.allowHttp = new Set(o.allowHttpHosts);
  if (o.maxModelBytes) cfg.maxModel = o.maxModelBytes;
  if (o.maxCacheBytes) cfg.maxCache = o.maxCacheBytes;
  if (o.sources !== undefined) cfg.sources = o.sources;
  if (o.reset) { known.clear(); inflight.clear(); mem.clear(); }
}

async function cacheDir() {
  if (!cfg.dir) {
    let base = process.env.GP_MODEL_DIR;
    if (!base) { const { app } = await import("electron"); base = path.join(app.getPath("userData"), "models"); }
    cfg.dir = base;
  }
  fs.mkdirSync(cfg.dir, { recursive: true });
  return cfg.dir;
}

// ---------- HTTPS only ----------
function allowed(u) {
  let url;
  try { url = new URL(u); } catch { return false; }
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && cfg.allowHttp.has(url.host);
}

/** GET with manual redirects (each hop must be https), a byte cap and a timeout. → { buf, type } */
async function get(u, { max = 8_000_000, headers = {}, timeout = SEARCH_TIMEOUT } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    let url = u;
    for (let hop = 0; hop < 6; hop++) {
      if (!allowed(url)) throw new Error(`Only https downloads are allowed (${String(url).slice(0, 80)})`);
      const r = await fetch(url, { redirect: "manual", signal: ac.signal, headers: { "user-agent": "Ghost-Prime model library", ...headers } });
      if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { url = new URL(r.headers.get("location"), url).href; continue; }
      if (!r.ok) { const e = new Error(`HTTP ${r.status} from ${new URL(url).host}`); e.status = r.status; throw e; }
      const len = Number(r.headers.get("content-length"));
      if (len && len > max) throw new Error(`Too big (${(len / 1048576).toFixed(1)} MB; the limit is ${(max / 1048576).toFixed(0)} MB)`);
      const chunks = [];
      let n = 0;
      for await (const c of r.body) {
        n += c.length;
        if (n > max) { ac.abort(); throw new Error(`Too big (over ${(max / 1048576).toFixed(0)} MB)`); }
        chunks.push(c);
      }
      return { buf: Buffer.concat(chunks.map((c) => Buffer.from(c))), type: r.headers.get("content-type") || "" };
    }
    throw new Error("Too many redirects");
  } finally { clearTimeout(timer); }
}
const getJson = async (u, o) => JSON.parse((await get(u, o)).buf.toString("utf8"));

// ---------- Validation ----------
/** A GLB (magic "glTF", version 2, consistent length, a JSON chunk) or a self-contained glTF 2 JSON. → "glb" | "gltf" | throws */
export function validateModel(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 20) throw new Error("Not a 3D model (empty or too small)");
  if (buf.readUInt32LE(0) === 0x46546c67) {
    const version = buf.readUInt32LE(4), length = buf.readUInt32LE(8);
    if (version !== 2) throw new Error(`Unsupported GLB version ${version}`);
    if (length !== buf.length) throw new Error("Broken GLB (its length doesn't match)");
    const chunkLen = buf.readUInt32LE(12), chunkType = buf.readUInt32LE(16);
    if (chunkType !== 0x4e4f534a || 20 + chunkLen > buf.length) throw new Error("Broken GLB (no JSON chunk)");
    const json = JSON.parse(buf.subarray(20, 20 + chunkLen).toString("utf8"));
    if (!String(json?.asset?.version ?? "").startsWith("2")) throw new Error("Not a glTF 2 model");
    for (const b of json.buffers ?? []) if (b.uri && !/^data:/i.test(b.uri)) throw new Error("The model needs external files");
    for (const i of json.images ?? []) if (i.uri && !/^data:/i.test(i.uri)) throw new Error("The model needs external images");
    return "glb";
  }
  let json;
  try { json = JSON.parse(buf.toString("utf8")); } catch { throw new Error("Not a 3D model (neither GLB nor glTF JSON)"); }
  if (!String(json?.asset?.version ?? "").startsWith("2")) throw new Error("Not a glTF 2 model");
  for (const b of json.buffers ?? []) if (b.uri && !/^data:/i.test(b.uri)) throw new Error("The glTF needs external files");
  for (const i of json.images ?? []) if (i.uri && !/^data:/i.test(i.uri)) throw new Error("The glTF needs external images");
  return "gltf";
}

// ---------- Matching ----------
const words = (s) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter((w) => w.length > 1).map((w) => w.replace(/(?<=..)(es|s)$/, ""));
function score(query, ...fields) {
  const q = words(query);
  if (!q.length) return 0;
  const hay = new Set(fields.flatMap(words));
  const joined = fields.join(" ").toLowerCase();
  let hit = 0;
  for (const w of q) if (hay.has(w)) hit += 1; else if (w.length > 3 && joined.includes(w)) hit += 0.6;
  return hit / q.length;
}

// Listings cached on disk (NASA's tree, Khronos's index) and in memory.
const mem = new Map();
async function listing(name, fetcher) {
  if (mem.has(name)) return mem.get(name);
  const file = path.join(await cacheDir(), `${name}.listing.json`);
  try {
    const st = fs.statSync(file);
    if (Date.now() - st.mtimeMs < LISTING_TTL) { const v = JSON.parse(fs.readFileSync(file, "utf8")); mem.set(name, v); return v; }
  } catch {}
  try {
    const v = await fetcher();
    fs.writeFileSync(file, JSON.stringify(v));
    mem.set(name, v);
    return v;
  } catch (err) {
    try { const v = JSON.parse(fs.readFileSync(file, "utf8")); mem.set(name, v); return v; } catch {} // stale beats nothing
    throw err;
  }
}

// ---------- Sources ----------
const NASA_LICENSE = "NASA media guidelines (not copyrighted)";
const SOURCES = {
  async nasa(query) {
    const E = cfg.endpoints;
    const list = await listing("nasa", async () => {
      const j = await getJson(E.nasaTree, { max: 20_000_000, timeout: 45000, headers: { accept: "application/vnd.github+json" } });
      const files = (j.tree ?? []).map((x) => ({ p: x.path, s: x.size }));
      const pngs = new Set(files.filter((f) => /\.(png|jpe?g)$/i.test(f.p)).map((f) => f.p));
      return files.filter((f) => /\.glb$/i.test(f.p) && f.s <= MAX_MODEL_BYTES).map((f) => {
        const thumb = f.p.replace(/\.glb$/i, ".png");
        return { p: f.p, s: f.s, t: pngs.has(thumb) ? thumb : null };
      });
    });
    const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
    return list.map((f) => {
      const name = path.posix.basename(f.p, path.posix.extname(f.p));
      return { s: score(query, name, path.posix.dirname(f.p).split("/").pop()), hit: {
        id: `nasa:${f.p}`, name, source: "NASA 3D Resources", url: E.nasaPage + enc(path.posix.dirname(f.p)), download: E.nasaRaw + enc(f.p),
        license: NASA_LICENSE, author: "NASA", attribution: `${name} by NASA (NASA 3D Resources)`, thumbnail: f.t ? E.nasaRaw + enc(f.t) : null, bytes: f.s } };
    });
  },

  async khronos(query) {
    const E = cfg.endpoints;
    const list = await listing("khronos", async () => (await getJson(E.khronos + "model-index.json")).filter((m) => m.variants?.["glTF-Binary"])
      .map((m) => ({ n: m.name, l: m.label, t: m.tags ?? [], f: m.variants["glTF-Binary"], sc: m.screenshot })));
    return list.map((m) => ({ s: score(query, m.l, m.n, ...m.t) * 0.9, hit: {
      id: `khronos:${m.n}`, name: m.l || m.n, source: "Khronos glTF Sample Assets", url: E.khronosPage + encodeURIComponent(m.n),
      download: `${E.khronos}${encodeURIComponent(m.n)}/glTF-Binary/${encodeURIComponent(m.f)}`, license: "", author: "", attribution: "",
      thumbnail: m.sc ? `${E.khronos}${encodeURIComponent(m.n)}/${m.sc}` : null, needsMeta: true } }));
  },

  async smithsonian(query) {
    const E = cfg.endpoints;
    const j = await getJson(`${E.smithsonian}?q=${encodeURIComponent(query)}&rows=100`);
    const pk = new Map();
    for (const r of j.rows ?? []) {
      const c = r.content ?? {};
      if (!/glb/i.test(String(c.file_type)) || !c.uri || !c.model_url) continue;
      const draco = c.draco_compressed === true || /draco/i.test(String(c.file_type));
      const q = String(c.quality ?? "").toLowerCase();
      // Plain downloads first (three.js loads them without a Draco decoder), then the web versions.
      const rank = (!draco ? 0 : 10) + (q.startsWith("low_res") ? 0 : q === "medium" ? 1 : q === "low" ? 2 : q === "thumb" ? 4 : q === "high" ? 5 : 3);
      if (c.file_size && c.file_size > cfg.maxModel) continue;
      if (q === "ar") continue;
      const prev = pk.get(c.model_url);
      if (!prev || rank < prev.rank) pk.set(c.model_url, { rank, title: r.title, uri: c.uri, draco, size: c.file_size, pkg: c.model_url });
    }
    // Only titles that match: the server's full-text search also returns loosely related records.
    return [...pk.values()].map((m) => ({ s: score(query, m.title) * (m.draco ? 0.85 : 1), hit: {
      id: `si:${m.pkg}`, name: m.title, source: "Smithsonian 3D", url: E.smithsonianPage + encodeURIComponent(m.pkg.replace(/^3d_package:/, "")), download: m.uri,
      license: "Smithsonian Open Access", author: "Smithsonian Institution", attribution: "", thumbnail: null,
      ...(m.draco ? { draco: true } : {}), ...(m.size ? { bytes: m.size } : {}), needsMeta: true } }));
  },

  async polypizza(query) {
    const key = cfg.settings?.polyPizzaKey;
    if (!key) return [];
    const E = cfg.endpoints;
    const j = await getJson(`${E.polyPizza}search/${encodeURIComponent(query)}?Limit=24`, { headers: { "x-auth-token": key } });
    return (j.results ?? j.Results ?? []).filter((m) => m && (m.Download || m.download)).map((m) => {
      const id = String(m.ID ?? m.Id ?? m.id), name = String(m.Title ?? m.title ?? "Model");
      const author = String(m.Creator?.Username ?? m.Creator?.username ?? m.creator?.username ?? "");
      const license = String(m.Licence ?? m.License ?? m.licence ?? "");
      return { s: Math.max(score(query, name, ...(m.Tags ?? []), m.Category ?? ""), 0.5) * 1.05, hit: {
        id: `polypizza:${id}`, name, source: "Poly Pizza", url: `https://poly.pizza/m/${encodeURIComponent(id)}`, download: String(m.Download ?? m.download),
        license, author, attribution: String(m.Attribution ?? (author ? `${name} by ${author}` : name)), thumbnail: m.Thumbnail ?? m.thumbnail ?? null } };
    });
  },
};

// Licences that need one more request: Khronos's metadata.json, the Smithsonian Open Access record.
async function fillMeta(hit) {
  if (!hit.needsMeta) return hit;
  const E = cfg.endpoints;
  try {
    if (hit.id.startsWith("khronos:")) {
      const m = await getJson(`${E.khronos}${encodeURIComponent(hit.id.slice(8))}/metadata.json`, { timeout: 5000 });
      const legal = m.legal ?? [];
      hit.license = [...new Set(legal.map((l) => l.license).filter(Boolean))].join(", ") || "see the Khronos repository";
      hit.author = [...new Set(legal.map((l) => l.artist || l.owner).filter(Boolean))].join(", ");
    } else if (hit.id.startsWith("si:")) {
      const uuid = hit.id.replace(/^si:(3d_package:)?/, "");
      const key = cfg.settings?.smithsonianApiKey || "DEMO_KEY";
      const j = await getJson(`${E.siOpenAccess}?q=${encodeURIComponent(`"${uuid}"`)}&rows=3&api_key=${encodeURIComponent(key)}`, { timeout: 5000 });
      const row = (j.response?.rows ?? [])[0];
      const dn = row?.content?.descriptiveNonRepeating;
      const media = (dn?.online_media?.media ?? []).find((x) => String(x.content ?? "").includes(uuid));
      const access = media?.usage?.access ?? dn?.metadata_usage?.access;
      if (access) hit.license = access === "CC0" ? "CC0" : `Smithsonian (${access})`;
      if (dn?.data_source) hit.author = dn.data_source;
    }
    hit.needsMeta = false;
  } catch { /* keep the generic licence; try again next time */ }
  if (!hit.attribution) hit.attribution = hit.author ? `${hit.name} by ${hit.author}` : hit.name;
  return hit;
}

/** Searches every source (in parallel, each with a timeout) → the best matches first, at most 12. */
export async function searchModels(query) {
  query = String(query ?? "").trim().slice(0, 120);
  if (!query) return [];
  const names = cfg.sources ?? Object.keys(SOURCES);
  const order = { polypizza: 0, nasa: 1, smithsonian: 2, khronos: 3 }; // ties: fastest, most reliable downloads first
  const lists = await Promise.allSettled(names.map((n) => Promise.race([SOURCES[n](query), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), SEARCH_TIMEOUT))])));
  const all = [];
  lists.forEach((r, i) => {
    if (r.status === "fulfilled") for (const x of r.value) { if (x.s >= 0.5) all.push({ ...x, o: order[names[i]] ?? 9 }); }
    else console.warn(`[models] ${names[i]}: ${r.reason?.message ?? r.reason}`);
  });
  all.sort((a, b) => b.s - a.s || a.o - b.o);
  const hits = all.slice(0, 12).map((x) => x.hit);
  await Promise.all(hits.slice(0, 5).map(fillMeta));
  for (const h of hits) known.set(h.id, h);
  return hits.map(publicHit);
}
const publicHit = (h) => ({ id: h.id, name: h.name, source: h.source, url: h.url, license: h.license, author: h.author,
  attribution: h.attribution || (h.author ? `${h.name} by ${h.author}` : h.name),
  thumbnail: h.thumbnail ?? null, ...(h.draco ? { draco: true } : {}), ...(h.bytes ? { bytes: h.bytes } : {}) });

// ---------- The cache ----------
const keyOf = (id) => crypto.createHash("sha256").update(String(id)).digest("hex").slice(0, 24);
async function files(id) { const d = await cacheDir(), k = keyOf(id); return { meta: path.join(d, `${k}.json`), glb: path.join(d, `${k}.glb`), gltf: path.join(d, `${k}.gltf`) }; }
function readMeta(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } }

/** What's cached for an id: { id, name, source, url, license, author, attribution, file, bytes, sha256, savedAt, usedAt } | null */
export async function getModelInfo(id) {
  const f = await files(id);
  const m = readMeta(f.meta);
  return m && fs.existsSync(m.file) ? m : null;
}

/** "Model: Argo by NASA (NASA media guidelines (not copyrighted))" */
export function credit(m) {
  if (!m) return "";
  return `Model: ${m.name}${m.author ? ` by ${m.author}` : ""}${m.license ? ` (${m.license})` : ""}`;
}

async function evict(keep) {
  const d = await cacheDir();
  const metas = fs.readdirSync(d).filter((n) => /^[0-9a-f]{24}\.json$/.test(n)).map((n) => readMeta(path.join(d, n))).filter((m) => m?.file && fs.existsSync(m.file));
  let total = metas.reduce((s, m) => s + (m.bytes || 0), 0);
  metas.sort((a, b) => (a.usedAt || 0) - (b.usedAt || 0));
  for (const m of metas) {
    if (total <= cfg.maxCache) break;
    if (m.id === keep) continue;
    try { fs.rmSync(m.file, { force: true }); fs.rmSync(path.join(d, `${keyOf(m.id)}.json`), { force: true }); total -= m.bytes || 0; } catch {}
  }
}

/** Downloads (once) and validates a model from a search → its file:// URL. Throws with a readable message. */
export function getModel(id) {
  id = String(id ?? "");
  if (inflight.has(id)) return inflight.get(id);
  const p = (async () => {
    const f = await files(id);
    const cached = readMeta(f.meta);
    if (cached?.file && fs.existsSync(cached.file)) {
      cached.usedAt = Date.now();
      try { fs.writeFileSync(f.meta, JSON.stringify(cached, null, 2)); } catch {}
      return pathToFileURL(cached.file).href;
    }
    let hit = known.get(id);
    if (!hit) hit = resolveUnknown(id);
    if (!hit) throw new Error("Unknown model: search for it first");
    await fillMeta(hit);
    const { buf } = await get(hit.download, { max: cfg.maxModel, timeout: DOWNLOAD_TIMEOUT });
    const kind = validateModel(buf);
    const file = kind === "glb" ? f.glb : f.gltf;
    const tmp = `${file}.part`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
    const meta = { id, name: hit.name, source: hit.source, url: hit.url, download: hit.download, license: hit.license, author: hit.author,
      attribution: hit.attribution, ...(hit.draco ? { draco: true } : {}), file, bytes: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"), savedAt: Date.now(), usedAt: Date.now() };
    fs.writeFileSync(f.meta, JSON.stringify(meta, null, 2));
    await evict(id);
    return pathToFileURL(file).href;
  })();
  inflight.set(id, p);
  p.finally(() => inflight.delete(id)).catch(() => {});
  return p;
}

// NASA and Khronos ids name their file, so they work without a search first.
function resolveUnknown(id) {
  const E = cfg.endpoints;
  if (id.startsWith("nasa:")) {
    const p = id.slice(5);
    if (!/\.glb$/i.test(p) || p.includes("..")) return null;
    const name = path.posix.basename(p, ".glb");
    return { id, name, source: "NASA 3D Resources", url: E.nasaPage + p.split("/").slice(0, -1).map(encodeURIComponent).join("/"),
      download: E.nasaRaw + p.split("/").map(encodeURIComponent).join("/"), license: NASA_LICENSE, author: "NASA", attribution: `${name} by NASA (NASA 3D Resources)` };
  }
  if (id.startsWith("khronos:")) {
    const n = id.slice(8);
    if (!/^[\w-]+$/.test(n)) return null;
    return { id, name: n, source: "Khronos glTF Sample Assets", url: E.khronosPage + n, download: `${E.khronos}${n}/glTF-Binary/${n}.glb`, license: "", author: "", attribution: "", needsMeta: true };
  }
  return null;
}

/** The cached bytes and licence of a model (after getModel). → { bytes: Buffer, meta } | null */
export async function readModel(id) {
  const m = await getModelInfo(id);
  return m ? { bytes: fs.readFileSync(m.file), meta: m } : null;
}

/** gp-model://m/<key>.glb for an id (after getModel); needs registerModelProtocol on the page's session. */
export async function modelUrl(id) {
  const m = await getModelInfo(id);
  return m ? `gp-model://m/${path.basename(m.file)}` : null;
}

/** Serves only cached model files on a session: gp-model://m/<24 hex>.glb|.gltf. */
export function registerModelProtocol(ses) {
  ses.protocol.handle("gp-model", async (req) => {
    const u = new URL(req.url);
    const name = u.pathname.replace(/^\//, "");
    if (u.host !== "m" || !/^[0-9a-f]{24}\.(glb|gltf)$/.test(name)) return new Response("Not found", { status: 404 });
    const file = path.join(await cacheDir(), name);
    if (!fs.existsSync(file)) return new Response("Not found", { status: 404 });
    return new Response(fs.readFileSync(file), { headers: { "content-type": name.endsWith(".glb") ? "model/gltf-binary" : "model/gltf+json", "cache-control": "no-store" } });
  });
}
