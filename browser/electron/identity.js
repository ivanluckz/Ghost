import { app } from "electron";

// How the browser identifies itself to websites. Out of the box an Electron tab
// says "Electron/x" plus the app name in its user agent, reports only a
// "Chromium" brand, and sets navigator.webdriver because the agent's debugging
// port is open. Google sign-in treats that combination as an insecure embedded
// browser and refuses to log in. These helpers make every tab present the
// standard Chrome identity its engine actually is.

const CHROME_TOKENS = new Set(["Mozilla", "AppleWebKit", "Chrome", "Safari"]);

/** Call before app is ready. */
export function setupIdentity() {
  // navigator.webdriver would otherwise be true while the debugging port is open.
  app.commandLine.appendSwitch("disable-blink-features", "AutomationControlled");
  app.userAgentFallback = chromeUserAgent();
}

/** The default user agent without the "Electron/x" and app-name product tokens. */
export function chromeUserAgent() {
  return app.userAgentFallback
    .split(" ")
    .filter((t) => !/^[\w.-]+\/[\d.]+$/.test(t) || CHROME_TOKENS.has(t.split("/")[0]))
    .join(" ");
}

/** Client-hint metadata (Sec-CH-UA headers and navigator.userAgentData) that matches it. */
export function userAgentMetadata() {
  const full = process.versions.chrome;
  const major = full.split(".")[0];
  const brands = [["Chromium", major, full], ["Google Chrome", major, full], ["Not:A-Brand", "24", "24.0.0.0"]];
  const platform = { linux: "Linux", win32: "Windows", darwin: "macOS" }[process.platform] ?? "Linux";
  return {
    brands: brands.map(([brand, version]) => ({ brand, version })),
    fullVersionList: brands.map(([brand, , version]) => ({ brand, version })),
    fullVersion: full,
    platform,
    platformVersion: "",
    architecture: process.arch.startsWith("arm") ? "arm" : "x86",
    model: "",
    mobile: false,
    bitness: process.arch.endsWith("64") ? "64" : "32",
    wow64: false,
  };
}

// ---------- Google sign-in ----------
// Even with a clean Chrome identity, Google refuses sign-in from embedded
// Chromium browsers ("This browser or app may not be secure"). Google does accept
// Firefox, so on its sign-in pages only, tabs identify as current Firefox (the
// workaround other Electron browsers and mail apps use). Every other site keeps
// the Chrome identity. Enabled at the user's request.

const SIGNIN_HOSTS = new Set(["accounts.google.com", ...(process.env.GP_TEST_SIGNIN_HOST ? [process.env.GP_TEST_SIGNIN_HOST] : [])]);

export function isSignInUrl(url) {
  try { return SIGNIN_HOSTS.has(new URL(url).hostname); } catch { return false; }
}

/** A current Firefox user agent; the version tracks Firefox's 4-week release train. */
export function firefoxUserAgent() {
  const version = 140 + Math.max(0, Math.floor((Date.now() - Date.UTC(2025, 5, 24)) / (28 * 86400000)));
  const platform = { win32: "Windows NT 10.0; Win64; x64", darwin: "Macintosh; Intel Mac OS X 10.15" }[process.platform] ?? "X11; Linux x86_64";
  return `Mozilla/5.0 (${platform}; rv:${version}.0) Gecko/20100101 Firefox/${version}.0`;
}

/** Rewrites request headers for sign-in pages so the server sees Firefox too. */
export function setupSignInIdentity(ses) {
  const urls = [...SIGNIN_HOSTS].flatMap((h) => [`https://${h}/*`, `http://${h}/*`]);
  ses.webRequest.onBeforeSendHeaders({ urls }, (details, callback) => {
    const headers = { ...details.requestHeaders, "User-Agent": firefoxUserAgent() };
    for (const k of Object.keys(headers)) if (/^sec-ch-ua/i.test(k)) delete headers[k]; // Firefox sends no client hints
    callback({ requestHeaders: headers });
  });
}

/**
 * Registers the Firefox shim on a tab once, before it loads anything. The script
 * itself checks the frame's host, so it only acts on sign-in pages (including
 * sign-in frames embedded in other pages) and there is no race with navigation.
 */
export async function installSignInShim(wc) {
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("Page.enable");
    await wc.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: FIREFOX_SHIM });
  } catch {
    // Another debugger owns this tab.
  }
}

/**
 * Applies an identity to one tab: "chrome" everywhere, "firefox" on sign-in
 * pages. Call before the tab loads, and when a navigation crosses into or out of
 * a sign-in page.
 */
// The user agent alone isn't enough: Google's sign-in scripts can still see
// Chromium-only properties that contradict a Firefox user agent. This runs
// before the page's own code, on sign-in pages only, so they match Firefox.
const FIREFOX_SHIM = `(() => {
  if (!${JSON.stringify([...SIGNIN_HOSTS])}.includes(location.hostname)) return;
  const nav = Navigator.prototype;
  const define = (name, value) => { try { Object.defineProperty(nav, name, { get: () => value, configurable: true, enumerable: true }); } catch {} };
  define("vendor", "");
  define("productSub", "20100101");
  define("oscpu", ${JSON.stringify(process.platform === "win32" ? "Windows NT 10.0; Win64; x64" : process.platform === "darwin" ? "Intel Mac OS X 10.15" : "Linux x86_64")});
  define("buildID", "20181001000000");
  try { delete nav.userAgentData; } catch {}
  try { delete window.chrome; } catch {}
})();`;

export function applyIdentity(wc, mode = "chrome") {
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    wc.debugger.sendCommand("Emulation.setUserAgentOverride", mode === "firefox"
      ? { userAgent: firefoxUserAgent(), platform: process.platform === "linux" ? "Linux x86_64" : "" }
      : { userAgent: chromeUserAgent(), userAgentMetadata: userAgentMetadata() }).catch(() => {});
  } catch {
    // Another debugger owns this tab; the session-level user agent still applies.
  }
}
