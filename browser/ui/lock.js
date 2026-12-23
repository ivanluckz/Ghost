// The lock screen's page (electron/lock.js decides; this only asks). Windows Hello first (one
// automatic prompt when the browser starts locked), the Ghost-Prime password as the fallback,
// and the greeting after unlocking. window.__gpLock is what tests read.
(() => {
  const L = window.gpLock;
  const $ = (id) => document.getElementById(id);
  const body = document.body;
  const test = window.__gpLock = { state: null, mode: "hello", greeted: "", spoken: "", unlocked: 0, status: "" };
  let st = null, mode = "hello", retryTimer = 0, prompted = false;

  const status = (t, err = false) => { const s = $("status"); s.textContent = t || ""; s.classList.toggle("err", !!err); test.status = s.textContent; };
  function show(m) {
    mode = test.mode = m;
    $("hello-box").hidden = m !== "hello";
    $("pw-box").hidden = m !== "password";
    $("reset-box").hidden = m !== "reset";
    $("use-hello").hidden = !st?.helloOk;
    if (m === "password") setTimeout(() => $("pw").focus(), 30);
    if (m === "hello") setTimeout(() => $("hello").focus(), 30);
  }
  function paint(s) {
    if (!s) return;
    st = test.state = s;
    body.classList.toggle("is-verifying", !!s.verifying);
    $("hello").disabled = !!s.verifying;
    $("hello").querySelector("span").textContent = s.verifying ? "Touch the fingerprint reader…" : "Unlock with fingerprint";
    $("sub").textContent = s.helloOk || s.hello === null ? "Confirm it's you to open your tabs." : "Enter your Ghost-Prime password to open your tabs.";
    // No Windows Hello here: straight to the password.
    if (s.hello && !s.helloOk && mode === "hello") { show("password"); if (s.helloText) status(s.helloText); }
    if (s.retryIn > 0) holdFor(s.retryIn);
    if (s.helloOk && s.autoPrompt && !prompted && s.locked && mode === "hello") { prompted = true; setTimeout(hello, 350); }
  }
  function holdFor(ms) {
    clearInterval(retryTimer);
    const until = Date.now() + ms;
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left <= 0) { clearInterval(retryTimer); $("pw-go").disabled = false; status(""); return; }
      $("pw-go").disabled = true;
      status(`Too many wrong tries. Try again in ${left} s.`, true);
    };
    tick();
    retryTimer = setInterval(tick, 250);
  }
  const deny = () => { body.classList.remove("is-denied"); void body.offsetWidth; body.classList.add("is-denied"); };

  async function hello() {
    if (st?.verifying) return;
    status("Touch the fingerprint reader…");
    const r = await L.invoke("lock:hello").catch(() => null);
    if (!r) return status("Couldn't reach Windows Hello.", true);
    paint(r.state);
    if (r.result === "Verified") return status("");
    deny();
    if (r.result === "Canceled") status("Windows Hello didn't verify. Try again, or use your password.", true);
    else { status(r.message || "Windows Hello isn't available.", true); show("password"); }
  }
  async function password(e) {
    e?.preventDefault();
    const pw = $("pw").value;
    if (!pw || $("pw-go").disabled) return;
    $("pw-go").disabled = true;
    const r = await L.invoke("lock:password", pw).catch(() => null);
    $("pw-go").disabled = false;
    if (!r) return status("Something went wrong.", true);
    $("pw").value = "";
    if (r.ok) return status("");
    deny();
    paint(r.state);
    if (r.retryIn > 0) holdFor(r.retryIn);
    else status(r.error || "That's not the password.", true);
  }
  async function reset() {
    status("Touch the fingerprint reader…");
    const r = await L.invoke("lock:reset").catch(() => null);
    if (r?.ok) return status("");
    if (r?.needsFile) { $("reset-file").hidden = false; $("file").textContent = r.file; $("reset").hidden = true; status(r.message || "", true); return; }
    status(r?.message || "Couldn't reset the lock.", true);
  }

  // ---------- After unlocking: the greeting ----------
  function greet({ text, speak }) {
    test.unlocked++;
    clearInterval(retryTimer);
    status("");
    // "Welcome, strongest of today" → a small spaced eyebrow ("Welcome") over a big display line
    // ("Strongest of Today", title-cased), revealed letter by letter, then a light sweeps across it.
    const g = $("greet");
    g.textContent = "";
    const full = String(text).trim();
    const cut = full.search(/[,.!—–:]\s/);
    const eyebrow = cut > 0 && cut <= 28 ? full.slice(0, cut) : "";
    const head = (eyebrow ? full.slice(cut + 1) : full).trim().replace(/[.!]+$/, "");
    const SMALL = /^(of|the|a|an|and|or|to|in|on|at|for|by|with)$/i;
    const titled = head.split(/(\s+)/).map((w, i) => (/^\s+$/.test(w) || (i > 0 && SMALL.test(w)) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1))).join("");
    if (eyebrow) {
      const e = document.createElement("span");
      e.className = "lk-eyebrow"; e.textContent = eyebrow;
      g.append(e);
    }
    const h = document.createElement("span");
    h.className = "lk-headline";
    let n = 0;
    for (const word of titled.split(/(\s+)/)) {
      if (!word) continue;
      if (/^\s+$/.test(word)) { h.append(" "); continue; }
      const w = document.createElement("span");
      w.className = "w";
      for (const ch of word) {
        const c = document.createElement("span");
        c.className = "ch"; c.textContent = ch; c.style.animationDelay = `${420 + n++ * 34}ms`;
        w.append(c);
      }
      h.append(w);
    }
    h.style.setProperty("--sweep-at", `${520 + n * 34}ms`);
    g.append(h);
    const line = document.createElement("span");
    line.className = "lk-line"; line.style.animationDelay = `${380 + n * 34}ms`;
    g.append(line);
    g.setAttribute("aria-label", full);
    test.greeted = String(text);
    body.classList.add("is-open");
    if (speak) {
      test.spoken = String(text);
      try { window.gpVoice?.speak(String(text), { rate: 1 }); } catch {}
    }
    setTimeout(() => body.classList.add("is-gone"), 2900);
    setTimeout(() => L.send("lock:greeted"), 3600);
  }
  function relock() {
    body.classList.remove("is-open", "is-gone", "is-denied");
    $("greet").textContent = "";
    prompted = true; // no automatic prompt for "Lock now": you're right here
    show(st?.helloOk === false ? "password" : "hello");
    status("");
  }

  L.on("lock:state", paint);
  L.on("lock:unlocked", greet);
  L.on("lock:locked", relock);
  // The video wallpaper plays behind the lock screen too (ui/fx-video-wall.js, electron/video-wallpaper.js).
  let vwall = null;
  function videoLook(v) {
    if (!window.gpVideoWall) return;
    if (!v) { vwall?.set(null); body.classList.remove("lk-video", "gp-vw-live"); return; }
    if (!vwall) {
      const layer = document.createElement("div");
      layer.className = "lk-vw";
      layer.setAttribute("aria-hidden", "true");
      document.querySelector(".lk-bg")?.after(layer);
      vwall = window.gpVideoWall.create(layer, { maxWidth: Math.min(1280, v.maxWidth ?? 1280), fps: Math.min(30, v.fps ?? 30) });
    }
    vwall.set(v);
    body.classList.add("lk-video", "gp-vw-live");
  }
  window.gpLockVideo = () => ({ on: !!vwall && body.classList.contains("lk-video"), state: vwall?.state ?? null });
  L.on("lock:look", (look) => { window.applyLook?.(look); videoLook(look?.video ?? null); });
  $("hello").onclick = hello;
  $("use-pw").onclick = () => { show("password"); status(""); };
  $("use-hello").onclick = () => { show("hello"); status(""); };
  $("pw-box").addEventListener("submit", password);
  $("forgot").onclick = () => { show("reset"); status(""); };
  $("reset-back").onclick = () => { show("password"); status(""); };
  $("reset").onclick = reset;
  document.querySelectorAll("[data-win]").forEach((b) => (b.onclick = () => L.send("lock:win", b.dataset.win)));
  addEventListener("keydown", (e) => { if (e.key === "Enter" && mode === "hello" && document.activeElement === document.body) hello(); });
  L.invoke("lock:state").then((s) => { paint(s); if (s && !s.locked) body.classList.add("is-open", "is-gone"); });

  // Only the look: the silk wall flows slowly while the screen waits, and rests once it's open or while a
  // video plays over it (ui/liquid-glass.js; it rests by itself when the window isn't in front).
  const flow = () => {
    if (document.documentElement.dataset.glass) window.GpGlass?.flow(!body.classList.contains("is-open") && !body.classList.contains("lk-video"));
  };
  new MutationObserver(flow).observe(body, { attributes: true, attributeFilter: ["class"] });
  document.addEventListener("gp-glass", flow); // the look arrived, or the setting changed
})();
