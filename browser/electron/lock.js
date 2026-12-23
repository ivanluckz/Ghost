// "Lock Ghost-Prime": a full-window lock screen at startup (and after idle, when the PC locks, or on
// "Lock now"), unlocked with Windows Hello or a Ghost-Prime password.
//
// Verification: Windows Hello through the WinRT UserConsentVerifier, called from a small Windows
// PowerShell script (electron/lock-hello.ps1) as a child process. It shows Windows' own dialog (face
// with an IR camera, else fingerprint or the Windows PIN), parented to the Ghost-Prime window via
// IUserConsentVerifierInterop::RequestVerificationForWindowAsync so it opens in front. Ghost-Prime
// never sees face or fingerprint data: Windows answers Verified / Canceled / DeviceNotPresent / ….
// The fallback is a Ghost-Prime password/PIN, kept only as a salted scrypt hash (electron/lock-core.js).
//
// What's locked: the lock screen is a view of its own drawn above everything in the window. At
// startup, tabs (and restored tabs) aren't created until it's unlocked (main.js asks whenUnlocked);
// on a later lock, every tab view is hidden behind it. The ghost buddy hides. Background jobs,
// schedules and watchers hold (their isPaused) unless "keep background tasks running".
//
// This is an app lock, not encryption: it stops casual use of the browser's UI; the profile on disk
// isn't encrypted by it. Forgot the password? "Reset Ghost-Prime lock" (needs Windows Hello), or close
// Ghost-Prime and delete <userData>/lock.json.
//
// Tests: GP_TEST_LOCK_VERIFIER=ok|deny|unavailable (or a list, "deny,ok": one per verification,
// the last repeats) replaces the PowerShell call. Only when set.
//
// ctx: { win, root, userData, look(), openInternal(name), theme() }
// → { locked, holdingTabs, whenUnlocked(fn), lockNow(), attach({ tabs, jobs, schedules, watchers, pump }), isPaused(),
//     page(url, o), commands(), hubControls(), on(event, fn) }   events: "lock", "unlock", "change"

import { app, ipcMain, powerMonitor, WebContentsView } from "electron";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { LockStore, greetingText, checkNewSecret, IDLE_CHOICES, GREETING_ALTERNATIVES, DEFAULT_GREETING } from "./lock-core.js";
import { internalKit as K } from "./internal.js";

// Fingerprint unlock goes through Windows Hello (this PC has a Goodix reader). It's offered only when
// Windows says Hello is Available, and only a "Verified" answer unlocks; the password always works.
// GP_LOCK_HELLO=0 makes the lock password-only.
const HELLO_ON = process.env.GP_LOCK_HELLO !== "0";

const HELLO_TEXT = {
  Off: "",
  Verified: "Verified.",
  Canceled: "Windows Hello was cancelled.",
  DeviceNotPresent: "Windows Hello isn't set up on this PC (no camera, fingerprint reader or PIN).",
  NotConfiguredForUser: "Windows Hello isn't set up for your Windows account.",
  DisabledByPolicy: "Windows Hello is turned off by a policy on this PC.",
  DeviceBusy: "Windows Hello is busy. Try again in a moment.",
  RetriesExhausted: "Too many tries. Windows Hello is locked for now.",
  Timeout: "Windows Hello didn't answer in time.",
  Error: "Couldn't reach Windows Hello.",
};
const helloText = (r) => HELLO_TEXT[r] ?? `Windows Hello said: ${r}`;

// ---------- Windows Hello ----------

function testVerifier() {
  const raw = process.env.GP_TEST_LOCK_VERIFIER;
  if (!raw) return null;
  const seq = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  let i = 0;
  const cur = () => seq[Math.min(i, seq.length - 1)];
  return {
    calls: 0,
    check: async () => ({ ok: true, result: cur() === "unavailable" ? "DeviceNotPresent" : "Available", how: "test" }),
    verify: async function () { this.calls++; const v = seq[Math.min(i++, seq.length - 1)]; return { ok: true, result: v === "ok" ? "Verified" : v === "deny" ? "Canceled" : "DeviceNotPresent", how: "test" }; },
  };
}

/** Runs electron/lock-hello.ps1 in Windows PowerShell 5.1: { ok, result, how?, error? }. Kills only its own child on timeout. */
export function runHello(root, mode, { hwnd = "0", message = "" } = {}, timeoutMs = 20_000) {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve({ ok: true, result: "DeviceNotPresent", how: "none" });
    const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(root, "electron", "lock-hello.ps1"), "-Mode", mode];
    if (mode === "verify") args.push("-Hwnd", String(hwnd), "-MessageB64", Buffer.from(String(message), "utf8").toString("base64"));
    let out = "", done = false, child;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => { try { child?.kill(); } catch {} finish({ ok: false, result: "Timeout" }); }, timeoutMs);
    try { child = spawn(ps, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); } catch (err) { return finish({ ok: false, result: "Error", error: err.message }); }
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", () => {});
    child.on("error", (err) => finish({ ok: false, result: "Error", error: err.message }));
    child.on("close", () => {
      const line = out.trim().split(/\r?\n/).pop() ?? "";
      try { finish(JSON.parse(line)); } catch { finish({ ok: false, result: "Error", error: out.slice(0, 300) }); }
    });
  });
}

// ---------- The lock ----------

export function setupLock(ctx) {
  const { win, root } = ctx;
  const store = new LockStore(ctx.userData);
  const events = new EventEmitter();
  const tester = testVerifier();
  let locked = store.config.startup && store.hasPassword; // a startup lock needs a fallback password
  let cover = false, view = null, viewReady = null, verifying = false, autoPrompt = locked, raiseTimer = null, coverTimer = null;
  let availability = HELLO_ON ? null : "Off"; // last CheckAvailabilityAsync answer ("Off": password only)
  let attached = null; // { tabs, jobs, schedules, watchers, pump }
  const pending = []; // whenUnlocked callbacks (the startup tabs)
  let holdingTabs = false;

  const hwnd = () => {
    try { const b = win.getNativeWindowHandle(); return (b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0))).toString(); } catch { return "0"; }
  };
  async function checkHello() {
    if (!HELLO_ON) return (availability = "Off");
    const r = tester ? await tester.check() : await runHello(root, "check", {}, 15_000);
    availability = r.result;
    return availability;
  }
  /** One Windows Hello prompt, in front of our window. */
  async function verifyHello(message) {
    if (!HELLO_ON) return { result: "Off" }; // never unlocks: only "Verified" does
    if (verifying) return { result: "DeviceBusy" };
    verifying = true;
    push();
    const wasTop = !win.isDestroyed() && win.isAlwaysOnTop();
    try {
      if (!win.isDestroyed()) {
        if (wasTop) win.setAlwaysOnTop(false); // the dialog can open behind an always-on-top window
        if (win.isMinimized()) win.restore();
        win.focus();
      }
      const r = tester ? await tester.verify() : await runHello(root, "verify", { hwnd: hwnd(), message }, 120_000);
      if (r.result !== "Verified" && r.result !== "Canceled") availability = r.result === "Timeout" || r.result === "DeviceBusy" ? availability : r.result;
      return r;
    } finally {
      verifying = false;
      if (wasTop && !win.isDestroyed()) win.setAlwaysOnTop(true);
      push();
    }
  }

  // ---------- The view ----------
  const bg = () => (ctx.theme?.() === "day" ? "#f3eef0" : "#050505");
  function ensureView() {
    if (view) return view;
    view = new WebContentsView({ webPreferences: { preload: path.join(root, "electron/lock-preload.cjs"), sandbox: true, contextIsolation: true } });
    view.setBackgroundColor(bg()); // opaque from the first frame, before its page has loaded
    const wc = view.webContents;
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("before-input-event", (e, input) => {
      if (input.type === "keyDown" && (input.control || input.meta) && !input.alt && input.key.toLowerCase() === "q") { e.preventDefault(); app.quit(); }
    });
    viewReady = new Promise((r) => wc.once("did-finish-load", r));
    wc.loadFile(path.join(root, "ui/lock.html"));
    return view;
  }
  const toView = (ch, data) => { if (!view) return; const wc = view.webContents; viewReady.then(() => { if (!wc.isDestroyed()) wc.send(ch, data); }); };
  function place() {
    if (!view || win.isDestroyed()) return;
    const [width, height] = win.getContentSize();
    const b = view.getBounds();
    if (b.x || b.y || b.width !== width || b.height !== height) view.setBounds({ x: 0, y: 0, width, height });
  }
  /** Keeps the lock view above every other view (tabs, panels, the minimap all add views later). */
  function raise() {
    if (!cover || !view || win.isDestroyed()) return;
    if (locked) hideTabs(); // a resize or a new tab lays the tabs out again: keep them hidden
    place();
    const kids = win.contentView.children;
    if (kids[kids.length - 1] !== view) win.contentView.addChildView(view);
  }
  function showCover() {
    clearTimeout(coverTimer);
    ensureView();
    place();
    cover = true;
    view.setBackgroundColor(bg());
    win.contentView.addChildView(view);
    view.setVisible(true);
    clearInterval(raiseTimer);
    raiseTimer = setInterval(raise, 400);
    viewReady.then(() => { if (cover && !view.webContents.isDestroyed()) view.webContents.focus(); });
    toView("lock:look", ctx.look?.());
  }
  function hideCover() {
    clearTimeout(coverTimer);
    clearInterval(raiseTimer);
    if (!cover || locked) return;
    cover = false;
    view?.setVisible(false);
    events.emit("change");
  }
  // The window's root view resizing (not win "resize": the window already has many listeners there).
  try { win.contentView.on("bounds-changed", place); } catch { win.on("resize", place); }

  // Tab views: hidden while locked; their own layout puts the right ones back on unlock.
  function hideTabs() {
    const tabs = attached?.tabs;
    if (!tabs) return;
    for (const t of tabs.tabs.values()) { try { if (t.visible || t.view.getVisible()) { t.view.setVisible(false); t.visible = false; } } catch {} }
  }
  function showTabs() {
    const tabs = attached?.tabs;
    if (tabs?.bounds) tabs.setBounds(tabs.bounds);
  }

  const held = () => locked && !store.config.keepTasks;
  function state() {
    return { locked, verifying, hello: availability, helloOk: availability === "Available", helloText: availability && availability !== "Available" ? helloText(availability) : "",
      hasPassword: store.hasPassword, retryIn: store.retryIn(), file: store.file, autoPrompt, tasksHeld: !!attached?.jobs?.isPaused?.(), heldByLock: held(),
      tabsShown: [...(attached?.tabs?.tabs.values() ?? [])].filter((t) => { try { return t.view.getVisible(); } catch { return false; } }).length };
  }
  function push() { if (view) toView("lock:state", state()); }

  // ---------- Lock and unlock ----------
  function lockNow(reason = "manual") {
    if (!store.hasPassword) { ctx.openInternal?.("lock"); return false; } // set up first: a password is the fallback
    if (locked) return true;
    locked = true;
    console.log(`[lock] locked (${reason})`);
    autoPrompt = false;
    showCover();
    hideTabs();
    toView("lock:locked", { reason });
    checkHello().then(push, push);
    push();
    events.emit("lock", reason);
    events.emit("change");
    return true;
  }
  function unlock(how) {
    if (!locked) return;
    console.log(`[lock] unlocked (${how})`);
    locked = false;
    autoPrompt = false;
    events.emit("unlock", how);
    events.emit("change");
    const g = store.config.greeting;
    // The UI shows through as the lock screen fades away.
    view?.setBackgroundColor("#00000000");
    toView("lock:unlocked", { how, text: greetingText(g), speak: g.speak !== false });
    for (const fn of pending.splice(0)) { try { fn(); } catch (err) { console.warn("[lock] after unlock:", err?.message ?? err); } }
    holdingTabs = false;
    showTabs();
    raise();
    try { attached?.pump?.(); } catch {}
    push();
    coverTimer = setTimeout(hideCover, 5200); // in case the page never says the greeting is done
  }

  // ---------- IPC from the lock screen ----------
  const mine = (e) => !!view && e.sender === view.webContents;
  ipcMain.handle("lock:state", (e) => (mine(e) ? state() : null));
  ipcMain.handle("lock:hello", async (e) => {
    if (!mine(e) || !locked) return { result: locked ? "Error" : "Verified", state: state() };
    autoPrompt = false;
    if (!availability || availability !== "Available") await checkHello();
    if (availability !== "Available") return { result: availability, message: helloText(availability), state: state() };
    const r = await verifyHello("Unlock Ghost-Prime");
    if (r.result === "Verified") unlock("hello");
    return { result: r.result, message: helloText(r.result), state: state() };
  });
  ipcMain.handle("lock:password", async (e, secret) => {
    if (!mine(e) || !locked) return { ok: false, state: state() };
    const r = await store.checkPassword(String(secret ?? "").slice(0, 256));
    if (r.ok) unlock("password");
    return { ...r, state: state() };
  });
  ipcMain.handle("lock:reset", async (e) => {
    if (!mine(e) || !locked) return { ok: false };
    if (availability !== "Available") await checkHello();
    if (availability !== "Available") return { ok: false, needsFile: true, file: store.file, message: helloText(availability) };
    const r = await verifyHello("Reset the Ghost-Prime lock");
    if (r.result !== "Verified") return { ok: false, message: helloText(r.result) };
    store.clearPassword();
    unlock("reset");
    setTimeout(() => ctx.openInternal?.("lock"), 600); // set a new password (the lock is off until then)
    return { ok: true };
  });
  ipcMain.on("lock:win", (e, a) => {
    if (!mine(e) || win.isDestroyed()) return;
    if (a === "min") win.minimize();
    else if (a === "max") { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
    else if (a === "close") win.close();
  });
  ipcMain.on("lock:greeted", (e) => { if (mine(e) && !locked) hideCover(); });

  // ---------- Automatic locks ----------
  const idleTimer = setInterval(() => {
    const m = store.config.idleMinutes;
    if (locked || !m || !store.hasPassword || win.isDestroyed()) return;
    try { if (powerMonitor.getSystemIdleTime() >= m * 60) lockNow("idle"); } catch {}
  }, 15_000);
  const onPcLock = () => { if (store.config.onPcLock && store.hasPassword) lockNow("pc"); };
  try { powerMonitor.on("lock-screen", onPcLock); } catch {}
  win.once("closed", () => { clearInterval(idleTimer); clearInterval(raiseTimer); clearTimeout(coverTimer); try { powerMonitor.removeListener("lock-screen", onPcLock); } catch {} });

  // Starts locked: the cover goes up before anything else is drawn.
  if (locked) { holdingTabs = true; showCover(); checkHello().then(push, push); }
  else if (process.platform === "win32" || tester) checkHello().catch(() => {}); // for the settings page

  /** After setupGaming: background work holds while locked (on top of gaming mode's own hold). */
  function attach(a) {
    attached = a;
    for (const o of [a.jobs, a.schedules, a.watchers]) {
      if (!o) continue;
      const prev = o.isPaused;
      o.isPaused = () => held() || !!prev?.();
    }
    a.tabs?.on?.("created", () => setImmediate(raise));
    push();
  }

  // ---------- ghost://lock ----------
  const enableWithCheck = async () => {
    if (!store.hasPassword) throw new Error("Set a password first: it unlocks Ghost-Prime.");
    const a = await checkHello();
    if (a === "Available") {
      const r = await verifyHello("Touch the fingerprint reader to turn on the Ghost-Prime lock");
      if (r.result !== "Verified") throw new Error(`${helloText(r.result)} The lock wasn't turned on.`);
    }
    store.set({ startup: true });
    return a;
  };
  async function page(url, { action, form }) {
    if (url.host !== "lock") return null;
    const f = (k) => String(form?.get(k) ?? url.searchParams.get(k) ?? "");
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    const status = () => ({ ok: true, config: store.config, hello: availability, helloText: availability && availability !== "Available" ? helloText(availability) : "", file: store.file, retryIn: store.retryIn() });
    try {
      if (action === "status") { if (f("fresh")) await checkHello(); return json(status()); }
      if (action === "set-password") {
        const next = f("password");
        if (next !== f("confirm")) return json({ ok: false, error: "The two passwords don't match." });
        const bad = checkNewSecret(next);
        if (bad) return json({ ok: false, error: bad });
        if (store.hasPassword) {
          const r = await store.checkPassword(f("current"));
          if (!r.ok) return json({ ok: false, error: r.throttled ? `Too many wrong tries. Wait ${Math.ceil(r.retryIn / 1000)} s.` : "The current password isn't right." });
        }
        const first = !store.hasPassword;
        await store.setPassword(next);
        if (first && f("enable") === "1") {
          try { await enableWithCheck(); } catch (err) { return json({ ...status(), ok: false, error: `Password saved. ${err.message}` }); }
        }
        return json({ ...status(), saved: true });
      }
      if (action === "set") {
        const p = {};
        if (f("startup")) {
          if (f("startup") === "1" && !store.config.startup) await enableWithCheck();
          else p.startup = f("startup") === "1";
        }
        if (f("idleMinutes")) p.idleMinutes = Number(f("idleMinutes"));
        if (f("onPcLock")) p.onPcLock = f("onPcLock") === "1";
        if (f("keepTasks")) p.keepTasks = f("keepTasks") === "1";
        const g = {};
        if (form?.has("text") || url.searchParams.has("text")) g.text = f("text").trim() || DEFAULT_GREETING;
        for (const k of ["speak", "random", "timeOfDay"]) if (f(k)) g[k] = f(k) === "1";
        if (Object.keys(g).length) p.greeting = g;
        if ((p.idleMinutes || p.onPcLock) && !store.hasPassword) return json({ ok: false, error: "Set a password first." });
        store.set(p);
        events.emit("change");
        return json(status());
      }
      if (action === "remove") {
        if (store.hasPassword) {
          const r = await store.checkPassword(f("current"));
          if (!r.ok) return json({ ok: false, error: r.throttled ? `Too many wrong tries. Wait ${Math.ceil(r.retryIn / 1000)} s.` : "The password isn't right." });
        }
        store.clearPassword();
        events.emit("change");
        return json(status());
      }
      if (action === "lock-now") return json({ ok: lockNow("manual") });
      if (action === "preview") return json({ ok: true, text: greetingText(store.config.greeting) });
    } catch (err) { return json({ ok: false, error: String(err?.message ?? err) }); }
    if (action) return K.back("ghost://lock");
    return K.html(render());
  }

  function render() {
    const { esc, token } = K;
    const c = store.config;
    const sw = (k, on, label, desc) => `<label class="lk-row"><span><b>${esc(label)}</b><small>${esc(desc)}</small></span><input type="checkbox" data-k="${k}"${on ? " checked" : ""}></label>`;
    return K.page({ title: "Lock Ghost-Prime", theme: ctx.theme?.(), style: `
      .card h2 { margin-bottom: 10px; }
      .lk-row { position: relative; display: flex; align-items: center; justify-content: space-between; gap: 20px; min-height: 58px; box-sizing: border-box; margin: 0 -12px; padding: 9px 12px; border-radius: 16px; cursor: pointer; transition: background var(--gp-d-2); }
      .lk-row:hover { background: var(--pg-hover); }
      .lk-row + .lk-row::before { content: ""; position: absolute; top: -.5px; left: 12px; right: 12px; height: 1px; background: var(--pg-hair); }
      .lk-row > span { display: flex; flex-direction: column; gap: 3px; } .lk-row b { font: 500 14px/1.3 var(--gp-ui); } .lk-row small { color: var(--gp-text-2); font-size: 12.5px; line-height: 1.45; }
      .lk-form { display: grid; grid-template-columns: minmax(130px, 180px) minmax(0, 320px); gap: 12px 16px; align-items: center; margin-top: 4px; }
      .lk-form label { font-size: 13.5px; color: var(--gp-text-2); }
      .lk-form + .lk-row { margin-top: 12px; }
      .lk-actions { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 16px; align-items: center; }
      .lk-msg { margin: 10px 0 0; font-size: 13px; color: var(--gp-text-2); min-height: 1em; } .lk-msg.err { color: var(--gp-danger); }
      .lk-note { margin: 0 0 12px; font-size: 13px; line-height: 1.55; color: var(--gp-text-2); text-wrap: pretty; } .lk-actions .lk-note { margin: 0; color: var(--gp-text-3); } .card > .lk-note:last-child { margin: 0; } .lk-note code { font-size: 12px; }
      [hidden] { display: none !important; }`, body: `
      <h1>Lock Ghost-Prime<span>.</span></h1>
      ${HELLO_ON ? `<p class="lede">A lock screen before any tab shows, unlocked with your <b>fingerprint</b> (Windows Hello) or your Ghost-Prime password. Ghost-Prime only gets a yes or no from Windows; it never sees or keeps your fingerprint.</p>
      <div class="card"><h2>Fingerprint</h2><p class="lk-note" id="hello">Checking…</p></div>`
        : `<p class="lede">A lock screen before any tab shows, unlocked with your Ghost-Prime password.</p><p class="lk-note" id="hello" hidden></p>`}
      <div class="card"><h2 id="pw-h">${c.hasPassword ? "Change password" : "Set a password"}</h2>
        <p class="lk-note">${HELLO_ON ? (c.hasPassword ? "Needed when Windows Hello isn't available, and to change these settings." : "The password (or a PIN of 4+ characters) unlocks Ghost-Prime when Windows Hello isn't available. It's kept only as a salted scrypt hash.")
          : (c.hasPassword ? "It unlocks Ghost-Prime and is needed to change these settings." : "The password (or a PIN of 4+ characters) unlocks Ghost-Prime. It's kept only as a salted scrypt hash.")}</p>
        <form class="lk-form" id="pw-form" autocomplete="off">
          <label for="cur"${c.hasPassword ? "" : " hidden"}>Current password</label><input class="lk-in" id="cur" type="password"${c.hasPassword ? "" : " hidden"}>
          <label for="pw">New password</label><input class="lk-in" id="pw" type="password" required minlength="4">
          <label for="pw2">Repeat it</label><input class="lk-in" id="pw2" type="password" required minlength="4">
        </form>
        <div class="lk-actions"><button class="gp-btn gp-btn-primary sm" id="pw-save" type="button">${c.hasPassword ? "Change password" : "Set password & turn on the lock"}</button></div>
        <p class="lk-msg" id="pw-msg" role="status"></p></div>
      <div class="card" id="opts"${c.hasPassword ? "" : " hidden"}><h2>When to lock</h2>
        ${sw("startup", c.startup, "Lock Ghost-Prime at startup", HELLO_ON ? "Nothing shows until you unlock. Turning it on checks Windows Hello first." : "Nothing shows until you unlock.")}
        <label class="lk-row"><span><b>Lock after idle</b><small>No keyboard or mouse on this PC for this long.</small></span>
          <select class="lk-in" data-k="idleMinutes">${IDLE_CHOICES.map((m) => `<option value="${m}"${m === c.idleMinutes ? " selected" : ""}>${m ? `${m} minutes` : "Never"}</option>`).join("")}</select></label>
        ${sw("onPcLock", c.onPcLock, "Lock when the PC locks", "Windows+L, or the screen locking by itself.")}
        ${sw("keepTasks", c.keepTasks, "Keep background tasks running while locked", "Off: tasks, schedules and watchers wait until you unlock.")}
        <div class="lk-actions"><button class="gp-btn gp-btn-glass sm" id="lock-now" type="button">Lock now</button><span class="lk-note">Ctrl+Alt+L, Ctrl+K → “Lock Ghost-Prime now”, the app menu or the ghost buddy.</span></div>
        <p class="lk-msg" id="opt-msg" role="status"></p></div>
      <div class="card"><h2>Greeting</h2>
        <div class="lk-form"><label for="gtext">Text</label><input class="lk-in" id="gtext" maxlength="200" value="${esc(c.greeting.text)}"></div>
        ${sw("speak", c.greeting.speak, "Say it out loud", "With the natural voice (Settings → Voice), else the Windows voice.")}
        ${sw("random", c.greeting.random, "Pick a random one", GREETING_ALTERNATIVES.join(" · "))}
        ${sw("timeOfDay", c.greeting.timeOfDay, "Use the time of day", "“Good evening, strongest of today”.")}
        <div class="lk-actions"><button class="gp-btn gp-btn-glass sm" id="g-try" type="button">Preview</button></div></div>
      <div class="card"><h2>What it does, honestly</h2>
        <p class="lk-note">This is an app lock: it stops someone at your PC from using Ghost-Prime's tabs, sidebar and settings. It does <b>not</b> encrypt your profile on disk (history, cookies). Saved passwords in the Vault are encrypted separately with your Windows account (safeStorage).</p>
        <p class="lk-note">${HELLO_ON ? "Forgot the password? On the lock screen choose <b>Forgot password?</b> → <b>Reset Ghost-Prime lock</b>, which needs Windows Hello. Without Windows Hello: close" : "Forgot the password? It can't be recovered: close"} Ghost-Prime and delete <code class="gp-code">${esc(store.file)}</code>; that removes the lock.</p>
        <div class="lk-actions"${c.hasPassword ? "" : " hidden"}><input class="lk-in" id="rm-cur" type="password" placeholder="Current password" autocomplete="off"><button class="gp-btn gp-btn-ghost sm" id="rm" type="button">Turn off and remove the password</button></div>
        <p class="lk-msg" id="rm-msg" role="status"></p></div>
      <script>(() => {
        const T = ${JSON.stringify(token)}, $ = (id) => document.getElementById(id);
        const call = (a, body = {}) => fetch("ghost://lock/" + a, { method: "POST", body: new URLSearchParams({ ...body, t: T }) }).then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) }));
        const say = (id, t, err) => { const m = $(id); m.textContent = t || ""; m.classList.toggle("err", !!err); };
        function paint(s) {
          if (!s?.config) return;
          $("hello").textContent = s.hello === "Available" ? "Ready: Ghost-Prime asks for your fingerprint first, and your password when it can't." : s.hello ? (s.helloText || s.hello) + " Ghost-Prime will use your password." : "Checking…";
          document.querySelectorAll("[data-k]").forEach((el) => {
            const k = el.dataset.k, v = k in s.config ? s.config[k] : s.config.greeting[k];
            if (el.type === "checkbox") el.checked = !!v; else el.value = String(v);
          });
        }
        call("status", { fresh: "1" }).then(paint);
        $("pw-save").onclick = async () => {
          say("pw-msg", "Saving…");
          const r = await call("set-password", { current: $("cur").value, password: $("pw").value, confirm: $("pw2").value, enable: ${c.hasPassword ? '"0"' : '"1"'} });
          if (r.ok) { say("pw-msg", r.saved ? "Saved." : ""); setTimeout(() => location.reload(), 500); } else say("pw-msg", r.error || "Couldn't save that.", true);
        };
        document.querySelectorAll("[data-k]").forEach((el) => el.addEventListener("change", async () => {
          const k = el.dataset.k, v = el.type === "checkbox" ? (el.checked ? "1" : "0") : el.value;
          if (k === "startup" && v === "1") say("opt-msg", "Checking Windows Hello…");
          const r = await call("set", { [k]: v });
          if (r.ok) { say("opt-msg", "Saved."); paint(r); } else { say("opt-msg", r.error || "Couldn't change that.", true); call("status").then(paint); }
        }));
        $("gtext").addEventListener("change", () => call("set", { text: $("gtext").value }).then((r) => { if (r.ok) paint(r); }));
        $("g-try").onclick = async () => {
          const r = await call("preview");
          if (!r.ok) return;
          say("opt-msg", "“" + r.text + "”");
          // The natural voice (ghost://voice/preview, electron/voice.js); the Windows voice only if that fails.
          try {
            const res = await fetch("ghost://voice/preview?t=" + T + "&text=" + encodeURIComponent(r.text.slice(0, 200)));
            if (!res.ok || !/audio/.test(res.headers.get("content-type") || "")) throw new Error(String(res.status));
            const a = new Audio(URL.createObjectURL(await res.blob()));
            await a.play();
          } catch {
            try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(r.text)); } catch {}
          }
        };
        $("lock-now").onclick = () => call("lock-now");
        $("rm").onclick = async () => {
          const r = await call("remove", { current: $("rm-cur").value });
          if (r.ok) location.reload(); else say("rm-msg", r.error || "Couldn't do that.", true);
        };
      })();</script>` });
  }

  // ---------- Palette, menu and hub ----------
  const commands = () => [
    { id: "lock:now", title: "Lock Ghost-Prime now", sub: store.hasPassword ? (HELLO_ON ? "Ctrl+Alt+L · Windows Hello or your password" : "Ctrl+Alt+L · your password") : "Set up the lock first (ghost://lock)", group: "Privacy & safety", icon: "shield",
      run: () => lockNow("manual"), keywords: "lock screen password windows hello face privacy secure away" },
    { id: "lock:settings", title: "Lock settings", sub: "Startup lock, idle, password, greeting · ghost://lock", group: "Privacy & safety", icon: "shield",
      run: () => ctx.openInternal?.("lock"), keywords: "lock screen password pin windows hello face greeting idle startup privacy" },
  ];
  const needPw = { ready: () => store.hasPassword, why: "Set a password on the Lock page first.", setupPage: "lock" }; // the hub links the switch to ghost://lock
  const hubControls = () => ({
    lockStartup: { title: "Lock Ghost-Prime at startup", desc: HELLO_ON ? "A lock screen before any tab shows: Windows Hello, or your Ghost-Prime password." : "A lock screen before any tab shows, unlocked with your Ghost-Prime password.", k: "lock screen startup password windows hello face pin privacy",
      get: () => store.config.startup, set: (v) => { store.set({ startup: !!v }); events.emit("change"); }, ...needPw },
    lockIdle: { title: "Lock after idle", desc: "When this PC has had no keyboard or mouse for a while.", k: "lock idle away minutes timeout",
      options: IDLE_CHOICES.map((m) => [String(m), m ? `${m} minutes` : "Never"]), get: () => String(store.config.idleMinutes), set: (v) => { store.set({ idleMinutes: Number(v) }); events.emit("change"); }, ...needPw },
    lockOnPcLock: { title: "Lock when the PC locks", desc: "Windows+L, or the screen locking by itself.", k: "lock pc windows screen win+l",
      get: () => store.config.onPcLock, set: (v) => { store.set({ onPcLock: !!v }); events.emit("change"); }, ...needPw },
    lockKeepTasks: { title: "Keep background tasks running while locked", desc: "Off: tasks, schedules and watchers wait until you unlock.", k: "lock background tasks jobs schedules watchers paused",
      get: () => store.config.keepTasks, set: (v) => { store.set({ keepTasks: !!v }); events.emit("change"); } },
    lockGreetSpeak: { title: "Say the welcome out loud", desc: `“${store.config.greeting.text}” after unlocking. Change the words on the Lock page.`, k: "lock greeting welcome voice speak strongest",
      get: () => store.config.greeting.speak, set: (v) => { store.set({ greeting: { speak: !!v } }); } },
  });

  return {
    get locked() { return locked; },
    /** Startup tabs are waiting for the unlock: the saved session must not be overwritten meanwhile. */
    get holdingTabs() { return holdingTabs; },
    whenUnlocked(fn) { if (!locked) fn(); else pending.push(fn); },
    lockNow, attach, page, commands, hubControls,
    /** The greeting's words as set on ghost://lock (the new-tab page greets with them too). */
    greetingWords: () => String(store.config.greeting?.text ?? "").trim(),
    isPaused: held,
    /** Re-sends the look while the lock screen shows (a new colour or state of the video wallpaper, electron/video-wallpaper.js). */
    relook: () => { if (cover) toView("lock:look", ctx.look?.()); },
    on: (ev, fn) => events.on(ev, fn),
    get store() { return store; },
  };
}
