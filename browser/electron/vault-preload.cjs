// The Vault inside web pages. Runs in each tab's main frame, in an isolated world
// that the page's own scripts can't see or call. It:
//   - shows the Vault's saved logins for this site in a small menu under a
//     sign-in field when you click it, and fills the one you pick
//   - tells the main process when a form with a password is submitted, so the
//     browser can offer to save or update it
// The main process decides which logins this page may see, from the frame's real
// origin, never from anything this script sends.
const { ipcRenderer } = require("electron");

const USER_TYPES = new Set(["text", "email", "tel", ""]);
const USERISH = /user|login|email|e-mail|account|identifier|phone|signin/i;

const isPassword = (el) => el instanceof HTMLInputElement && el.type === "password";
const isText = (el) => el instanceof HTMLInputElement && USER_TYPES.has(el.getAttribute("type")?.toLowerCase() ?? "");
const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
const looksLikeUsername = (el) => isText(el)
  && (/username|email/.test(el.autocomplete) || USERISH.test(`${el.name} ${el.id} ${el.placeholder} ${el.getAttribute("aria-label") ?? ""}`));

const inputsIn = (scope) => [...scope.querySelectorAll("input")].filter((i) => (isPassword(i) || isText(i)) && !i.disabled && visible(i));

/** The username and password fields that belong with a field (either may be null). */
function pairFor(field) {
  const inputs = inputsIn(field.form ?? document);
  const pw = isPassword(field) ? field : inputs.slice(inputs.indexOf(field) + 1).find(isPassword) ?? null;
  let user = isPassword(field) ? null : field;
  if (!user && pw) {
    const before = inputs.slice(0, inputs.indexOf(pw)).filter((i) => !isPassword(i));
    user = before.findLast(looksLikeUsername) ?? before.at(-1) ?? null;
  }
  return { user, pw };
}

// ---------- Saved logins for this site ----------

let cache = null; // Promise of { theme, logins: [{ id, username, site, exact }] }
const logins = () => (cache ??= ipcRenderer.invoke("vault:logins").catch(() => null));
ipcRenderer.on("vault:changed", () => { cache = null; });

function setValue(input, value) {
  // The native setter, then input/change events, so frameworks (React, Vue…) see the change.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function fillPair(pair, creds) {
  if (pair.user && creds.username) setValue(pair.user, creds.username);
  if (pair.pw) setValue(pair.pw, creds.password);
}

async function fill(id, pair) {
  hideMenu();
  const creds = await ipcRenderer.invoke("vault:fill", id).catch(() => null);
  if (creds) fillPair(pair, creds);
}

// The right-click menu's "Fill from Vault" sends the chosen login here.
let lastField = null;
ipcRenderer.on("vault:fill", (_e, creds) => {
  const field = lastField?.isConnected ? lastField : document.querySelector('input[type="password"]');
  if (field) fillPair(pairFor(field), creds);
});

// ---------- The menu under the field ----------
// A closed shadow root, so neither the page's CSS nor its scripts can reach in.

const menu = { host: null, root: null, field: null, pair: null, items: [], sel: -1 };

const CSS = (dark) => `
  :host { all: initial; position: fixed; z-index: 2147483647; }
  .m { box-sizing: border-box; min-width: 240px; max-width: 360px; padding: 6px; border-radius: 12px;
    font: 13px/1.3 Geist, system-ui, sans-serif; color: ${dark ? "#f3eef0" : "#1a1214"};
    background: ${dark ? "rgba(18,12,14,.97)" : "rgba(255,255,255,.98)"};
    box-shadow: 0 0 0 1px ${dark ? "rgba(255,255,255,.10)" : "rgba(0,0,0,.10)"}, 0 12px 32px rgba(0,0,0,${dark ? ".55" : ".18"}); }
  .head { display: flex; align-items: center; gap: 6px; padding: 4px 8px 6px; font-size: 10.5px; font-weight: 600; letter-spacing: .1em; text-transform: uppercase;
    color: ${dark ? "rgba(243,238,240,.5)" : "rgba(26,18,20,.5)"}; }
  .head svg { width: 13px; height: 13px; fill: none; stroke: #ff1a3c; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .row { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; border-radius: 8px; cursor: pointer; }
  .row b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row small { font-size: 11.5px; color: ${dark ? "rgba(243,238,240,.5)" : "rgba(26,18,20,.5)"}; }
  .row.sel, .row:hover { background: ${dark ? "rgba(255,26,60,.16)" : "rgba(255,26,60,.10)"}; }
  .foot { margin-top: 4px; padding: 8px 10px 4px; border-top: 1px solid ${dark ? "rgba(255,255,255,.08)" : "rgba(0,0,0,.08)"};
    font-size: 12px; color: ${dark ? "rgba(243,238,240,.6)" : "rgba(26,18,20,.6)"}; cursor: pointer; }
  .foot:hover { color: #ff1a3c; }
`;
const KEY_ICON = '<svg viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"></circle><path d="M10.9 12.1L19.5 3.5M16 7l2.5 2.5M13.8 9.2l1.8 1.8"></path></svg>';

function hideMenu() {
  menu.host?.remove();
  Object.assign(menu, { host: null, root: null, field: null, pair: null, items: [], sel: -1 });
}

function placeMenu() {
  if (!menu.host) return;
  if (!menu.field.isConnected || !visible(menu.field)) return hideMenu();
  const r = menu.field.getBoundingClientRect();
  const box = menu.root.querySelector(".m");
  const h = box.offsetHeight;
  const below = r.bottom + 4 + h <= innerHeight || r.top - 4 - h < 0;
  menu.host.style.top = `${below ? r.bottom + 4 : r.top - 4 - h}px`;
  menu.host.style.left = `${Math.max(4, Math.min(r.left, innerWidth - box.offsetWidth - 4))}px`;
  box.style.minWidth = `${Math.max(240, Math.min(r.width, 360))}px`;
}

function select(i) {
  menu.sel = i;
  menu.items.forEach((row, j) => row.classList.toggle("sel", j === i));
}

function showMenu(field, { theme, logins: list }) {
  hideMenu();
  const host = document.createElement("ghost-prime-vault");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS(theme !== "day");
  const box = document.createElement("div");
  box.className = "m";
  box.setAttribute("role", "listbox");
  const head = document.createElement("div");
  head.className = "head";
  head.innerHTML = KEY_ICON;
  head.append("Vault");
  box.append(head);
  const pair = pairFor(field);
  menu.items = list.map((l) => {
    const row = document.createElement("div");
    row.className = "row";
    row.setAttribute("role", "option");
    const b = document.createElement("b");
    b.textContent = l.username || "(no username)";
    const small = document.createElement("small");
    small.textContent = l.exact ? "••••••••" : `•••••••• · saved for ${l.site}`;
    row.append(b, small);
    row.addEventListener("click", () => fill(l.id, pair));
    box.append(row);
    return row;
  });
  const foot = document.createElement("div");
  foot.className = "foot";
  foot.textContent = "Manage passwords…";
  foot.addEventListener("click", () => { hideMenu(); ipcRenderer.send("vault:open"); });
  box.append(foot);
  // Clicks in the menu must not take focus from the field.
  box.addEventListener("mousedown", (e) => e.preventDefault());
  root.append(style, box);
  document.documentElement.append(host);
  Object.assign(menu, { host, root, field, pair, sel: -1 });
  placeMenu();
}

async function maybeShow(field) {
  if (!isPassword(field) && !(isText(field) && (pairFor(field).pw || looksLikeUsername(field)))) return;
  const found = await logins();
  if (!found?.logins.length || document.activeElement !== field) return;
  showMenu(field, found);
}

function onFocus(e) {
  const field = e.target;
  if (!(field instanceof HTMLInputElement) || !(isPassword(field) || isText(field))) return;
  lastField = field;
  if (menu.field !== field) maybeShow(field);
}

function onKey(e) {
  if (!e.isTrusted || !menu.host || e.target !== menu.field) return; // a page's synthetic keydown must not fill a password
  const n = menu.items.length;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    select(menu.sel < 0 ? (e.key === "ArrowDown" ? 0 : n - 1) : (menu.sel + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
  } else if (e.key === "Enter" && menu.sel >= 0) {
    e.preventDefault();
    e.stopImmediatePropagation();
    menu.items[menu.sel].click();
  } else if (e.key === "Escape") {
    e.stopImmediatePropagation();
    hideMenu();
  }
}

// ---------- Offering to save ----------

let lastSent = { key: "", at: 0 };
function report(scope) {
  const inputs = inputsIn(scope?.querySelectorAll ? scope : document);
  const pws = inputs.filter((i) => isPassword(i) && i.value);
  if (!pws.length) {
    // A username-only step (password on the next page): remember who's signing in.
    const user = inputs.find((i) => looksLikeUsername(i) && i.value);
    if (user) ipcRenderer.send("vault:username", user.value);
    return;
  }
  // Change-password and sign-up forms: the new password is the second field
  // (current, new, confirm / new, confirm) unless the site marks it.
  const pw = pws.find((p) => /new-password/.test(p.autocomplete)) ?? (pws.length >= 2 ? pws[1] : pws[0]);
  const username = pairFor(pws[0]).user?.value ?? "";
  const key = `${username}\0${pw.value}`;
  if (key === lastSent.key && Date.now() - lastSent.at < 3000) return; // the same sign-in seen as click, Enter and submit
  lastSent = { key, at: Date.now() };
  ipcRenderer.send("vault:submitted", { username, password: pw.value });
}

const SUBMIT_TEXT = /log\s?in|sign\s?in|continue|next|submit/i;
function onClick(e) {
  // Clicking a field that's already focused reopens the menu, like Chrome.
  if (e.target instanceof HTMLInputElement && e.target === document.activeElement && menu.field !== e.target) maybeShow(e.target);
  const b = e.target.closest?.('button, input[type="submit"], input[type="image"], [role="button"]');
  if (!b) return;
  const submits = b.form && (b.type === "submit" || b.type === "image");
  if (submits || SUBMIT_TEXT.test(b.textContent || b.value || b.getAttribute("aria-label") || "")) report(b.form ?? document);
}

if (/^https?:$/.test(location.protocol)) {
  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("focusout", (e) => { if (e.target === menu.field) hideMenu(); }, true);
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) report(e.target.form ?? document);
  }, true);
  document.addEventListener("submit", (e) => report(e.target), true);
  document.addEventListener("click", onClick, true);
  addEventListener("scroll", placeMenu, true);
  addEventListener("resize", placeMenu);
}
