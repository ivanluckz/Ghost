// The new-tab page: a calm hero (the clock, the date, a greeting), one glass bar to search or ask
// Ghost-Prime, your shortcuts, and, if you turn them on in Customize, a glance row and dashboard
// cards (weather, bookmarks, ask, jump back in, quick note).
// The app passes the theme in the hash (#night / #day, possibly with more after it)
// and a per-launch key in ?k=, which unlocks ghost://newtab (electron/newtab-data.js).
(() => {
  const $ = (id) => document.getElementById(id);
  const root = document.querySelector(".nt");

  // ---------- The look, all of it from the address ----------

  let theme = "night";
  // An accent other than crimson follows the theme: #night.violet (ui/fx-accent.css), or a
  // colour taken from the wallpaper, #night.c3366ff, whose tokens ui/accent-palette.js derives.
  function applyAccent(a) {
    for (const c of [...root.classList]) if (c.startsWith("accent-")) root.classList.remove(c);
    for (const k of [...root.style]) if (k.startsWith("--gpa-")) root.style.removeProperty(k);
    // Ready-made tokens (the browser gradient's accent, electron/browser-colours.js) or derived from a hex.
    const p = a?.name === "custom" && a.vars ? { vars: a.vars } : a?.hex ? window.gpAccentPalette?.(a.hex) : null;
    if (p) {
      root.classList.add("accent-custom");
      for (const [k, v] of Object.entries(p.vars)) root.style.setProperty(k, v);
    } else if (/^(sage|violet|cyan|mint|amber|rose)$/.test(a?.name ?? "")) root.classList.add(`accent-${a.name}`);
  }
  const GT = window.gpGradientTheme;
  function readLook() {
    const hash = location.hash;
    theme = /(^|[^a-z])day([^a-z]|$)/i.test(hash) ? "day" : "night";
    document.documentElement.dataset.theme = theme;
    root.classList.toggle("theme-day", theme === "day");
    const hex = /\.c([0-9a-f]{6})\b/.exec(hash)?.[1];
    applyAccent({ name: /\.(sage|violet|cyan|mint|amber|rose)\b/.exec(hash)?.[1], hex: hex ? `#${hex}` : null });
    // The browser gradient, from the hash's .g… part (ui/gradient-theme.js): its tokens on the page, and
    // the accent it suggests. The app pushes changes in place (window.__gpGrad, electron/browser-colours.js).
    if (GT) {
      const g = GT.look(GT.fromHash(hash) ?? {});
      GT.apply(root, g, { accent: false });
      if (g.accent) applyAccent(g.accent);
    }
    // How much liquid glass to draw (.lg-frosted), or nothing when the page may find out by itself
    // (liquid-glass.js). Glass is cut for its theme, so a page that changes theme in place cuts it again.
    window.GpGlass?.start({ quality: /\.lg-(full|frosted|solid)\b/.exec(hash)?.[1] ?? "auto" });
    window.GpGlass?.refresh();
  }
  readLook();
  window.__gpGrad = (m) => {
    root.classList.toggle("gp-grad-anim", !!m?.anim);
    if (m?.grad) GT?.apply(root, m.grad, { accent: false });
    if (m?.accent) applyAccent(m.accent);
  };
  // A new theme, accent or glass quality reaches an open page as a new hash, without a reload
  // (reskinPages in electron/appearance.js), so it is put on in place.
  addEventListener("hashchange", () => { readLook(); redrawWallpaper(); });
  // The system's reduced-motion setting (fx-motion.css styles .gp-rm).
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  root.classList.toggle("gp-rm", reduced);

  // The faces the page opens with, read from disk (ui/fonts): the entrance waits for them, so the clock
  // never shows in a stand-in font first.
  const fontsIn = Promise.all(['200 100px "Geist"', '500 13px "Geist"', 'italic 400 40px "Bodoni Moda"'].map((f) => document.fonts.load(f))).catch(() => {});

  const key = new URLSearchParams(location.search).get("k");
  const api = (action, params = {}) => {
    const q = new URLSearchParams({ k: key, ...params });
    return fetch(`ghost://newtab/${action}?${q}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))));
  };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const X_ICON = '<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"></path></svg>';
  const asleep = () => document.hidden || !!window.__gpAsleep;
  const spring = getComputedStyle(root).getPropertyValue("--lg-spring-soft").trim() || "ease-out"; // for movement started here

  // ---------- Look settings (Customize; newtab.json "prefs") ----------

  const STYLES = [["minimal", "Minimal"], ["analog", "Analog"]];
  let prefs = { clockStyle: "minimal", hours: "auto", seconds: false, greeting: true, parallax: true, particles: false };
  const locale24 = (() => { try { return !/h1[12]/.test(new Intl.DateTimeFormat([], { hour: "numeric" }).resolvedOptions().hourCycle ?? ""); } catch { return true; } })();
  const use24 = () => (prefs.hours === "auto" ? locale24 : prefs.hours === "24");
  function setPrefs(patch, save = true) {
    prefs = { ...prefs, ...patch };
    applyPrefs();
    if (save) api("prefs", { v: JSON.stringify(patch) }).then((r) => { if (r?.prefs) prefs = { ...prefs, ...r.prefs }; }).catch(() => {});
  }
  function applyPrefs() {
    root.dataset.clock = prefs.clockStyle;
    // The analog clock's face is a round piece of glass; the digits stand on the wallpaper itself.
    if (prefs.clockStyle === "analog") $("nt-time").dataset.lg = "lens"; else delete $("nt-time").dataset.lg;
    document.querySelector(".nt-greet").classList.toggle("is-off", !prefs.greeting);
    $("nt-sec").hidden = !prefs.seconds || prefs.clockStyle === "analog";
    root.classList.toggle("has-seconds", !!prefs.seconds);
    setParallax(prefs.parallax && !reduced);
    setParticles(prefs.particles && !reduced);
    tick(true);
    if (!$("nt-panel").hidden) renderClockOptions();
  }

  // ---------- Clock, date and greeting ----------
  // The test hook (window.gpNewTabClock) can pin the time, so a minute change can be checked.

  let pinned = null; // { at: ms of the pinned time, since: performance.now() } or null
  const now = () => (pinned ? new Date(pinned.at + (performance.now() - pinned.since)) : new Date());
  const clock = window.gpClock.create($("nt-time"));
  let userName = "";
  let greetWords = "";
  let lastMinute = -1, sweep = 0, tickTimer = 0;

  function greetingParts(d) {
    const h = d.getHours();
    // The same split as the lock screen's greeting (electron/lock-core.js greetingText).
    const part = h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
    if (userName) return [part, ""];
    const w = greetWords.trim();
    if (!w) return [part, ""];
    // "Welcome, strongest of today" → "Good evening, strongest of today"; other words follow a full stop.
    return /^welcome( back)?,\s*/i.test(w) ? [part, `, ${w.replace(/^welcome( back)?,\s*/i, "")}`] : [part, `. ${w}`];
  }

  function tick(force = false) {
    const d = now();
    const minute = Math.floor(d.getTime() / 60000);
    const smooth = prefs.clockStyle === "analog" && prefs.seconds && !reduced;
    clock.render(d, { style: prefs.clockStyle, h24: use24(), seconds: prefs.seconds, animate: !reduced && !force && !asleep() });
    if (prefs.seconds && prefs.clockStyle !== "analog") {
      const bar = $("nt-sec").firstElementChild;
      const s = d.getSeconds();
      bar.classList.toggle("is-wrap", s === 0 || force);
      bar.style.transform = `scaleX(${(s + 1) / 60})`;
    }
    if (minute !== lastMinute || force) {
      lastMinute = minute;
      const date = d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
      const t = $("nt-time");
      t.dateTime = d.toISOString();
      t.setAttribute("aria-label", d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: !use24() }));
      // The analog clock gives the exact time in the date line.
      const exact = prefs.clockStyle === "analog" ? ` · ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: !use24() })}` : "";
      $("nt-date").textContent = `${date}${exact}`;
      const [part, rest] = greetingParts(d);
      $("nt-greeting").textContent = part;
      $("nt-greet-words").textContent = rest;
      if (!$("nt-panel").hidden) renderClockPreviews(d);
    }
    if (smooth && !sweep) sweep = requestAnimationFrame(sweepFrame);
  }
  // The analog second hand sweeps smoothly (one transform a frame) while the page is in front.
  function sweepFrame() {
    sweep = 0;
    if (prefs.clockStyle !== "analog" || !prefs.seconds || reduced) return;
    if (!asleep()) clock.render(now(), { style: "analog", h24: use24(), seconds: true, animate: false, smooth: true });
    sweep = requestAnimationFrame(sweepFrame);
  }
  function schedule() {
    clearTimeout(tickTimer);
    tickTimer = setTimeout(() => { if (!document.hidden) tick(); schedule(); }, 1000 - (now().getTime() % 1000) + 8);
  }
  // The time as shown, without a digit that is on its way out.
  const timeText = () => { const c = $("nt-time").cloneNode(true); c.querySelectorAll(".is-out, .nt-ampm").forEach((n) => n.remove()); return c.textContent; };
  window.gpNewTabClock = {
    /** Pins the clock to a time (ms or Date) and keeps it running from there; null goes back to the real time. */
    set(t) { pinned = t == null ? null : { at: +new Date(t), since: performance.now() }; tick(); return this.state(); },
    state: () => ({ text: timeText(), style: prefs.clockStyle, h24: use24(), seconds: !!prefs.seconds, date: $("nt-date").textContent,
      greeting: document.querySelector(".nt-greet").innerText.trim(), prefs: { ...prefs },
      parallax: root.classList.contains("is-parallax"), particles: !document.querySelector(".nt-particles").hidden, reduced }),
  };

  function showName(name) {
    userName = name;
    $("nt-name").textContent = name;
    $("nt-name-wrap").hidden = !name;
    $("nt-name-edit").title = name ? "Change your name" : "Add your name";
    $("nt-name-edit").setAttribute("aria-label", $("nt-name-edit").title);
    tick(true);
  }

  function editName(on) {
    $("nt-name-form").hidden = !on;
    document.querySelector(".nt-greet").hidden = on;
    if (on) { $("nt-name-input").value = userName; $("nt-name-input").focus(); $("nt-name-input").select(); }
  }
  $("nt-name-edit").onclick = () => editName(true);
  $("nt-name-form").onsubmit = (e) => {
    e.preventDefault();
    const v = $("nt-name-input").value.trim();
    editName(false);
    showName(v);
    api("name", { v }).then((r) => showName(r.name)).catch(() => {});
  };
  $("nt-name-input").onkeydown = (e) => { if (e.key === "Escape") editName(false); };
  $("nt-name-input").onblur = () => { if (!$("nt-name-form").hidden) $("nt-name-form").requestSubmit(); };

  // ---------- Search or ask: the same rules as the address bar (resolveInput in electron/main.js) ----------

  function resolve(value) {
    const v = value.trim();
    if (/^([a-z][\w+.-]*:\/\/|view-source:|about:|data:)/i.test(v)) return v;
    if (/^(localhost|[\w-]+(\.[\w-]+)+|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(v)) return `https://${v}`;
    return `https://www.google.com/search?q=${encodeURIComponent(v)}`;
  }
  function askFromBar() {
    const v = $("q").value.trim();
    if (!v) { $("q").focus(); $("q").placeholder = "Ask Ghost-Prime anything…"; return; }
    $("nt-search").classList.remove("is-asked"); void $("nt-search").offsetWidth; $("nt-search").classList.add("is-asked");
    api("ask", { v }).then(() => { $("q").value = ""; toast("Ghost-Prime is on it in the sidebar"); }).catch(() => toast("Couldn't reach Ghost-Prime."));
  }
  $("nt-search").onsubmit = (e) => {
    e.preventDefault();
    const v = $("q").value;
    if (v.trim()) location.href = resolve(v);
  };
  $("q").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.shiftKey) { e.preventDefault(); askFromBar(); } });
  $("nt-q-ask").onclick = askFromBar;
  $("q").addEventListener("input", () => $("nt-search").classList.toggle("has-text", !!$("q").value));
  document.addEventListener("keydown", (e) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (e.key === "/" && !typing) { e.preventDefault(); $("q").focus(); }
    if (e.key === "Escape" && !$("nt-panel").hidden) togglePanel(false);
    if (e.key === "Escape" && !$("nt-add-form").hidden) $("nt-add-form").hidden = true;
  });

  // ---------- Site icons ----------

  const letterHue = (host) => { let h = 0; for (const c of host) h = (h * 31 + c.charCodeAt(0)) >>> 0; return 340 + (h % 50); };
  const shortName = (host) => {
    const h = host.replace(/:\d+$/, "");
    // An IP address or a single-label host (localhost) has no "site name" part: show it whole.
    if (/^[\d.]+$|^\[.*\]$|^[^.]+$/.test(h)) return h;
    const base = h.split(".");
    const name = base[base.length - 2];
    return name.charAt(0).toUpperCase() + name.slice(1);
  };
  // "GitHub · Build software" → "GitHub" when the page title spells the site's own name.
  const siteName = (site) => {
    const short = shortName(site.host);
    if (site.pinned && site.title && site.title !== site.host) return site.title;
    const first = String(site.title ?? "").split(/\s[-|–—:·•]\s|[|•·]/)[0].trim();
    return first && first.length <= 18 && first.replace(/\W/g, "").toLowerCase() === short.replace(/\W/g, "").toLowerCase() ? first : short;
  };

  function letter(host) {
    const span = el("span", "nt-letter", shortName(host).charAt(0).toUpperCase() || "?");
    span.style.setProperty("--h", letterHue(host));
    return span;
  }

  // The tile's soft glow takes the icon's own colour: its most vivid pixels, on an 8×8 copy.
  // Icons other sites serve can't be read back (the canvas is tainted): those keep the letter hue.
  const glowCache = new Map();
  function iconColour(img, host, box) {
    const set = (c) => { glowCache.set(host, c); box.closest(".nt-tile")?.style.setProperty("--glow", c); };
    if (glowCache.has(host)) { set(glowCache.get(host)); return; }
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 8;
      const x = c.getContext("2d", { willReadFrequently: true });
      x.drawImage(img, 0, 0, 8, 8);
      const d = x.getImageData(0, 0, 8, 8).data;
      let best = null, bestScore = -1, sum = [0, 0, 0], n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const score = (mx - mn) * (0.4 + mx / 425);
        sum[0] += r; sum[1] += g; sum[2] += b; n++;
        if (score > bestScore) { bestScore = score; best = [r, g, b]; }
      }
      if (!n) return;
      const rgb = bestScore > 40 ? best : sum.map((v) => Math.round(v / n));
      set(`rgb(${rgb.join(" ")})`);
    } catch {} // keeps the accent glow
  }

  function icon(item) {
    const box = el("span", "nt-icon");
    if (item.icon) {
      const img = el("img");
      img.alt = "";
      img.decoding = "async";
      if (/^data:/i.test(item.icon)) img.onload = () => iconColour(img, item.host, box);
      img.src = item.icon;
      img.onerror = () => img.replaceWith(letter(item.host));
      box.append(img);
    } else box.append(letter(item.host));
    return box;
  }

  function xButton(title, onClick) {
    const x = el("button", "nt-x");
    x.type = "button";
    x.title = title;
    x.setAttribute("aria-label", title);
    x.innerHTML = X_ICON;
    x.onclick = (e) => { e.preventDefault(); e.stopPropagation(); onClick(); };
    return x;
  }

  // ---------- Shortcuts: your own (+) first, then the most visited ----------

  function tile(site, i) {
    const a = el("a", "nt-tile");
    a.href = site.url;
    a.title = `${site.title}\n${site.url}`;
    a.style.setProperty("--i", i);
    if (glowCache.has(site.host)) a.style.setProperty("--glow", glowCache.get(site.host));
    const box = icon(site);
    box.dataset.lg = "chip"; // a small piece of glass, tinted by the site's own colour (newtab.css)
    a.append(box, el("span", "nt-label", siteName(site)),
      xButton(site.pinned ? `Remove ${site.host}` : `Don't show ${site.host}`, () => (site.pinned ? unpin(site, a) : hide(site, a))));
    return a;
  }

  function addTile(i) {
    const b = el("button", "nt-tile nt-tile-add");
    b.type = "button";
    b.title = "Add a shortcut";
    b.setAttribute("aria-label", b.title);
    b.style.setProperty("--i", i);
    b.innerHTML = '<span class="nt-icon"><svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12"></path></svg></span><span class="nt-label">Add</span>';
    b.onclick = (e) => { e.stopPropagation(); openAdd(); };
    return b;
  }

  // Tiles that stay keep their element, and with it their glass (a new one shows plain frost until its
  // lens is cut), and glide to their new place when one before them goes or comes.
  let tilesDrawn = false;
  function renderTiles(sites) {
    const box = $("nt-tiles");
    const old = new Map([...box.children].filter((n) => !n.classList.contains("is-leaving")).map((n) => [n.dataset.key, n]));
    const was = new Map([...old].map(([k, n]) => [k, n.getBoundingClientRect()]));
    const list = sites.map((site, i) => {
      const k = JSON.stringify([site.url, site.title, site.icon, !!site.pinned]);
      const n = old.get(k) ?? tile(site, i);
      n.dataset.key = k;
      n.style.setProperty("--i", i);
      return n;
    });
    if (sites.length < 10) {
      const n = old.get("add") ?? addTile(sites.length);
      n.dataset.key = "add";
      n.style.setProperty("--i", sites.length);
      list.push(n);
    }
    $("nt-tiles-empty").hidden = sites.length > 0;
    if (list.length === box.childElementCount && list.every((n, i) => n === box.children[i])) return;
    box.classList.toggle("is-settled", tilesDrawn);
    tilesDrawn = true;
    box.replaceChildren(...list);
    if (reduced || !was.size) return;
    for (const [k, r] of was) {
      const n = old.get(k);
      if (!n.isConnected) continue;
      const b = n.getBoundingClientRect(), dx = r.left - b.left, dy = r.top - b.top;
      if (Math.abs(dx) + Math.abs(dy) > 1) n.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 520, easing: spring });
    }
  }

  function openAdd() {
    const f = $("nt-add-form");
    f.classList.remove("is-above");
    f.hidden = false;
    // No room under the shortcuts: it opens upwards, over the bar.
    f.classList.toggle("is-above", $("nt-tiles").getBoundingClientRect().bottom + f.offsetHeight + 20 > innerHeight);
    $("nt-add-url").value = "";
    $("nt-add-name").value = "";
    $("nt-add-url").focus();
  }
  $("nt-add-cancel").onclick = () => { $("nt-add-form").hidden = true; };
  $("nt-add-form").onsubmit = (e) => {
    e.preventDefault();
    const url = $("nt-add-url").value.trim();
    if (!url) { $("nt-add-url").focus(); return; }
    api("add-site", { url, title: $("nt-add-name").value.trim() }).then((r) => {
      if (r.error) { toast("That doesn't look like a web address."); return; }
      $("nt-add-form").hidden = true;
      renderTiles(r.sites);
    }).catch(() => toast("Couldn't add that shortcut."));
  };
  document.addEventListener("click", (e) => { const f = $("nt-add-form"); if (!f.hidden && !e.composedPath().includes(f)) f.hidden = true; });

  let toastTimer;
  function toast(text, undo) {
    $("nt-toast-text").textContent = text;
    $("nt-toast").classList.remove("is-leaving");
    $("nt-toast").hidden = false;
    $("nt-undo").hidden = !undo;
    $("nt-undo").onclick = () => { hideToast(); undo?.(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, 6000);
  }
  // Exits fade out (fx-motion.css .is-leaving) before the toast is hidden.
  function hideToast() {
    const t = $("nt-toast");
    clearTimeout(toastTimer);
    if (t.hidden) return;
    if (reduced) { t.hidden = true; return; }
    t.classList.add("is-leaving");
    toastTimer = setTimeout(() => { t.hidden = true; t.classList.remove("is-leaving"); }, 170);
  }

  function hide(site, node) {
    node.classList.add("is-leaving");
    api("hide", { host: site.host }).then((r) => setTimeout(() => renderTiles(r.sites), 180)).catch(() => node.classList.remove("is-leaving"));
    toast(`${site.host} won't show here`, () => api("unhide", { host: site.host }).then((r) => renderTiles(r.sites)).catch(() => {}));
  }
  function unpin(site, node) {
    node.classList.add("is-leaving");
    api("remove-site", { host: site.host }).then((r) => setTimeout(() => renderTiles(r.sites), 180)).catch(() => node.classList.remove("is-leaving"));
    toast(`Removed ${siteName(site)}`, () => api("add-site", { url: site.url, title: site.title === site.host ? "" : site.title }).then((r) => renderTiles(r.sites)).catch(() => {}));
  }

  // ---------- Glance: a running timer, what's playing (only what exists) ----------

  let glance = null;
  const fmtLeft = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60; return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`; };
  const GLANCE_ICON = {
    timer: '<svg viewBox="0 0 36 36" aria-hidden="true"><circle class="trk" cx="18" cy="18" r="15"></circle><circle class="arc" cx="18" cy="18" r="15" pathLength="100"></circle></svg>',
    media: '<span class="nt-eq"><i></i><i></i><i></i></span>',
  };
  // Each kind has one card, made when it is first needed and updated from then on: a new element would
  // have to have its glass cut again every time.
  function glanceCard(kind, label, value) {
    let c = $("nt-glance").querySelector(`.nt-gl-${kind}`);
    if (!c) {
      c = el("div", `nt-gl nt-gl-${kind}`);
      c.dataset.lg = "bar";
      const ic = el("span", "nt-gl-icon");
      ic.innerHTML = GLANCE_ICON[kind];
      const text = el("span", "nt-gl-text");
      text.append(el("span", "nt-gl-label"), el("span", "nt-gl-value"));
      c.append(ic, text);
    }
    c.querySelector(".nt-gl-label").textContent = label;
    c.querySelector(".nt-gl-value").textContent = value;
    return c;
  }
  function renderGlance() {
    const box = $("nt-glance");
    const g = glance ?? {};
    const on = !!widgets.glance;
    const cards = [];
    if (g.timer) {
      const left = g.timer.paused ? g.timer.left : g.timer.endsAt - Date.now();
      const c = glanceCard("timer", g.timer.paused ? `${g.timer.label} · paused` : g.timer.label, `${fmtLeft(left)} left`);
      c.querySelector(".arc").style.strokeDasharray = `${Math.max(0, Math.min(100, (left / g.timer.total) * 100))} 100`;
      cards.push(c);
    }
    if (g.media) {
      const c = glanceCard("media", g.media.playing ? "Now playing" : "Paused", g.media.artist ? `${g.media.title} · ${g.media.artist}` : g.media.title);
      c.classList.toggle("is-paused", !g.media.playing);
      cards.push(c);
    }
    for (const c of [...box.children]) if (!cards.includes(c)) c.remove();
    cards.forEach((c, i) => { c.style.setProperty("--i", i); if (box.children[i] !== c) box.insertBefore(c, box.children[i] ?? null); });
    box.hidden = !on || !cards.length;
  }
  function tickGlance() {
    const t = glance?.timer;
    if (!t || t.paused || $("nt-glance").hidden) return;
    const left = t.endsAt - Date.now();
    const v = $("nt-glance").querySelector(".nt-gl-timer .nt-gl-value");
    if (v) v.textContent = `${fmtLeft(left)} left`;
    const arc = $("nt-glance").querySelector(".nt-gl-timer .arc");
    if (arc) arc.style.strokeDasharray = `${Math.max(0, Math.min(100, (left / t.total) * 100))} 100`;
    if (left <= 0) loadGlance();
  }
  function loadGlance() { if (widgets.glance && key) api("glance").then((r) => { glance = r.glance; renderGlance(); }).catch(() => {}); }
  setInterval(() => { if (!asleep()) tickGlance(); }, 1000);
  setInterval(() => { if (!asleep()) loadGlance(); }, 15000);

  // ---------- Bookmarks ----------

  function renderBookmarks(list) {
    $("nt-bookmarks").replaceChildren(...list.map((b) => {
      const a = el("a", "nt-chip");
      a.href = b.url;
      a.title = `${b.title}\n${b.url}`;
      a.append(icon(b), el("span", "nt-chip-text", b.title), xButton("Remove bookmark", () => {
        a.classList.add("is-leaving");
        api("unbookmark", { url: b.url }).then((r) => setTimeout(() => renderBookmarks(r.bookmarks), 160)).catch(() => a.classList.remove("is-leaving"));
        toast("Bookmark removed");
      }));
      return a;
    }));
    $("nt-bookmarks-empty").hidden = list.length > 0;
  }

  // ---------- Jump back in ----------

  function renderRecent(list) {
    $("nt-recent").replaceChildren(...list.map((r) => {
      const li = el("li");
      const a = el("a");
      a.href = r.url;
      a.title = r.url;
      const text = el("span", "nt-list-text");
      text.append(el("span", "nt-list-title", r.title), el("span", "nt-list-host", r.host));
      a.append(icon(r), text);
      if (r.kind === "closed") a.append(el("span", "nt-tag", "Closed"));
      li.append(a);
      return li;
    }));
    $("nt-recent-empty").hidden = list.length > 0;
  }

  // ---------- Weather (Open-Meteo, fetched by the app; only when the card is on) ----------

  // WMO weather codes → a word and an icon.
  function describeWeather(code, day) {
    if (code === 0) return [day ? "Clear sky" : "Clear night", day ? "sun" : "moon"];
    if (code <= 2) return ["Partly cloudy", day ? "sun-cloud" : "cloud"];
    if (code === 3) return ["Overcast", "cloud"];
    if (code <= 48) return ["Foggy", "fog"];
    if (code <= 67 || (code >= 80 && code <= 82)) return [code >= 61 || code >= 80 ? "Rain" : "Drizzle", "rain"];
    if (code <= 77 || code === 85 || code === 86) return ["Snow", "snow"];
    if (code >= 95) return ["Thunderstorm", "storm"];
    return ["Cloudy", "cloud"];
  }
  const CLOUD = '<path class="cloud" d="M20 46h26a10 10 0 0 0 0-20 14 14 0 0 0-27-3A9.5 9.5 0 0 0 20 46z"/>';
  const WX = {
    sun: '<circle class="sun" cx="32" cy="32" r="13"/>',
    moon: '<path class="sun" d="M40 14a18 18 0 1 0 10 30 15 15 0 0 1-10-30z"/>',
    "sun-cloud": `<circle class="sun" cx="40" cy="22" r="11"/>${CLOUD}`,
    cloud: CLOUD,
    fog: `${CLOUD}<path class="fog" d="M14 52h36M20 58h26"/>`,
    rain: `${CLOUD}<path class="drop" d="M24 52l-3 7M34 52l-3 7M44 52l-3 7"/>`,
    snow: `${CLOUD}<path class="flake" d="M24 54v6M21 57h6M38 54v6M35 57h6"/>`,
    storm: `${CLOUD}<path class="bolt" d="M34 44l-8 12h7l-3 9 10-14h-7l3-7z"/>`,
  };

  function renderWeather(w, city) {
    const box = $("nt-weather");
    box.replaceChildren();
    if (!city) {
      const p = el("p", "nt-empty", "Add your city to see the weather here.");
      box.append(p);
      $("nt-city-form").hidden = false;
      return;
    }
    if (!w) { box.append(el("p", "nt-empty", `Couldn't load the weather for ${city}. It needs an internet connection.`)); return; }
    const [word, kind] = describeWeather(w.code ?? 3, w.day);
    const ic = el("span");
    ic.innerHTML = `<svg class="nt-wx-icon" viewBox="0 0 64 64" aria-hidden="true">${WX[kind]}</svg>`;
    const info = el("div");
    const unit = w.unit?.replace(/[^°CF]/g, "") || "°";
    info.append(
      el("div", "nt-wx-temp", `${Math.round(w.temp)}${unit}`),
      el("div", "nt-wx-desc", `${word} · ${w.city}`),
      el("div", "nt-wx-meta", `H ${Math.round(w.max)}° · L ${Math.round(w.min)}° · feels ${Math.round(w.feels)}°`),
    );
    box.append(ic.firstElementChild, info);
  }

  let city = null;
  function loadWeather() {
    if (!widgets.weather) return;
    if (!city) { renderWeather(null, null); return; }
    api("weather").then((r) => renderWeather(r.weather, city)).catch(() => renderWeather(null, city));
  }
  $("nt-city-edit").onclick = () => {
    const f = $("nt-city-form");
    f.hidden = !f.hidden;
    if (!f.hidden) { $("nt-city").value = city ?? ""; $("nt-city").focus(); }
  };
  $("nt-city-form").onsubmit = (e) => {
    e.preventDefault();
    const v = $("nt-city").value.trim();
    $("nt-weather").replaceChildren(el("p", "nt-empty", "Finding it…"));
    api("city", { v }).then((r) => {
      city = r.city;
      if (v && !city) { renderWeather(null, null); toast(r.error ? "No internet connection, so the city couldn't be found." : `Couldn't find "${v}".`); return; }
      $("nt-city-form").hidden = !!city;
      loadWeather();
    }).catch(() => renderWeather(null, null));
  };

  // ---------- Ask Ghost-Prime (the card) ----------

  const IDEAS = ["Summarize today's top news", "Find a recipe for dinner", "Compare prices for headphones", "Plan a weekend in Kigali"];
  $("nt-ask-ideas").replaceChildren(...IDEAS.map((t) => {
    const b = el("button", "nt-idea", t);
    b.type = "button";
    b.onclick = () => { $("nt-ask-q").value = t; $("nt-ask-q").focus(); };
    return b;
  }));
  function ask() {
    const v = $("nt-ask-q").value.trim();
    if (!v) { $("nt-ask-q").focus(); return; }
    const card = $("nt-ask").closest(".nt-card");
    card.classList.remove("is-sent"); void card.offsetWidth; card.classList.add("is-sent");
    api("ask", { v }).then(() => { $("nt-ask-q").value = ""; }).catch(() => toast("Couldn't reach Ghost-Prime."));
  }
  $("nt-ask").onsubmit = (e) => { e.preventDefault(); ask(); };
  $("nt-ask-q").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } };

  // ---------- Quick note (saved as you type) ----------

  let noteTimer;
  $("nt-note").oninput = () => {
    $("nt-note-state").textContent = "Saving…";
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => api("note", { v: $("nt-note").value })
      .then(() => { $("nt-note-state").textContent = "Saved"; })
      .catch(() => { $("nt-note-state").textContent = "Not saved"; }), 500);
  };

  // ---------- Widgets on/off ----------

  const NAMES = { shortcuts: "Shortcuts", glance: "At a glance (timer, music)", weather: "Weather", bookmarks: "Bookmarks", ask: "Ask Ghost-Prime card", recent: "Jump back in", note: "Quick note", ghost: "Ghost companion" };
  let widgets = { shortcuts: true };
  const cards = [...document.querySelectorAll(".nt-card[data-w]")];

  function applyWidgets() {
    document.querySelector(".nt-shortcuts").hidden = !widgets.shortcuts;
    for (const c of cards) c.hidden = !widgets[c.dataset.w];
    window.gpCompanion?.setVisible(widgets.ghost !== false); // not a card: the ghost in the corner (nt-companion.js)
    $("nt-dash").classList.toggle("is-empty", !cards.some((c) => !c.hidden));
    root.classList.toggle("has-dash", cards.some((c) => !c.hidden));
    cards.filter((c) => !c.hidden).forEach((c, i) => c.style.setProperty("--i", i + 6));
    renderGlance();
  }

  function renderPanel() {
    $("nt-panel-list").replaceChildren(...Object.keys(NAMES).map((id) => {
      const label = el("label", "nt-switch");
      const input = el("input");
      input.type = "checkbox";
      input.checked = !!widgets[id];
      input.onchange = () => {
        widgets[id] = input.checked;
        applyWidgets();
        if (id === "weather" && input.checked) loadWeather();
        if (id === "glance" && input.checked) loadGlance();
        api("widgets", { v: JSON.stringify({ [id]: input.checked }) }).catch(() => {});
      };
      label.append(el("span", null, NAMES[id]), input);
      return label;
    }));
  }

  // ---------- Customize: clock styles (live previews), format, greeting, motion ----------

  // A row of choices (.lg-seg). Its buttons are made once and only their state changes, so the lens under
  // the chosen one can glide over (liquid-glass.css).
  function choices(box, list, value, pick) {
    if (!box.childElementCount) {
      box.replaceChildren(...list.map(([v, label]) => {
        const b = el("button", null, label);
        b.type = "button";
        b.dataset.v = v;
        b.setAttribute("role", "radio");
        b.onclick = () => pick(v);
        return b;
      }));
    }
    for (const b of box.children) b.setAttribute("aria-checked", String(b.dataset.v === value));
  }

  const previews = new Map();
  function renderClockOptions() {
    const box = $("nt-clock-styles");
    if (!box.childElementCount) {
      box.replaceChildren(...STYLES.map(([id, label]) => {
        const b = el("button", "nt-style");
        b.type = "button";
        b.dataset.style = id;
        b.setAttribute("role", "radio");
        const face = el("span", "nt-style-face");
        const t = el("span", "nt-time nt-mini");
        face.append(t);
        previews.set(id, window.gpClock.create(t, { mini: true }));
        b.append(face, el("span", "nt-style-name", label));
        b.onclick = () => setPrefs({ clockStyle: id });
        return b;
      }));
    }
    for (const b of box.children) b.setAttribute("aria-checked", String(b.dataset.style === prefs.clockStyle));
    choices($("nt-hours"), [["auto", "Auto"], ["12", "12-hour"], ["24", "24-hour"]], prefs.hours, (v) => setPrefs({ hours: v }));
    $("nt-opt-seconds").checked = !!prefs.seconds;
    $("nt-opt-greeting").checked = !!prefs.greeting;
    $("nt-opt-parallax").checked = !!prefs.parallax;
    $("nt-opt-particles").checked = !!prefs.particles;
    $("nt-rm-note").hidden = !reduced;
    renderClockPreviews(now());
  }
  function renderClockPreviews(d) {
    for (const [id, c] of previews) c.render(d, { style: id, h24: use24(), seconds: false, animate: false });
  }
  $("nt-opt-seconds").onchange = () => setPrefs({ seconds: $("nt-opt-seconds").checked });
  $("nt-opt-greeting").onchange = () => setPrefs({ greeting: $("nt-opt-greeting").checked });
  $("nt-opt-parallax").onchange = () => setPrefs({ parallax: $("nt-opt-parallax").checked });
  $("nt-opt-particles").onchange = () => setPrefs({ particles: $("nt-opt-particles").checked });

  function togglePanel(open = $("nt-panel").hidden) {
    $("nt-panel").hidden = !open;
    $("nt-customize").setAttribute("aria-expanded", String(open));
    root.classList.toggle("is-customizing", open);
    if (open) { renderPanel(); renderWalls(); renderClockOptions(); }
  }
  $("nt-customize").onclick = (e) => { e.stopPropagation(); togglePanel(); };
  $("nt-panel-close").onclick = () => togglePanel(false);
  // composedPath: a button the click itself redrew (12-hour, a style) is no longer inside the sheet.
  document.addEventListener("click", (e) => { if (!$("nt-panel").hidden && !e.composedPath().includes($("nt-panel"))) togglePanel(false); });

  // ---------- Wallpaper switcher ----------

  let walls = [];
  let currentWall = "ghost";
  const PEN = '<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 19.5l1-4L15.8 5.2a1.8 1.8 0 012.5 0l.5.5a1.8 1.8 0 010 2.5L8.5 18.5z"></path></svg>';

  function afterWallpaper(r) {
    walls = r.wallpapers ?? walls;
    currentWall = r.wallpaper?.id ?? currentWall;
    shownWall = null; // force a redraw
    applyWallpaper(r.wallpaper);
    renderWalls();
  }

  function renderWalls() {
    $("nt-wall-list").replaceChildren(...walls.map((w) => {
      const b = el("button", "nt-sw");
      b.type = "button";
      b.dataset.id = w.id;
      b.title = w.label;
      b.setAttribute("aria-label", `Wallpaper: ${w.label}`);
      b.classList.toggle("is-on", w.id === currentWall);
      if (w.id === "ghost") { // the silk itself, small
        const g = el("span", "lg-wall");
        g.append(el("i", "w1"), el("i", "w2"));
        b.append(g);
      } else if (w.gradient) {
        const g = el("span", "gp-wall");
        window.gpGradient.apply(g, w.gradient, { day: theme === "day" });
        b.append(g);
        const pen = el("button", "nt-sw-edit");
        pen.type = "button";
        pen.title = `Edit ${w.label}`;
        pen.setAttribute("aria-label", pen.title);
        pen.innerHTML = PEN;
        pen.onclick = (e) => { e.stopPropagation(); openEditor(w.gradient); };
        b.append(pen);
      } else if (w.video) { // a saved video wallpaper: its thumbnail
        const g = el("span", "gp-wall");
        g.dataset.wp = "image";
        g.style.backgroundImage = `url("${w.thumb}")`;
        b.append(g, el("span", "nt-sw-tag", "Video"));
        b.classList.toggle("is-on", currentWall === "video" && w.id === `video:${currentVideo}`);
      } else if (!/^(ghost|image|live-)/.test(w.id)) {
        const g = el("span", "gp-wall");
        g.dataset.wp = w.preview ?? w.id; // Daily shows today's pick
        b.append(g);
      }
      if (w.id === "daily") b.append(el("span", "nt-sw-tag", "Daily"));
      if (w.id.startsWith("live-")) b.append(el("span", "nt-sw-tag", "Live"));
      b.onclick = () => api("set-wallpaper", { v: w.id }).then(afterWallpaper).catch(() => {});
      return b;
    }));
  }

  // ---------- Gradient editor ----------

  const PALETTES = [
    ["Kigali Sunset", ["#ff5e3a", "#ff2a68", "#6a11cb", "#1a0b2e"]],
    ["Lake Kivu", ["#00c6ff", "#0072ff", "#00e0b0", "#02111f"]],
    ["Neon", ["#ff00e5", "#7a00ff", "#00f0ff", "#0b0016"]],
    ["Forest", ["#a8e063", "#2f7a3b", "#0f3d2e", "#04140e"]],
    ["Candy", ["#ff9a9e", "#fad0c4", "#a18cd1", "#fbc2eb"]],
    ["Ember", ["#ffb347", "#ff3c00", "#8b0000", "#120202"]],
    ["Imigongo", ["#c0392b", "#f5e6c8", "#7b241c", "#111111"]],
    ["Mono", ["#ffffff", "#8a8a8a", "#2b2b2b", "#000000"]],
  ];
  const GSTYLES = [["aurora", "Aurora"], ["mesh", "Mesh"], ["linear", "Linear"], ["radial", "Radial"]];
  let draft = null;

  function preview() {
    shownWall = null;
    applyWallpaper({ id: draft.id || "custom-preview", gradient: draft });
    $("nt-grad-angle-row").hidden = draft.style !== "linear";
    $("nt-grad-angle-out").textContent = `${draft.angle}°`;
    $("nt-grad-int-out").textContent = `${Math.round(draft.intensity * 100)}%`;
    // How far each slider's well is filled with the accent (newtab.css).
    $("nt-grad-angle").style.setProperty("--v", draft.angle / 360);
    $("nt-grad-int").style.setProperty("--v", (draft.intensity * 100 - 30) / 70);
  }

  function renderColors() {
    const box = $("nt-grad-colors");
    box.replaceChildren(...draft.colors.map((c, i) => {
      const wrap = el("span", "nt-color");
      const input = el("input");
      input.type = "color";
      input.value = c;
      input.setAttribute("aria-label", `Colour ${i + 1}`);
      input.oninput = () => { draft.colors[i] = input.value; preview(); };
      wrap.append(input);
      if (draft.colors.length > 2) {
        const x = el("button");
        x.type = "button";
        x.title = "Remove colour";
        x.setAttribute("aria-label", x.title);
        x.innerHTML = X_ICON;
        x.onclick = () => { draft.colors.splice(i, 1); renderColors(); preview(); };
        wrap.append(x);
      }
      return wrap;
    }));
    if (draft.colors.length < 4) {
      const add = el("button", "nt-color-add");
      add.type = "button";
      add.title = "Add a colour";
      add.setAttribute("aria-label", add.title);
      add.innerHTML = '<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>';
      add.onclick = () => { draft.colors.push(draft.colors[draft.colors.length - 1]); renderColors(); preview(); };
      box.append(add);
    }
  }

  function renderStyle() {
    choices($("nt-grad-style"), GSTYLES, draft.style, (id) => { draft.style = id; renderStyle(); preview(); });
  }

  $("nt-grad-palettes").replaceChildren(...PALETTES.map(([name, colors]) => {
    const b = el("button", "nt-pal");
    b.type = "button";
    b.title = name;
    b.setAttribute("aria-label", `Palette: ${name}`);
    b.style.background = `linear-gradient(135deg, ${colors.join(", ")})`;
    b.onclick = () => {
      draft.colors = [...colors];
      if (!draft.id && (!draft.name || PALETTES.some(([n]) => n === draft.name))) { draft.name = name; $("nt-grad-name").value = name; }
      renderColors();
      preview();
    };
    return b;
  }));

  function openEditor(g) {
    draft = g ? { ...g, colors: [...g.colors] } : { id: null, name: "", style: "aurora", colors: ["#ff5e3a", "#ff2a68", "#6a11cb", "#1a0b2e"], angle: 135, intensity: 0.85, motion: true };
    $("nt-grad-title").textContent = g ? "Edit gradient" : "New gradient";
    $("nt-grad-delete").hidden = !g;
    $("nt-grad-name").value = draft.name;
    $("nt-grad-angle").value = draft.angle;
    $("nt-grad-int").value = Math.round(draft.intensity * 100);
    $("nt-grad-motion").checked = draft.motion;
    renderColors();
    renderStyle();
    togglePanel(false);
    $("nt-grad").hidden = false;
    preview();
  }

  function closeEditor(restore) {
    $("nt-grad").hidden = true;
    if (restore) { shownWall = null; load(); }
    draft = null;
  }

  $("nt-grad-new").onclick = () => openEditor(null);
  // A video from the PC (electron/video-wallpaper.js): the app shows the file dialog and the page reloads with it.
  $("nt-video-new").onclick = () => api("choose-video").then(afterWallpaper).catch(() => {});
  $("nt-grad-angle").oninput = () => { draft.angle = +$("nt-grad-angle").value; preview(); };
  $("nt-grad-int").oninput = () => { draft.intensity = +$("nt-grad-int").value / 100; preview(); };
  $("nt-grad-motion").onchange = () => { draft.motion = $("nt-grad-motion").checked; preview(); };
  $("nt-grad-name").oninput = () => { draft.name = $("nt-grad-name").value; };
  $("nt-grad-close").onclick = $("nt-grad-cancel").onclick = () => closeEditor(true);
  $("nt-grad-save").onclick = () => {
    api("save-gradient", { v: JSON.stringify(draft) }).then((r) => {
      if (!r.id) { toast("That gradient couldn't be saved."); return; }
      closeEditor(false);
      afterWallpaper(r);
      toast(`Saved "${walls.find((w) => w.id === r.id)?.label ?? "gradient"}" as your wallpaper`);
    }).catch(() => toast("That gradient couldn't be saved."));
  };
  $("nt-grad-delete").onclick = () => {
    const id = draft?.id;
    if (!id) return;
    api("delete-gradient", { id }).then((r) => { closeEditor(false); afterWallpaper(r); toast("Gradient deleted"); }).catch(() => {});
  };
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("nt-grad").hidden) closeEditor(true); });

  // ---------- Dashboard cards tilt a touch towards the pointer ----------
  // (The light that follows it is the material's own, liquid-glass.js.)

  for (const c of cards) {
    c.addEventListener("pointermove", (e) => {
      if (reduced) return;
      const r = c.getBoundingClientRect();
      c.classList.add("is-tilting");
      c.style.setProperty("--ry", `${((e.clientX - r.left) / r.width - 0.5) * 4}deg`);
      c.style.setProperty("--rx", `${(0.5 - (e.clientY - r.top) / r.height) * 3}deg`);
    });
    c.addEventListener("pointerleave", () => {
      c.classList.remove("is-tilting");
      c.style.setProperty("--rx", "0deg");
      c.style.setProperty("--ry", "0deg");
    });
  }

  // ---------- Parallax: the wallpaper and the clock drift a few pixels with the pointer ----------

  // --px and --py are written on each thing that moves and are not inherited (newtab.css): inherited from the
  // page, they made every element work out its style anew for every frame.
  const movers = [root, ...root.querySelectorAll(":scope > .gp-wall, :scope > .lg-wall, .nt-hero")];
  let px = 0, py = 0, tx = 0, ty = 0, pRaf = 0, pAt = 0, parallaxOn = false;
  function parallaxFrame(t) {
    pRaf = 0;
    const part = 1 - 0.92 ** Math.min(3, (t - pAt) / 16.7); // the same pace on a 60 Hz and a 144 Hz screen
    pAt = t;
    px += (tx - px) * part;
    py += (ty - py) * part;
    for (const el of movers) { el.style.setProperty("--px", px.toFixed(4)); el.style.setProperty("--py", py.toFixed(4)); }
    if (Math.abs(tx - px) > 0.004 || Math.abs(ty - py) > 0.004) pRaf = requestAnimationFrame(parallaxFrame); // (less is under a tenth of a pixel)
  }
  document.addEventListener("pointermove", (e) => {
    if (!parallaxOn || asleep()) return;
    tx = (e.clientX / innerWidth) * 2 - 1;
    ty = (e.clientY / innerHeight) * 2 - 1;
    pRaf ||= requestAnimationFrame(parallaxFrame);
  }, { passive: true });
  function setParallax(on) {
    parallaxOn = on;
    root.classList.toggle("is-parallax", on);
    if (!on) { tx = ty = px = py = 0; for (const el of movers) { el.style.removeProperty("--px"); el.style.removeProperty("--py"); } }
  }

  // ---------- Ambient particles (off by default): a few slow motes in the accent colour ----------

  const pc = document.querySelector(".nt-particles");
  let motes = null, mRaf = 0, mLast = 0, mColour = "255,255,255", mColourAt = 0;
  function setParticles(on) {
    pc.hidden = !on;
    if (!on) { cancelAnimationFrame(mRaf); mRaf = 0; motes = null; return; }
    const w = (pc.width = Math.round(innerWidth * Math.min(devicePixelRatio, 1.5)));
    const h = (pc.height = Math.round(innerHeight * Math.min(devicePixelRatio, 1.5)));
    motes = Array.from({ length: 38 }, () => ({ x: Math.random() * w, y: Math.random() * h, r: 0.6 + Math.random() * 1.8, v: 0.08 + Math.random() * 0.22, ph: Math.random() * 6.28 }));
    mRaf ||= requestAnimationFrame(moteFrame);
  }
  function moteFrame(t) {
    mRaf = requestAnimationFrame(moteFrame);
    if (asleep() || t - mLast < 33) return; // ~30 fps, nothing while hidden
    mLast = t;
    if (t - mColourAt > 2000) {
      mColourAt = t;
      const c = getComputedStyle(root).getPropertyValue("--gp-accent").trim();
      const x = document.createElement("canvas").getContext("2d"); x.fillStyle = c; const hex = x.fillStyle;
      if (/^#[0-9a-f]{6}$/i.test(hex)) mColour = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(",");
    }
    const ctx = pc.getContext("2d");
    ctx.clearRect(0, 0, pc.width, pc.height);
    for (const m of motes) {
      m.y -= m.v; m.x += Math.sin(t / 2400 + m.ph) * 0.12;
      if (m.y < -4) { m.y = pc.height + 4; m.x = Math.random() * pc.width; }
      const a = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(t / 900 + m.ph));
      ctx.beginPath();
      ctx.fillStyle = `rgba(${mColour},${a})`;
      ctx.shadowColor = `rgba(${mColour},.8)`;
      ctx.shadowBlur = 6;
      ctx.arc(m.x, m.y, m.r, 0, 6.283);
      ctx.fill();
    }
  }
  addEventListener("resize", () => { if (motes) setParticles(true); });

  // ---------- Readability: how bright is the wallpaper behind the clock? ----------
  // 0 (black) … 1 (white), from the image's pixels, the video's colours or what the gradient is made of.
  // The scrim and text shadows grow with how far that is from what the theme's text needs.

  const lumOf = (r, g, b) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const hexLum = (hex) => { const n = parseInt(String(hex).slice(1), 16); return lumOf((n >> 16) & 255, (n >> 8) & 255, n & 255); };
  // Perceived lightness (0..1) instead of linear luminance, so mid greys land mid-way.
  const lightness = (L) => (L <= 0.008856 ? L * 9.033 : 1.16 * Math.cbrt(L) - 0.16);
  const ease = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  let toneToken = 0, liveTimer = 0; // a new token for every wallpaper: what is still being measured then no longer counts
  let shownNeeds = [0, 0, 0, 0];
  const needOf = (l) => (theme === "day" ? ease(0.72, 0.3, l) : ease(0.3, 0.78, l));
  // parts: the same for the row of shortcuts and for the foot of the page, whose small words lie on the
  // wallpaper itself. A landscape is bright above and dark below; one number can't speak for both.
  function setTone(L, source, busy = 0, parts = {}) {
    if (!Number.isFinite(L)) return;
    const l = lightness(L);
    // (Detail alone asks for some help too, however well the brightness suits.)
    const need = Math.max(needOf(l), busy * 0.6), needs = [need, ...["mid", "low"].map((at) => Math.max(need, needOf(lightness(parts[at] ?? L)))), busy];
    // (What moves is read again and again: a hair more or less isn't worth drawing the page anew.)
    if ((source === "live" || source === "video") && source === root.dataset.toneSource && needs.every((v, i) => Math.abs(v - shownNeeds[i]) < 0.04)) return;
    shownNeeds = needs;
    ["--nt-need", "--nt-need-mid", "--nt-need-low", "--nt-busy"].forEach((name, i) => root.style.setProperty(name, needs[i].toFixed(3)));
    root.classList.toggle("is-contrast", need > 0.45);
    root.classList.toggle("is-busy", busy > 0.05);
    root.dataset.tone = l > 0.6 ? "light" : l < 0.35 ? "dark" : "mid";
    root.dataset.toneSource = source;
    window.__gpNewTabTone = { lightness: +l.toFixed(3), need: +need.toFixed(3), source };
  }
  // A picture in 48 x 27 spots: how bright it is where the words are, and how much detail it has there.
  // Null while nothing is drawn yet.
  async function readPicture(picture) {
    const bmp = await createImageBitmap(picture, { resizeWidth: 48, resizeHeight: 27, resizeQuality: "low" });
    const c = document.createElement("canvas"); c.width = 48; c.height = 27;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(bmp, 0, 0);
    const part = (left, top, w, h) => {
      const d = x.getImageData(left, top, w, h).data;
      const all = Array.from({ length: w * h }, (_, i) => lumOf(d[i * 4], d[i * 4 + 1], d[i * 4 + 2])), sorted = [...all].sort((a, b) => a - b);
      // Lean towards the spots that hurt: one bright cloud behind a digit at Night, dark woods by Day.
      const worst = sorted[Math.floor(all.length * (theme === "day" ? 0.08 : 0.92))];
      return { all, drawn: d[3] > 0, L: (all.reduce((a, b) => a + b, 0) / all.length) * 0.65 + worst * 0.35 };
    };
    // Where the clock, greeting and search sit: the middle, upper two thirds.
    const w = 28, h = 17, { all, drawn, L } = part(10, 2, w, h);
    if (!drawn) return null;
    // Detail: how much one spot differs from the next (0.03 is a sky or a beach, 0.15 a wall of posters).
    let diff = 0, n = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x + 1 < w) { diff += Math.abs(lightness(all[i]) - lightness(all[i + 1])); n++; }
      if (y + 1 < h) { diff += Math.abs(lightness(all[i]) - lightness(all[i + w])); n++; }
    }
    return { L, detail: diff / n, parts: { mid: part(8, 15, 32, 5).L, low: part(15, 23, 18, 4).L } };
  }
  function toneFromImage(url) {
    const my = toneToken;
    fetch(url).then((r) => r.blob()).then(readPicture).then((p) => {
      if (my !== toneToken) return;
      if (!p) throw new Error("an empty picture");
      setTone(p.L, "image", ease(0.05, 0.13, p.detail), p.parts);
      window.__gpNewTabTone.detail = +p.detail.toFixed(3);
    }).catch(() => { if (my === toneToken) setTone(theme === "day" ? 0.7 : 0.2, "image"); });
  }
  // A live wallpaper draws itself (ui/fx-live.js) in colours of its own: a starry sky is dark by Day too, and
  // the hills are bright at noon in the Night theme. So its picture is read like a photo: as soon as it has
  // one, and again every minute, because the hills follow the time of day. (Its detail moves about and is
  // soft, so it asks for nothing: blurring a picture that never rests would cost too much.)
  function toneFromLive() {
    clearTimeout(liveTimer);
    const my = toneToken, canvas = wall.querySelector("canvas.gp-live");
    if (!canvas || document.hidden) return; // another wallpaper took its place, or nobody is looking (then it goes on when somebody does)
    readPicture(canvas).then((p) => {
      if (my !== toneToken) return;
      if (p) setTone(p.L, "live", 0, p.parts);
      liveTimer = setTimeout(toneFromLive, p ? 60000 : 60);
    }).catch(() => {});
  }
  function toneFromGradient(g) {
    const ls = (g.colors ?? []).map(hexLum);
    const avg = ls.reduce((a, b) => a + b, 0) / Math.max(1, ls.length);
    // fx-gradient.js pulls Night towards black and Day towards white.
    setTone(theme === "day" ? 0.55 + avg * 0.45 : avg * (g.intensity ?? 0.85) * 0.55, "gradient");
  }
  // A video is read like a photo as well. That works only right after a frame was drawn (a WebGL canvas is
  // empty again later), which is when the wall calls this.
  function toneFromVideo() {
    const my = toneToken, canvas = vwall?.canvas;
    if (canvas) readPicture(canvas).then((p) => { if (p && my === toneToken) setTone(p.L, "video", ease(0.05, 0.13, p.detail), p.parts); }).catch(() => {});
  }

  // ---------- Wallpaper ----------

  // "ghost" is the silk (.lg-wall); everything else is drawn in .gp-wall, over it.
  // Which one it is comes from the app a moment after the page opens. Until then the page goes by what it
  // showed last: the silk, or the plain base colour, so a photo never follows a flash of red silk.
  const wall = root.querySelector(".gp-wall");
  const LAST = "nt-wall";
  const lastWall = () => { try { return localStorage.getItem(LAST) ?? "ghost"; } catch { return "ghost"; } };
  function showSilk(on) { root.classList.toggle("is-silk", on); }
  showSilk(lastWall() === "ghost");
  let shownWall = null, wallNow = null;
  // The same wallpaper in another theme: gradients and the readability scrim are drawn differently.
  function redrawWallpaper() {
    if (!wallNow) return;
    shownWall = null;
    applyWallpaper({ ...wallNow, accent: null }); // (the accent came with the address)
    if (!$("nt-panel").hidden) renderWalls();
  }
  let vwall = null, currentVideo = null, videoTimer = 0;
  function showVideo(v) {
    currentVideo = v?.id ?? null;
    root.classList.toggle("gp-vw-live", !!v);
    clearInterval(videoTimer);
    if (!v) { if (vwall) { vwall.destroy(); vwall = null; } return; }
    if (!window.gpVideoWall) return;
    window.gpLive?.unmount(wall);
    toneToken++;
    wall.style.backgroundImage = "";
    delete wall.dataset.motion;
    wall.dataset.wp = "video";
    // How bright it is behind the clock: told whenever its main colour changes, and asked for now and then,
    // because a black-and-white film goes from a bright scene to a dark one without any change of colour.
    // (v.pickup only says whether the accent follows the video; the words need to know either way.)
    vwall ??= window.gpVideoWall.create(wall, { maxWidth: v.maxWidth ?? 1280, fps: v.fps ?? 30, sampleMs: 4000, onColours: toneFromVideo });
    vwall.set({ ...v, pickup: true });
    vwall.sampleNow(); // another effect or another theme: what helped before may not help now
    videoTimer = setInterval(() => { if (!document.hidden) vwall?.sampleNow(); }, 10000);
    wall.classList.add("is-on");
    if (root.dataset.toneSource !== "video") setTone(theme === "day" ? 0.45 : 0.25, "video");
  }
  // Pushed by the app (electron/video-wallpaper.js): a new effect or pause state, or a colour from the video.
  window.__gpVW = (m) => {
    if (m?.accent) applyAccent(m.accent);
    if (m && m.video !== undefined) { if (m.video) { showVideo(m.video); shownWall = `video|${m.video.src}`; wallNow = { ...wallNow, id: "video", video: m.video }; } else if (vwall) { showVideo(null); shownWall = null; load(); } }
  };
  window.gpNewTabVideo = () => ({ on: !!vwall, state: vwall?.state ?? null, canvas: !!wall.querySelector("canvas.gp-vw") });
  function applyWallpaper(w) {
    wallNow = w ?? { id: "ghost" };
    const silk = (w?.id ?? "ghost") === "ghost";
    showSilk(silk);
    try { if (lastWall() !== (silk ? "ghost" : "other")) localStorage.setItem(LAST, silk ? "ghost" : "other"); } catch {}
    if (w?.accent) applyAccent(w.accent); // "Match wallpaper": the accent changes with it
    // A video wallpaper (ui/fx-video-wall.js): full strength here; its effect and pausing update in place.
    if (w?.id === "video" && w.video) { showVideo(w.video); shownWall = `video|${w.video.src}`; return; }
    showVideo(null);
    const sig = `${w?.id}|${w?.image ?? ""}|${JSON.stringify(w?.gradient ?? null)}`;
    if (sig === shownWall) return;
    shownWall = sig;
    toneToken++;
    const id = w?.id ?? "ghost";
    wall.dataset.wp = id;
    delete wall.dataset.motion;
    window.gpLive?.unmount(wall);
    if (w?.gradient) { window.gpGradient?.apply(wall, w.gradient, { day: theme === "day" }); wall.classList.add("is-on"); toneFromGradient(w.gradient); return; }
    if (id.startsWith("live-")) { wall.style.backgroundImage = ""; wall.classList.add("is-on"); window.gpLive?.mount(wall, id); setTone(theme === "day" ? 0.5 : 0.08, "live"); toneFromLive(); return; }
    if (id === "ghost") { wall.classList.remove("is-on"); wall.style.backgroundImage = ""; setTone(theme === "day" ? 0.85 : 0.04, "ghost"); return; }
    if (id !== "image") { wall.style.backgroundImage = ""; wall.classList.add("is-on"); setTone(theme === "day" ? 0.82 : 0.06, "gradient"); return; }
    // Fade in only once the image has loaded, so there's no half-drawn flash.
    const img = new Image();
    img.onload = () => { wall.style.backgroundImage = `url("${w.image}")`; wall.classList.add("is-on"); };
    img.src = w.image;
    toneFromImage(w.image);
  }

  // ---------- Data ----------

  let first = true;
  function load() {
    if (!key) return dataIn();
    api("data").then((d) => {
      greetWords = d.greeting ?? "";
      if (d.prefs) prefs = { ...prefs, ...d.prefs };
      showName(d.name ?? "");
      applyWallpaper(d.wallpaper);
      widgets = d.widgets ?? {};
      walls = d.wallpapers ?? [];
      currentWall = d.wallpaper?.id ?? "ghost";
      glance = d.glance ?? null;
      if (!$("nt-panel").hidden) { renderWalls(); renderPanel(); }
      applyWidgets();
      applyPrefs();
      renderTiles(d.sites ?? []);
      if (widgets.bookmarks) renderBookmarks(d.bookmarks ?? []);
      if (widgets.recent) renderRecent(d.recent ?? []);
      // Don't overwrite a note that is being typed in another visible copy of this page.
      if (first || document.activeElement !== $("nt-note")) $("nt-note").value = d.note ?? "";
      if (first || city !== d.city) { city = d.city; loadWeather(); }
      first = false;
      root.classList.add("is-ready");
    }).catch(() => root.classList.add("is-ready")).finally(dataIn);
  }
  let dataIn;
  const filled = new Promise((r) => { dataIn = r; });
  applyPrefs();
  schedule();
  load();
  // Opened from the app menu's "Create gradient…": go straight to the editor.
  if (/\.gradient\b/.test(location.hash)) setTimeout(() => openEditor(null), 300);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { tick(true); load(); toneFromLive(); } });

  // ---------- Entrance ----------
  // The clock settles in, then the bar and the tiles one after another. It starts once the page is complete
  // (its data, its fonts), so nothing moves aside for something that comes later, and after 450 ms whatever
  // happens. Plays on load, and again if the page first shows after being laid out at zero size (the
  // window's startup animation holds the page view back).
  document.querySelectorAll(".nt-stage .nt-enter, .nt-main > .nt-hint").forEach((n, i) => n.style.setProperty("--i", i));
  const enter = () => { root.classList.remove("is-in"); void root.offsetWidth; root.classList.add("is-in"); };
  Promise.race([Promise.all([fontsIn, filled]), new Promise((r) => setTimeout(r, 450))]).then(() => {
    if (innerWidth < 40) {
      addEventListener("resize", function once() { if (innerWidth >= 40) { removeEventListener("resize", once); enter(); } });
    } else enter();
  });
})();
