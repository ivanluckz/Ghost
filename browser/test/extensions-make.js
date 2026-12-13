// Checks the extensions the agent writes (electron/extensions-make.js), without Electron: the
// manifest it builds, what it refuses, how an update replaces the folder, and that the Extensions
// class asks first and records it as "made".
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildExtension, describeExtension, writeExtension, versionIn, toMatchPattern, slugOf, bumpVersion, ExtensionSpecError, ALLOWED_PERMISSIONS } from "../electron/extensions-make.js";
import { Extensions } from "../electron/extensions.js";

let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`  ok  ${name}`); };
const refuses = (spec, re) => assert.throws(() => buildExtension(spec), (e) => e instanceof ExtensionSpecError && re.test(e.message));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gp-extmake-"));

check("sites become match patterns", () => {
  assert.equal(toMatchPattern("youtube.com"), "*://*.youtube.com/*");
  assert.equal(toMatchPattern("https://www.youtube.com/watch?v=1"), "*://*.youtube.com/*");
  assert.equal(toMatchPattern("https://*.example.org/app/*"), "https://*.example.org/app/*");
  assert.equal(toMatchPattern("<all_urls>"), "<all_urls>");
  assert.equal(toMatchPattern("localhost"), "*://localhost/*");
  assert.throws(() => toMatchPattern("not a site"), ExtensionSpecError);
});

check("names become folder names", () => {
  assert.equal(slugOf("Hide Shorts!"), "hide-shorts");
  assert.equal(slugOf("../../etc"), "etc");
  assert.equal(slugOf("***"), "extension");
});

check("a content-script extension", () => {
  const b = buildExtension({ name: "Hide Shorts", sites: ["youtube.com"], content_css: "ytd-reel-shelf-renderer{display:none}", content_js: "console.log(1)" });
  assert.equal(b.manifest.manifest_version, 3);
  assert.equal(b.manifest.version, "1.0.0");
  assert.deepEqual(b.manifest.content_scripts, [{ matches: ["*://*.youtube.com/*"], run_at: "document_idle", js: ["content.js"], css: ["content.css"] }]);
  assert.deepEqual(b.manifest.host_permissions, ["*://*.youtube.com/*"]);
  assert.equal(b.manifest.permissions, undefined);
  assert.deepEqual(Object.keys(b.files).sort(), ["content.css", "content.js", "manifest.json"]);
  assert.deepEqual(JSON.parse(b.files["manifest.json"]), b.manifest);
  assert.match(describeExtension(b), /runs on pages · runs on: youtube\.com$/);
});

check("a popup-only extension gets a page, its script tag and a style", () => {
  const b = buildExtension({ name: "Counter", popup_html: "<button id=\"b\">0</button>", popup_js: "b.onclick=()=>b.textContent++", permissions: ["storage"] });
  assert.deepEqual(b.manifest.action, { default_title: "Counter", default_popup: "popup.html" });
  assert.deepEqual(b.manifest.permissions, ["storage"]);
  assert.equal(b.manifest.host_permissions, undefined);
  assert.match(b.files["popup.html"], /<!doctype html>[\s\S]*<button id="b">0<\/button>[\s\S]*<script src="popup\.js"><\/script>/);
  assert.ok(b.files["popup.css"].includes("color-scheme"));
  assert.match(describeExtension(b), /toolbar popup · runs on: no sites \(popup only\) · may use: storage/);
});

check("a full popup page keeps its markup and gets the script once", () => {
  const html = "<!doctype html><html><body><p>hi</p><script src=\"popup.js\"></script></body></html>";
  const b = buildExtension({ name: "Full", popup_html: html, popup_js: "1" });
  assert.equal(b.files["popup.html"], html);
  assert.equal(b.files["popup.css"], undefined);
});

check("background code becomes a service worker", () => {
  const b = buildExtension({ name: "Bg", background_js: "chrome.runtime.onInstalled.addListener(()=>{})", sites: ["example.com"], permissions: ["webRequest"] });
  assert.deepEqual(b.manifest.background, { service_worker: "background.js" });
  assert.deepEqual(b.manifest.host_permissions, ["*://*.example.com/*"]);
});

check("what it refuses", () => {
  refuses({}, /needs a name/);
  refuses({ name: "x" }, /nothing in it/);
  refuses({ name: "x", content_js: "1" }, /which sites/);
  refuses({ name: "x", popup_html: "<script>alert(1)</script>" }, /inline <script>/);
  refuses({ name: "x", popup_html: "<script src=\"https://cdn.example/x.js\"></script>" }, /from the web/);
  refuses({ name: "x", popup_html: "<button onclick=\"go()\">go</button>" }, /inline event handler/);
  refuses({ name: "x", popup_html: "<p>", permissions: ["alarms"] }, /doesn't work in Ghost-Prime/);
  refuses({ name: "x", popup_html: "<p>", permissions: ["nativeMessaging"] }, /isn't a permission/);
  refuses({ name: "x", popup_html: "<p>", run_at: "whenever" }, /run_at/);
  refuses({ name: "x".repeat(80), popup_html: "<p>" }, /too long/);
  refuses({ name: "x", sites: ["example.com"], content_js: "x".repeat(400_001) }, /too big/);
  for (const p of ALLOWED_PERMISSIONS) buildExtension({ name: "x", popup_html: "<p>", permissions: [p] });
});

check("a host pattern given as a permission moves to the sites", () => {
  const b = buildExtension({ name: "x", background_js: "1", permissions: ["https://example.com/*", "storage"] });
  assert.deepEqual(b.manifest.permissions, ["storage"]);
  assert.deepEqual(b.manifest.host_permissions, ["https://example.com/*"]);
});

check("versions go up on an update", () => {
  assert.equal(bumpVersion("1.0.0"), "1.0.1");
  assert.equal(bumpVersion("2"), "2.0.1");
  assert.equal(bumpVersion("junk"), "1.0.0");
  assert.equal(buildExtension({ name: "x", popup_html: "<p>", previousVersion: "1.0.4" }).manifest.version, "1.0.5");
});

check("writing replaces the old folder and leaves nothing behind", () => {
  const dir = path.join(tmp, "made-x");
  writeExtension(dir, buildExtension({ name: "x", sites: ["example.com"], content_js: "1", popup_html: "<p>" }));
  assert.deepEqual(fs.readdirSync(dir).sort(), ["content.js", "manifest.json", "popup.css", "popup.html"]);
  assert.equal(versionIn(dir), "1.0.0");
  writeExtension(dir, buildExtension({ name: "x", popup_html: "<p>", previousVersion: versionIn(dir) }));
  assert.deepEqual(fs.readdirSync(dir).sort(), ["manifest.json", "popup.css", "popup.html"]);
  assert.equal(versionIn(dir), "1.0.1");
  assert.deepEqual(fs.readdirSync(tmp), ["made-x"]);
  assert.equal(versionIn(path.join(tmp, "nope")), null);
});

// The Extensions class with a stand-in for Electron's session: it only has to "load" a folder.
const fakeSession = () => {
  const loaded = new Map();
  return {
    loaded,
    loadExtension: async (dir) => {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
      const ext = { id: `id-${path.basename(dir)}`, name: manifest.name, manifest, path: dir };
      loaded.set(ext.id, ext);
      return ext;
    },
    getExtension: (id) => loaded.get(id) ?? null,
    removeExtension: (id) => loaded.delete(id),
  };
};

const settings = {}; let saves = 0;
const ses = fakeSession();
const ext = new Extensions({ ses, dir: path.join(tmp, "user"), settings, saveSettings: () => saves++ });
const asked = [];

const declined = await ext.fromAgent({ name: "Reading timer", popup_html: "<p>0:00</p>" }, { approve: async (o) => { asked.push(o); return false; } });
check("declined: nothing is written or recorded", () => {
  assert.match(declined, /declined/);
  assert.equal(asked[0].action, 'Install the extension "Reading timer"');
  assert.match(asked[0].details, /toolbar popup/);
  assert.equal(settings.extensions.length, 0);
  assert.ok(!fs.existsSync(path.join(tmp, "user", "extensions", "made-reading-timer")));
});

const first = await ext.fromAgent({ name: "Reading timer", popup_html: "<p>0:00</p>", popup_js: "1", permissions: ["storage"] }, { approve: async (o) => { asked.push(o); return true; } });
check("approved: installed, recorded as made, listed", () => {
  assert.match(first, /^Installed the extension "Reading timer" \(version 1\.0\.0\)/);
  assert.match(first, /extensions button/);
  assert.equal(settings.extensions.length, 1);
  assert.equal(settings.extensions[0].source, "made");
  assert.equal(settings.extensions[0].enabled, true);
  assert.ok(saves > 0);
  assert.deepEqual(ext.made().map((e) => [e.name, e.version, e.enabled]), [["Reading timer", "1.0.0", true]]);
  assert.equal(ext.list()[0].popup, "popup.html");
});

const second = await ext.fromAgent({ name: "Reading timer", sites: ["example.com"], content_js: "1" }, { approve: async (o) => { asked.push(o); return true; } });
check("the same name updates it in place with a higher version", () => {
  assert.match(second, /^Updated the extension "Reading timer" \(version 1\.0\.1\)/);
  assert.match(second, /reload a tab/);
  assert.equal(asked.at(-1).action, 'Update the extension "Reading timer"');
  assert.equal(settings.extensions.length, 1);
  assert.deepEqual(ext.made().map((e) => e.version), ["1.0.1"]);
  assert.ok(!fs.existsSync(path.join(tmp, "user", "extensions", "made-reading-timer", "popup.html")));
});

const bad = await ext.fromAgent({ name: "Bad", popup_html: "<p>", permissions: ["alarms"] }, { approve: async () => { throw new Error("must not be asked"); } });
check("a spec it can't build is explained to the agent, and the user isn't asked", () => {
  assert.match(bad, /^Can't make that extension: "alarms" doesn't work/);
  assert.equal(settings.extensions.length, 1);
});

check("removing a made extension deletes its folder", () => {
  ext.remove(settings.extensions[0].id);
  assert.equal(settings.extensions.length, 0);
  assert.ok(!fs.existsSync(path.join(tmp, "user", "extensions", "made-reading-timer")));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${n} checks passed`);
