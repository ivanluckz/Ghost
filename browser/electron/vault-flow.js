// Password vault flow: save offers, answers, import and export.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import { app, dialog } from "electron";
import path from "node:path";
import fs from "node:fs";
import { S } from "./state.js";
import { hostOf, originOf, pageUrl, send, vaultOffers } from "./main.js";

export function vaultChanged() {
  for (const t of [...(S.tabs?.tabs.values() ?? []), ...(S.panels?.all() ?? [])]) t.wc.send("vault:changed");
}

export function offerSave(tab, url, username, password) {
  const origin = originOf(url);
  if (S.vault.locked || S.vault.isNever(origin)) return;
  // A password-only form (the username was on an earlier page): use the username
  // typed there, or update the site's only saved login.
  if (!username && tab.vaultUser?.origin === origin && Date.now() - tab.vaultUser.at < 10 * 60_000) username = tab.vaultUser.value;
  const exact = S.vault.forUrl(url).filter((e) => e.exact);
  if (!username && exact.length === 1) username = exact[0].username;
  const saved = S.vault.find(origin, username);
  if (saved?.password === password) return; // already in the Vault
  // One offer per tab: a newer sign-in replaces an unanswered one.
  for (const [id, o] of vaultOffers) {
    if (o.tabId !== tab.id) continue;
    if (o.username === username && o.password === password) return;
    answerVault(id, "dismiss");
  }
  const id = `v${++S.vaultSeq}`;
  vaultOffers.set(id, { tabId: tab.id, url: pageUrl(url), username, password });
  send("vault:offer", { id, site: hostOf(url), username, update: !!saved });
}

export function answerVault(id, action) {
  const o = vaultOffers.get(id);
  if (!o) return;
  vaultOffers.delete(id);
  try {
    if (action === "save") { S.vault.save({ url: o.url, username: o.username, password: o.password }); vaultChanged(); }
    if (action === "never") S.vault.addNever(originOf(o.url));
  } catch (err) { console.warn("[vault]", err.message); }
  send("vault:offer-done", id);
}

// Import and export pick a file with the system dialog (GP_TEST_VAULT_FILE stands in for it in tests).
export async function pickVaultFile(save) {
  if (process.env.GP_TEST_VAULT_FILE) return process.env.GP_TEST_VAULT_FILE;
  const filters = [{ name: "Passwords (CSV)", extensions: ["csv"] }];
  if (save) {
    const r = await dialog.showSaveDialog(S.win, { title: "Export passwords", defaultPath: path.join(app.getPath("downloads"), "Ghost-Prime Passwords.csv"), filters });
    return r.canceled ? null : r.filePath;
  }
  const r = await dialog.showOpenDialog(S.win, { title: "Import passwords", properties: ["openFile"], filters });
  return r.canceled ? null : r.filePaths[0];
}

export async function vaultImport() {
  const file = await pickVaultFile(false);
  if (!file) return null;
  if (fs.statSync(file).size > 20 * 1024 * 1024) throw new Error("That file is too big to be a passwords export.");
  const result = S.vault.importCsv(fs.readFileSync(file, "utf8"));
  vaultChanged();
  return result;
}

export async function vaultExport() {
  const file = await pickVaultFile(true);
  if (!file) return null;
  fs.writeFileSync(file, S.vault.exportCsv(), { mode: 0o600 });
  return file;
}
