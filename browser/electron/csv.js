// CSV in the format Google Password Manager (passwords.google.com and Chrome)
// imports and exports: a header row of name,url,username,password,note, RFC 4180
// quoting. Plain functions with no Electron imports, so tests can run them in Node.

export const GOOGLE_COLUMNS = ["name", "url", "username", "password", "note"];

// Other managers' column names, so their exports import too (Firefox, Bitwarden,
// 1Password, Safari). Google's own names come first.
const ALIASES = {
  name: ["name", "title", "account"],
  url: ["url", "origin", "website", "login_uri", "uri"],
  username: ["username", "login_username", "user", "login", "email"],
  password: ["password", "login_password"],
  note: ["note", "notes", "comment", "comments", "extra"],
};

/** Parses CSV text into rows of strings. Handles quotes, escaped quotes, CRLF and a BOM. */
export function parseCsv(text) {
  const s = String(text ?? "").replace(/^﻿/, "");
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f !== ""));
}

/** Turns a password CSV into { url, username, password, name, note } logins. Throws if it has no url/password columns. */
export function parseLogins(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header) throw new Error("That file is empty.");
  const names = header.map((h) => h.trim().toLowerCase());
  const col = Object.fromEntries(Object.entries(ALIASES).map(([key, list]) => [key, list.map((a) => names.indexOf(a)).find((i) => i >= 0) ?? -1]));
  if (col.url < 0 || col.password < 0) throw new Error("That doesn't look like a passwords file. It needs url and password columns, like Google Password Manager's export (name,url,username,password,note).");
  const get = (r, key) => (col[key] >= 0 ? (r[col[key]] ?? "") : "");
  return rows.map((r) => ({ name: get(r, "name"), url: get(r, "url").trim(), username: get(r, "username"), password: get(r, "password"), note: get(r, "note") }));
}

const quote = (v) => {
  const s = String(v ?? "");
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Logins as a Google Password Manager CSV. */
export function toCsv(logins) {
  return [GOOGLE_COLUMNS, ...logins.map((l) => GOOGLE_COLUMNS.map((k) => l[k]))].map((r) => r.map(quote).join(",")).join("\n") + "\n";
}
