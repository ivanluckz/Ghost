// Site permission prompts (camera, location...) and the UI permission answers.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import { pathToFileURL } from "node:url";
import path from "node:path";
import { S } from "./state.js";
import { ASKABLE, AUTO_ALLOW, ROOT, originOf, permRequests, send } from "./main.js";

export function permissionKeys(permission, details) {
  if (permission === "media") {
    const types = details.mediaTypes?.length ? details.mediaTypes : ["video", "audio"];
    return types.map((t) => `media:${t}`);
  }
  // External apps: one decision per scheme, so allowing mailto: doesn't allow every other app.
  if (permission === "openExternal") {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(details?.externalURL ?? "")?.[1]?.toLowerCase();
    return [scheme ? `openExternal:${scheme}` : "openExternal"];
  }
  return [permission];
}

export function permissionLabel(permission, details) {
  if (permission === "media") {
    const t = details.mediaTypes ?? [];
    return t.includes("video") && t.includes("audio") ? "use your camera and microphone" : t.includes("video") ? "use your camera" : "use your microphone";
  }
  return ASKABLE[permission];
}

export function setupPermissions(ses) {
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (AUTO_ALLOW.has(permission)) return callback(true);
    const label = permissionLabel(permission, details);
    if (!label) return callback(false); // device APIs and unknown requests
    const origin = originOf(details.requestingUrl || wc.getURL());
    const keys = permissionKeys(permission, details);
    // Saved before external-app links were kept per scheme: a site the user blocked stays blocked.
    if (permission === "openExternal" && S.store.permission(origin, "openExternal") === "block") return callback(false);
    const decisions = keys.map((k) => S.store.permission(origin, k));
    if (decisions.every((d) => d === "allow")) return callback(true);
    if (decisions.some((d) => d === "block")) return callback(false);
    const id = `p${++S.permSeq}`;
    permRequests.set(id, { callback, keys, origin, wc });
    const site = origin.replace(/^https?:\/\//, "");
    send("permission:ask", { id, site, label: permission === "openExternal" && details.externalURL ? `open ${details.externalURL.split(":")[0]}: links in another app` : label });
    wc.once("destroyed", () => answerPermission(id, null));
    wc.once("did-navigate", () => answerPermission(id, null));
  });
  ses.setPermissionCheckHandler((wc, permission, origin, details) => {
    if (AUTO_ALLOW.has(permission)) return true;
    const key = permission === "media" ? `media:${details.mediaType}` : permission;
    return S.store.permission(originOf(origin), key) === "allow";
  });
}

export function answerPermission(id, allow) {
  const req = permRequests.get(id);
  if (!req) return;
  permRequests.delete(id);
  if (allow !== null) for (const k of req.keys) S.store.setPermission(req.origin, k, allow ? "allow" : "block");
  req.callback(!!allow);
  send("permission:done", id);
}

// The app's own pages (UI, suggestions, mini-map) run in the default session; tabs
// have their own (setupPermissions). Only the main UI may use the microphone (voice
// prompts), audio only; other requests keep working for our own pages alone.
export function setupUiPermissions(ses) {
  const uiDir = pathToFileURL(path.join(ROOT, "ui")).href;
  const ours = (url) => typeof url === "string" && url.startsWith(`${uiDir}/`);
  const isMainUi = (wc) => !!S.win && !S.win.isDestroyed() && wc === S.win.webContents;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission === "media") return callback(isMainUi(wc) && (details.mediaTypes ?? []).every((t) => t === "audio"));
    callback(ours(details.requestingUrl || wc?.getURL()));
  });
  ses.setPermissionCheckHandler((wc, permission, origin, details) => {
    if (permission === "media") return isMainUi(wc) && details.mediaType !== "video";
    return ours(details.requestingUrl || wc?.getURL() || origin);
  });
}
