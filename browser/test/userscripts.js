// Unit tests for userscripts (electron/userscripts.js), no Electron needed: the // ==UserScript==
// header, Chrome match patterns, @include / @exclude globs and regexes, @run-at defaults, grants,
// the @connect check GM_xmlhttpRequest uses, version comparison, and the store (install, update,
// remove, on/off, forUrl, GM values and their limits).
//   node test/userscripts.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseMeta, matchPattern, globMatch, matches, grantedApis, pageWorld, unsupportedGrants, connectAllowed, compareVersions, UserScripts, LIMITS, TEMPLATE } from "../electron/userscripts.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };

const SCRIPT = (extra = "", name = "Demo") => `// ==UserScript==
// @name         ${name}
// @name:fr      Démo
// @namespace    https://example.org/
// @version      1.2.3
// @description  Does a thing
// @author       Someone
// @icon         https://example.org/i.png
// @match        https://*.example.com/*
// @match        http://127.0.0.1/app/*
// @include      /^https:\\/\\/news\\.site\\.(com|org)\\/.*$/
// @include      https://www.google.tld/search*
// @exclude      https://*.example.com/private*
// @exclude-match https://ads.example.com/*
// @grant        GM_getValue
// @grant        GM.setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_doesNotExist
// @connect      api.example.net
// @connect      self
// @require      https://cdn.example.org/lib.js
// @require      https://cdn.example.org/other.js
// @noframes
// @updateURL    https://example.org/demo.meta.js
// @downloadURL  https://example.org/demo.user.js
${extra}// ==/UserScript==

console.log("hi");
`;

// ---------- The header ----------
const m = parseMeta(SCRIPT());
check("name, namespace, version, description, author, icon", m.name === "Demo" && m.namespace === "https://example.org/" && m.version === "1.2.3" && m.description === "Does a thing" && m.author === "Someone" && m.icon === "https://example.org/i.png", JSON.stringify(m));
check("a localised @name:fr doesn't replace @name", m.name === "Demo");
check("@match and @include collect every line", m.match.length === 2 && m.include.length === 2, JSON.stringify([m.match, m.include]));
check("@exclude and @exclude-match", m.exclude[0] === "https://*.example.com/private*" && m.excludeMatch[0] === "https://ads.example.com/*");
check("@grant, @connect and @require collect every line", m.grant.length === 4 && m.connect.join() === "api.example.net,self" && m.require.length === 2);
check("@noframes, @updateURL, @downloadURL", m.noframes && m.updateURL.endsWith(".meta.js") && m.downloadURL.endsWith(".user.js"));
check("@run-at defaults to document-idle", m.runAt === "document-idle");
check("@run-at document-start is kept", parseMeta(SCRIPT("// @run-at document-start\n")).runAt === "document-start");
check("@run-at document-end is kept", parseMeta(SCRIPT("// @run-at   document-end\n")).runAt === "document-end");
check("an unknown @run-at falls back to document-idle", parseMeta(SCRIPT("// @run-at context-menu\n")).runAt === "document-idle");
check("CRLF line endings parse", parseMeta(SCRIPT().replace(/\n/g, "\r\n"))?.match.length === 2);
check("no header: null", parseMeta("console.log(1)") === null && parseMeta("// ==UserScript==\n// @name x\n") === null);
check("the raw header is kept for GM_info.scriptMetaStr", m.raw.startsWith("// ==UserScript==") && m.raw.trim().endsWith("// ==/UserScript=="));
check("the template is a valid script", parseMeta(TEMPLATE)?.name === "New script" && pageWorld(parseMeta(TEMPLATE)));

// ---------- Match patterns ----------
check("<all_urls> covers http, https and file", matchPattern("<all_urls>", "https://a.com/") && matchPattern("<all_urls>", "file:///C:/x.html") && !matchPattern("<all_urls>", "ftp://a.com/"));
check("*:// is http and https only", matchPattern("*://a.com/*", "http://a.com/x") && matchPattern("*://a.com/*", "https://a.com/x") && !matchPattern("*://a.com/*", "file:///a.com/x"));
check("*.host covers the host and its subdomains", matchPattern("https://*.example.com/*", "https://example.com/") && matchPattern("https://*.example.com/*", "https://a.b.example.com/x") && !matchPattern("https://*.example.com/*", "https://badexample.com/"));
check("the scheme must match", !matchPattern("https://a.com/*", "http://a.com/"));
check("the path is a glob over path and query", matchPattern("https://a.com/foo*", "https://a.com/foobar?x=1") && !matchPattern("https://a.com/foo", "https://a.com/foobar") && matchPattern("https://a.com/s?q=*", "https://a.com/s?q=cats"));
check("no port in the pattern matches any port", matchPattern("http://127.0.0.1/*", "http://127.0.0.1:5173/x"));
check("a port in the pattern must match", matchPattern("http://h.com:8080/*", "http://h.com:8080/") && !matchPattern("http://h.com:8080/*", "http://h.com:9090/"));
check("file:/// patterns", matchPattern("file:///*", "file:///C:/Users/x.html") && !matchPattern("file:///*", "https://a.com/"));
check("nonsense patterns match nothing", !matchPattern("not a pattern", "https://a.com/") && !matchPattern("https://a*b.com/*", "https://axb.com/"));

// ---------- @include / @exclude ----------
check("a glob with * spans the whole address", globMatch("https://www.site.com/*", "https://www.site.com/a/b?c") && !globMatch("https://www.site.com/*", "https://evil.com/https://www.site.com/"));
check("globs ignore case", globMatch("https://SITE.com/*", "https://site.com/x"));
check(".tld is any top-level domain", globMatch("https://www.google.tld/search*", "https://www.google.co.uk/search?q=x") && globMatch("https://www.google.tld/search*", "https://www.google.de/search") && !globMatch("https://www.google.tld/search*", "https://www.google.evil.example/search"));
check("@include * matches everything", globMatch("*", "https://anything.org/"));
check("/regex/ includes", globMatch("/^https:\\/\\/news\\.site\\.(com|org)\\/.*$/", "https://news.site.org/a") && !globMatch("/^https:\\/\\/news\\.site\\.(com|org)\\/.*$/", "https://news.site.net/a"));
check("/regex/i flags", globMatch("/EXAMPLE/i", "https://example.com/"));
check("a broken regex matches nothing", !globMatch("/([/", "https://a.com/"));

// ---------- Whether a script runs ----------
check("runs where @match says", matches(m, "https://www.example.com/page"));
check("runs where a regex @include says", matches(m, "https://news.site.com/today"));
check("runs where a .tld @include says", matches(m, "https://www.google.fr/search?q=1"));
check("@exclude wins over @match", !matches(m, "https://www.example.com/private/x"));
check("@exclude-match wins over @match", !matches(m, "https://ads.example.com/banner"));
check("doesn't run elsewhere", !matches(m, "https://other.org/"));
check("only http(s) and file pages", !matches(parseMeta(SCRIPT("// @include *\n")), "ghost://settings") && !matches(parseMeta(SCRIPT("// @include *\n")), "chrome://gpu") && matches(parseMeta(SCRIPT("// @include *\n")), "file:///C:/a.html"));
check("no @match or @include: runs nowhere", !matches(parseMeta("// ==UserScript==\n// @name x\n// ==/UserScript==\n"), "https://a.com/"));

// ---------- Grants ----------
check("granted GM functions, from GM_x and GM.x names", grantedApis(m).join() === "getValue,setValue,xmlhttpRequest", grantedApis(m).join());
check("a GM script runs in the sandbox", !pageWorld(m));
check("@grant none runs in the page", pageWorld(parseMeta("// ==UserScript==\n// @name x\n// @grant none\n// ==/UserScript==")));
check("no @grant runs in the page", pageWorld(parseMeta("// ==UserScript==\n// @name x\n// ==/UserScript==")));
check("grants this browser doesn't have are listed", unsupportedGrants(m).join() === "GM_doesNotExist");

// ---------- @connect ----------
const page = "https://www.example.com/page";
check("the page's own host is always allowed", connectAllowed(m, page, "https://www.example.com/api"));
check("a @connect domain is allowed, with its subdomains", connectAllowed(m, page, "https://api.example.net/x") && connectAllowed(m, page, "https://v2.api.example.net/x"));
check("other hosts are refused", !connectAllowed(m, page, "https://evil.com/") && !connectAllowed(m, page, "https://notapi.example.net/"));
check("a lookalike suffix isn't a subdomain", !connectAllowed(m, page, "https://evilapi.example.net/"));
check("no @connect: only the page's host", !connectAllowed(parseMeta(SCRIPT().replace(/\/\/ @connect.*\n/g, "")), page, "https://api.example.net/") && connectAllowed(parseMeta(SCRIPT().replace(/\/\/ @connect.*\n/g, "")), page, "https://www.example.com/x"));
check("@connect * allows any host", connectAllowed(parseMeta(SCRIPT("// @connect *\n")), page, "https://anything.io/"));
check("only http(s) targets", !connectAllowed(parseMeta(SCRIPT("// @connect *\n")), page, "file:///C:/secret.txt") && !connectAllowed(m, page, "javascript:alert(1)"));
check("a bad address is refused", !connectAllowed(m, page, "not a url"));

// ---------- Versions ----------
check("1.2.10 is newer than 1.2.9", compareVersions("1.2.10", "1.2.9") === 1 && compareVersions("1.2.9", "1.2.10") === -1);
check("1.0 equals 1.0.0", compareVersions("1.0", "1.0.0") === 0);
check("2 is newer than 1.9.9", compareVersions("2", "1.9.9") === 1);
check("1.0 is newer than 1.0beta, and 1.0b2 than 1.0b1", compareVersions("1.0", "1.0beta") === 1 && compareVersions("1.0b2", "1.0b1") === 1);
check("a missing version is oldest", compareVersions("0.1", "") === 1 && compareVersions("", "") === 0);

// ---------- The store ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-userscripts-"));
try {
  const store = new UserScripts(dir);
  check("starts empty", store.list().length === 0);
  check("a file without a header is refused", throws(() => store.install("alert(1)"), /UserScript/));
  check("code over the limit is refused", throws(() => store.install(SCRIPT() + "x".repeat(LIMITS.code)), /too big/));
  const s = store.install(SCRIPT(), { source: "https://example.org/demo.user.js", requires: [{ url: "https://cdn.example.org/lib.js", code: "var lib = 1;" }] });
  check("install saves the script, on", s.id && s.enabled && s.meta.name === "Demo" && s.source.endsWith("demo.user.js") && s.requires[0].code === "var lib = 1;" && s.installedAt > 0 && s.updatedAt > 0);
  check("it's written to userscripts.json", JSON.parse(fs.readFileSync(path.join(dir, "userscripts.json"), "utf8"))[0].id === s.id);
  check("forUrl finds it on a matching page", store.forUrl("https://example.com/x").map((x) => x.id).join() === s.id);
  check("forUrl skips @noframes scripts in frames", store.forUrl("https://example.com/x", { top: false }).length === 0);
  check("forUrl skips pages it doesn't match", store.forUrl("https://other.org/").length === 0);
  store.setEnabled(s.id, false);
  check("a script that's off doesn't run", store.forUrl("https://example.com/x").length === 0 && store.get(s.id).enabled === false);
  store.setEnabled(s.id, true);

  // Same name and namespace: an update, keeping its id, on/off and values.
  store.setValue(s.id, "kept", 1);
  const s2 = store.install(SCRIPT().replace("1.2.3", "1.3.0"));
  check("installing the same name and namespace updates it", s2.id === s.id && store.list().length === 1 && s2.meta.version === "1.3.0" && store.getValue(s.id, "kept") === 1);
  check("an update without new requires keeps the old ones", store.get(s.id).requires.length === 1 && store.get(s.id).source.endsWith("demo.user.js"));
  const other = store.install(SCRIPT("", "Other"));
  check("a different name is a second script", store.list().length === 2 && other.id !== s.id);
  check("same() finds the installed one", store.same(parseMeta(SCRIPT()))?.id === s.id && store.same(parseMeta(SCRIPT("", "Nope"))) === null);
  store.update(other.id, SCRIPT("// @run-at document-start\n", "Other"));
  check("update re-reads the header", store.get(other.id).meta.runAt === "document-start");
  check("update refuses code without a header", throws(() => store.update(other.id, "nope"), /UserScript/) && store.get(other.id).meta.name === "Other");
  check("too many @require bytes are refused", throws(() => store.install(SCRIPT("", "Big"), { requires: [{ url: "a", code: "x".repeat(LIMITS.requiresTotal + 1) }] }), /too big/));

  // ---------- GM values ----------
  check("setValue / getValue", store.setValue(s.id, "n", 3) && store.getValue(s.id, "n") === 3);
  check("values hold JSON", store.setValue(s.id, "obj", { a: [1, "two"] }) && JSON.stringify(store.getValue(s.id, "obj")) === '{"a":[1,"two"]}');
  check("getValue returns a copy", (() => { store.getValue(s.id, "obj").a.push(9); return store.getValue(s.id, "obj").a.length === 2; })());
  check("a missing value gives the default", store.getValue(s.id, "missing", "def") === "def");
  check("listValues", store.listValues(s.id).sort().join() === "kept,n,obj");
  check("values are per script", store.listValues(other.id).length === 0 && store.getValue(other.id, "n") === undefined);
  store.deleteValue(s.id, "n");
  check("deleteValue", store.getValue(s.id, "n") === undefined && !store.listValues(s.id).includes("n"));
  check("setting undefined deletes", store.setValue(s.id, "obj", undefined) && !store.listValues(s.id).includes("obj"));
  check("a value over the per-script limit is refused", !store.setValue(s.id, "huge", "x".repeat(LIMITS.values)) && !store.listValues(s.id).includes("huge"));
  check("values can't be set for a script that isn't installed", !store.setValue("nope", "a", 1));
  check("a function isn't JSON, so it's dropped", store.setValue(s.id, "fn", () => 1) && !store.listValues(s.id).includes("fn"));
  store.flush();
  const reopened = new UserScripts(dir);
  check("scripts and values survive a restart", reopened.list().length === 2 && reopened.getValue(s.id, "kept") === 1);

  store.remove(s.id);
  check("remove deletes the script and its values", !store.get(s.id) && store.list().length === 1 && store.listValues(s.id).length === 0
    && !(s.id in JSON.parse(fs.readFileSync(path.join(dir, "userscripts-values.json"), "utf8"))));
  check("a broken userscripts.json starts empty", (() => { fs.writeFileSync(path.join(dir, "userscripts.json"), "{oops"); return new UserScripts(dir).list().length === 0; })());
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll userscripts checks passed");
process.exit(failures ? 1 : 0);
