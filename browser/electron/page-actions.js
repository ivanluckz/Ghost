// Page actions: navigate, zoom, bookmark, save, screenshot, reader, picture-in-picture, clear data.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import * as electronApi from "electron";
import { app, clipboard, dialog, session } from "electron";
import path from "node:path";
import fs from "node:fs";
import { S } from "./state.js";
import { resolveInput } from "./omnibox.js";
import { PARTITION, newTabUrl, reader, screenshots, send } from "./main.js";

export function navigate(action, value) {
  const wc = S.tabs.active?.wc;
  if (!wc) return;
  if (action === "go") {
    wc.loadURL(resolveInput(value).url);
    wc.focus();
  }
  if (action === "back") wc.navigationHistory.goBack();
  if (action === "forward") wc.navigationHistory.goForward();
  if (action === "reload") wc.reload();
  if (action === "hardReload") wc.reloadIgnoringCache();
  if (action === "stop") wc.stop();
  if (action === "home") wc.loadURL(newTabUrl());
}

export function openInternal(name, query = "") {
  const url = `ghost://${name}${query}`;
  const existing = [...S.tabs.tabs.values()].find((t) => t.wc.getURL().startsWith(`ghost://${name}`));
  if (existing) { S.tabs.activate(existing.id); existing.wc.loadURL(url); } else S.tabs.create(url);
}

export function toggleBookmark() {
  const t = S.tabs.active;
  if (!t) return;
  S.store.toggleBookmark(t.wc.getURL(), t.title);
  S.tabs.notify();
}

export async function savePage(wc = S.tabs.active?.wc) {
  if (!wc) return;
  const name = (wc.getTitle() || "page").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "page";
  const { canceled, filePath } = await dialog.showSaveDialog(S.win, {
    defaultPath: path.join(app.getPath("downloads"), `${name}.html`),
    filters: [{ name: "Webpage, complete", extensions: ["html", "htm"] }],
  });
  if (!canceled && filePath) wc.savePage(filePath, "HTMLComplete").catch(() => {});
}

export async function screenshot(wc = S.tabs.active?.wc) {
  if (!wc) return;
  const img = await wc.capturePage();
  const dir = app.getPath("downloads");
  fs.mkdirSync(dir, { recursive: true });
  const title = (wc.getTitle() || "page").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 60) || "page";
  const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, ".");
  const file = path.join(dir, `Screenshot ${stamp} ${title}.png`);
  fs.writeFileSync(file, img.toPNG());
  screenshots.add(file);
  let copied = true;
  // This Electron build (castLabs 44) has no clipboard.writeImage: the async clipboard instead (as electron/showme.js copyImage).
  try {
    if (typeof clipboard.writeImage === "function") clipboard.writeImage(img);
    else await clipboard.write([new electronApi.ClipboardItem({ "image/png": new Blob([img.toPNG()], { type: "image/png" }) })]);
  } catch (err) { copied = false; console.warn("screenshot: clipboard copy failed:", err.message); }
  send("screenshot:done", { file, name: path.basename(file), copied });
}

export function viewSource(wc = S.tabs.active?.wc) {
  const url = wc?.getURL() ?? "";
  if (/^(https?|file):/i.test(url)) S.tabs.create(`view-source:${url}`);
}

export async function clearData(what) {
  const ses = session.fromPartition(PARTITION);
  if (what === "history") { S.store.clearHistory(); S.historyIndex.clear(); }
  if (what === "cookies") await ses.clearStorageData();
  if (what === "cache") await ses.clearCache();
  if (what === "permissions") S.store.clearPermissions();
}

// Reader mode on the active tab: open the article view, or go back to the page from it.
export async function toggleReader() {
  const t = S.tabs.active;
  if (!t) return;
  const url = t.wc.getURL();
  if (url.startsWith("ghost://reader")) {
    if (t.wc.navigationHistory.canGoBack()) t.wc.navigationHistory.goBack();
    else t.wc.loadURL(reader.sourceOf(url) ?? newTabUrl());
    return;
  }
  const to = await reader.open(t.wc);
  if (to) t.wc.loadURL(to);
  else send("ui:toast", "This page doesn't have an article to show in reader mode.");
}

// Picture in picture for any video: the one under the pointer, else the page's biggest one.
// (The browser needs a user gesture for it; executeJavaScript can grant one.)
export function pictureInPicture(wc, x = -1, y = -1) {
  if (!wc || wc.isDestroyed()) return;
  wc.executeJavaScript(`(() => {
    const under = ${x} >= 0 ? document.elementsFromPoint(${x}, ${y}).find((e) => e.tagName === "VIDEO") : null;
    const v = under || [...document.querySelectorAll("video")].filter((v) => v.readyState > 0).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
    if (!v) return false;
    if (document.pictureInPictureElement === v) { document.exitPictureInPicture(); return true; }
    v.disablePictureInPicture = false;
    v.requestPictureInPicture().catch(() => {});
    return true;
  })()`, true).catch(() => {});
}
