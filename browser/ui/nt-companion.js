// The ghost companion: a little Ghost-Prime in the new-tab page's bottom-left corner. Its eyes
// follow the pointer and it blinks; at night (22:00–06:00) it sleeps with drifting z's, and a
// poke wakes it for a moment. It celebrates when a task finishes, looks busy while Ghost-Prime
// works, peeks out holding the file when a download completes, droops when something fails,
// and a click gets a hop and a tip. main.js calls window.gpCompanion.react(kind, info) on open
// new-tab pages; newtab.js shows or hides it (Customize → Ghost companion). Reduced motion keeps
// the expressions and speech, without the movement.
(() => {
  // The page's .nt container carries the design tokens, theme, accent and reduced motion (newtab.js).
  const root = document.querySelector(".nt") ?? document.body;
  const still = () => root.classList.contains("gp-rm");
  const TIPS = [
    "Ctrl+K finds tabs, history and settings.",
    "Ctrl+E opens me in the sidebar.",
    "Rest on the collapsed tab rail to peek at your tabs.",
    "Right-click a tab to pin it or group it.",
    "Ctrl+Alt+R reads an article without clutter.",
    "Each profile keeps its own logins. Try the chip at the top right.",
    "I can fill in forms, compare prices and shop. Just ask.",
    "Tabs you're not using fall asleep to save memory.",
    "Click the book in the address bar on articles.",
  ];

  const wrap = document.createElement("div");
  wrap.className = "ntc";
  wrap.hidden = true;
  wrap.innerHTML = `
    <p class="ntc-bubble" role="status" aria-live="polite"></p>
    <span class="ntc-z" aria-hidden="true"><i>z</i><i>z</i><i>z</i></span>
    <span class="ntc-file" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"/></svg></span>
    <button class="ntc-ghost" type="button" aria-label="Ghost-Prime companion: click for a tip">
      <span class="ntc-orbit" aria-hidden="true"></span>
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <defs><linearGradient id="ntcBody" x1="0" y1="0" x2="0" y2="1"><stop class="s1" offset="0"/><stop class="s2" offset=".45"/><stop class="s3" offset="1"/></linearGradient></defs>
        <path class="ntc-body" d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z"/>
        <path class="ntc-spec" d="M9.2 9.6C10.5 6.7 13 5 16 5"/>
        <g class="ntc-eyes"><path d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"/></g>
        <g class="ntc-shut"><path d="M10.5 15.5q2 1.6 4 0M17.5 15.5q2 1.6 4 0"/></g>
        <g class="ntc-joy"><path d="M10.5 15.5q2-2 4 0M17.5 15.5q2-2 4 0"/></g>
        <path class="ntc-mouth" d="M14 21.2q2 1.6 4 0"/>
      </svg>
      <i class="ntc-shadow"></i>
    </button>`;
  root.append(wrap);
  const ghost = wrap.querySelector(".ntc-ghost");
  const bubble = wrap.querySelector(".ntc-bubble");

  let mood = null, moodTimer = null, sayTimer = null, wokeUntil = 0;
  const night = () => { const h = new Date().getHours(); return h >= 22 || h < 6; };
  const asleep = () => night() && Date.now() > wokeUntil && mood !== "working";

  function render() {
    wrap.classList.toggle("is-sleep", asleep());
    for (const m of ["happy", "working", "sad", "peek"]) wrap.classList.toggle(`is-${m}`, mood === m);
  }
  function setMood(m, ms = 0) {
    clearTimeout(moodTimer);
    mood = m;
    render();
    if (ms) moodTimer = setTimeout(() => { mood = null; render(); }, ms);
  }
  function say(text, ms = 3600) {
    clearTimeout(sayTimer);
    bubble.textContent = text;
    wrap.classList.add("is-talking");
    sayTimer = setTimeout(() => wrap.classList.remove("is-talking"), ms);
  }
  function once(cls, ms) {
    if (still()) return;
    wrap.classList.remove(cls); void wrap.offsetWidth; wrap.classList.add(cls);
    setTimeout(() => wrap.classList.remove(cls), ms);
  }
  // Sparks around the ghost (CSS does the flight).
  function sparkle(n = 10, cls = "ntc-spark") {
    if (still()) return;
    for (let i = 0; i < n; i++) {
      const s = document.createElement("i");
      s.className = `${cls} h${i % 3}`;
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.4;
      const d = 34 + Math.random() * 20;
      s.style.setProperty("--dx", `${(Math.cos(a) * d).toFixed(1)}px`);
      s.style.setProperty("--dy", `${(Math.sin(a) * d - 14).toFixed(1)}px`);
      wrap.append(s);
      s.addEventListener("animationend", () => s.remove(), { once: true });
      setTimeout(() => s.remove(), 1500);
    }
  }

  // ---------- Eyes follow the pointer; blinking ----------
  addEventListener("pointermove", (e) => {
    if (asleep()) return;
    const r = ghost.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height * 0.45);
    const len = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, len / 260);
    wrap.style.setProperty("--ex", `${((dx / len) * 2.6 * k).toFixed(2)}px`);
    wrap.style.setProperty("--ey", `${((dy / len) * 2 * k).toFixed(2)}px`);
  }, { passive: true });
  (function blink() {
    setTimeout(() => { if (!asleep() && !still()) once("is-blink", 160); blink(); }, 2600 + Math.random() * 3800);
  })();

  // ---------- Now and then: a look around ----------
  (function idle() {
    setTimeout(() => {
      if (!wrap.hidden && !asleep() && !mood && !document.hidden && !still()) once(Math.random() < 0.5 ? "is-look" : "is-wiggle", 1600);
      idle();
    }, 22000 + Math.random() * 20000);
  })();
  setInterval(render, 60_000); // bedtime and morning

  // ---------- Clicks and hover ----------
  let tip = Math.floor(Math.random() * TIPS.length);
  ghost.onclick = () => {
    if (asleep()) {
      wokeUntil = Date.now() + 8000;
      render();
      once("is-hop", 700);
      say("Mm? I'm up, I'm up.");
      setTimeout(render, 8100);
      return;
    }
    once("is-hop", 700);
    sparkle(8);
    setMood("happy", 1800);
    say(TIPS[tip++ % TIPS.length], 4600);
  };

  // ---------- What happens in the browser (main.js) ----------
  const HELLO = { morning: "Good morning! Ready when you are.", afternoon: "Afternoon! What are we doing?", evening: "Evening. Need a hand?" };
  window.gpCompanion = {
    setVisible(on) {
      const was = !wrap.hidden;
      wrap.hidden = !on;
      if (on && !was) {
        render();
        const h = new Date().getHours();
        if (!night() && !sessionStorage.getItem("ntc-hello")) {
          try { sessionStorage.setItem("ntc-hello", "1"); } catch {}
          setTimeout(() => { once("is-wave", 1400); say(HELLO[h < 12 ? "morning" : h < 18 ? "afternoon" : "evening"]); }, 900);
        }
      }
    },
    react(kind, info = {}) {
      if (wrap.hidden) return;
      if (kind === "working") { setMood("working"); say("On it…", 2200); return; }
      if (kind === "idle") { if (mood === "working") setMood(null); return; }
      wokeUntil = Date.now() + 6000; // anything worth reacting to wakes it for a moment
      setTimeout(render, 6100);
      if (kind === "done") { setMood("happy", 2600); once("is-hop", 700); sparkle(14, "ntc-confetti"); say(info.text || "All done!"); }
      if (kind === "download") { setMood("peek", 2800); once("is-pop", 900); say(`Got it: ${String(info.name || "your file").slice(0, 48)}`); }
      if (kind === "oops") { setMood("sad", 2800); say("Hmm, that didn't work. Check the sidebar."); }
    },
  };
  render();
})();
