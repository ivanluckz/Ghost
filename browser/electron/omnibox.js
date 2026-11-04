// Address bar suggestions and navigation.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import { net, session } from "electron";
import { S } from "./state.js";
import { NEW_TAB_URL, PARTITION, omni, remoteCache, send, settings, warmed } from "./main.js";
import { accentPayload } from "./appearance.js";

// Google's suggestion endpoint, without cookies (default session, not the tabs').
export async function remoteSuggestions(q) {
  if (!settings.searchSuggestions || process.env.GP_OFFLINE || q.length < 2) return [];
  if (remoteCache.has(q)) return remoteCache.get(q);
  try {
    const res = await net.fetch(`https://suggestqueries.google.com/complete/search?client=chrome&q=${encodeURIComponent(q)}`,
      { signal: AbortSignal.timeout(1500) });
    const list = JSON.parse(await res.text())[1]?.filter((s) => typeof s === "string") ?? [];
    remoteCache.set(q, list);
    if (remoteCache.size > 200) remoteCache.delete(remoteCache.keys().next().value);
    return list;
  } catch { return []; }
}

export function buildItems(text, remote = []) {
  const typed = resolveInput(text);
  const items = [typed.isUrl
    ? { kind: "url", title: text.trim(), text: text.trim() }
    : { kind: "search", title: text.trim(), sub: "Google Search", text: text.trim() }];
  const seen = new Set([text.trim().toLowerCase()]);
  // Open tabs that match: "Switch to tab", like Chrome.
  const needle = text.trim().toLowerCase();
  for (const t of S.tabs.list()) {
    if (items.length >= 3) break;
    if (t.active || t.url.startsWith(NEW_TAB_URL) || !(t.title.toLowerCase().includes(needle) || t.url.toLowerCase().includes(needle))) continue;
    seen.add(t.url.toLowerCase());
    items.push({ kind: "tab", title: t.title, sub: "Switch to tab", text: t.url, tabId: t.id });
  }
  for (const m of S.store.matches(text, 4)) {
    const bare = m.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
    if (seen.has(m.url.toLowerCase()) || seen.has(bare.toLowerCase())) continue;
    seen.add(m.url.toLowerCase());
    items.push({ kind: m.kind, title: m.title, sub: bare, text: m.url });
  }
  for (const s of remote) {
    if (items.length >= 8) break;
    if (seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    items.push({ kind: "search", title: s, text: s });
  }
  return items;
}

export function preconnect(url) {
  let origin;
  try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) return; origin = u.origin; } catch { return; }
  if (Date.now() - (warmed.get(origin) ?? 0) < 60_000) return;
  warmed.set(origin, Date.now());
  if (warmed.size > 300) warmed.delete(warmed.keys().next().value);
  session.fromPartition(PARTITION).preconnect({ url: origin, numSockets: 1 });
}

export async function omniInput({ text, rect }) {
  clearTimeout(omni.hideTimer);
  const my = ++omni.seq;
  omni.rect = rect;
  if (!text.trim()) return omniClose();
  const show = (items) => {
    omni.items = items;
    const top = items[0];
    if (top) preconnect(top.kind === "search" ? "https://www.google.com" : /^[a-z]+:/i.test(top.text) ? top.text : `https://${top.text}`);
    const look = accentPayload();
    S.suggest.show({ rect, items, theme: settings.theme, accent: look.name, accentVars: look.vars, reduced: !!settings.reduceMotion, glass: settings.glass, typed: text.trim() });
    send("omni:items", items.map((i) => ({ text: i.text, kind: i.kind })));
  };
  show(buildItems(text));
  const remote = await remoteSuggestions(text.trim());
  if (my === omni.seq && remote.length) show(buildItems(text, remote));
}

export function omniClose() {
  omni.seq++;
  omni.items = [];
  S.suggest?.hide();
}

// What typing into the address bar means: a URL to open, or a Google search.
export function resolveInput(value) {
  const v = value.trim();
  const hasScheme = /^([a-z][\w+.-]*:\/\/|view-source:|about:|data:)/i.test(v);
  const looksLikeHost = /^(localhost|[\w-]+(\.[\w-]+)+|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(v);
  if (hasScheme) return { isUrl: true, url: v };
  if (looksLikeHost) return { isUrl: true, url: `https://${v}` };
  return { isUrl: false, url: `https://www.google.com/search?q=${encodeURIComponent(v)}` };
}
