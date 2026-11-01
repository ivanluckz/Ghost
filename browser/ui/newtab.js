// The new-tab page: clock, greeting and search, then a dashboard of liquid-glass
// widgets (shortcuts, weather, bookmarks, ask Ghost-Prime, jump back in, quick note).
// The app passes the theme in the hash (#night / #day, possibly with more after it)
// and a per-launch key in ?k=, which unlocks ghost://newtab (electron/newtab-data.js).
(() => {
  const $ = (id) => document.getElementById(id);
  const root = document.querySelector(".nt");
  const theme = /(^|[^a-z])day([^a-z]|$)/i.test(location.hash) ? "day" : "night";
  document.documentElement.dataset.theme = theme;
  root.classList.toggle("theme-day", theme === "day");
  // An accent other than crimson follows the theme: #night.violet (ui/fx-accent.css), or a
  // colour taken from the wallpaper, #night.c3366ff, whose tokens ui/accent-palette.js derives.
  function applyAccent(a) {
    for (const c of [...root.classList]) if (c.startsWith("accent-")) root.classList.remove(c);
    for (const k of [...root.style]) if (k.startsWith("--gpa-")) root.style.removeProperty(k);
    const p = a?.hex ? window.gpAccentPalette?.(a.hex) : null;
    if (p) {
      root.classList.add("accent-custom");
      for (const [k, v] of Object.entries(p.vars)) root.style.setProperty(k, v);
    } else if (/^(violet|cyan|mint|amber|rose)$/.test(a?.name ?? "")) root.classList.add(`accent-${a.name}`);
  }
  const hashHex = /\.c([0-9a-f]{6})\b/.exec(location.hash)?.[1];
  applyAccent({ name: /\.(violet|cyan|mint|amber|rose)\b/.exec(location.hash)?.[1], hex: hashHex ? `#${hashHex}` : null });
  // .rm in the hash: the app's "Reduce motion" setting (fx-motion.css styles .gp-rm).
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches || /\.rm\b/.test(location.hash);
  root.classList.toggle("gp-rm", reduced);

  const key = new URLSearchParams(location.search).get("k");
  const api = (action, params = {}) => {
    const q = new URLSearchParams({ k: key, ...params });
    return fetch(`ghost://newtab/${action}?${q}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))));
  };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const X_ICON = '<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"></path></svg>';

  // ---------- Clock and greeting ----------

  let userName = "";
  function tick() {
    const now = new Date();
    const time = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    if ($("nt-time").textContent !== time) {
      // One span per character, so only the digits that changed roll in.
      const prev = $("nt-time").dataset.t ?? "";
      $("nt-time").dataset.t = time;
      $("nt-time").replaceChildren(...[...time].map((ch, i) => {
        const span = document.createElement("span");
        span.textContent = ch;
        if (prev && prev[i] !== ch && !reduced) span.className = "nt-roll";
        return span;
      }));
      $("nt-time").dateTime = now.toISOString();
      $("nt-date").textContent = now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
      const h = now.getHours();
      $("nt-greeting").textContent = h >= 5 && h < 12 ? "Good morning" : h >= 12 && h < 18 ? "Good afternoon" : "Good evening";
    }
  }
  tick();
  setInterval(tick, 1000);

  function showName(name) {
    userName = name;
    $("nt-name").textContent = name;
    $("nt-name-wrap").hidden = !name;
    $("nt-name-edit").title = name ? "Change your name" : "Add your name";
    $("nt-name-edit").setAttribute("aria-label", $("nt-name-edit").title);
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

  // ---------- Search: the same rules as the address bar (resolveInput in electron/main.js) ----------

  function resolve(value) {
    const v = value.trim();
    if (/^([a-z][\w+.-]*:\/\/|view-source:|about:|data:)/i.test(v)) return v;
    if (/^(localhost|[\w-]+(\.[\w-]+)+|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(v)) return `https://${v}`;
    return `https://www.google.com/search?q=${encodeURIComponent(v)}`;
  }
  $("nt-search").onsubmit = (e) => {
    e.preventDefault();
    const v = $("q").value;
    if (v.trim()) location.href = resolve(v);
  };
  document.addEventListener("keydown", (e) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (e.key === "/" && !typing) { e.preventDefault(); $("q").focus(); }
    if (e.key === "Escape" && !$("nt-panel").hidden) togglePanel(false);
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

  function letter(host) {
    const span = el("span", "nt-letter", shortName(host).charAt(0).toUpperCase() || "?");
    span.style.setProperty("--h", letterHue(host));
    return span;
  }

  function icon(item) {
    const box = el("span", "nt-icon");
    if (item.icon) {
      const img = el("img");
      img.alt = "";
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

  // ---------- Shortcuts (most visited) ----------

  function tile(site) {
    const a = el("a", "nt-tile");
    a.href = site.url;
    a.title = `${site.title}\n${site.url}`;
    a.append(icon(site), el("span", "nt-label", shortName(site.host)), xButton(`Don't show ${site.host}`, () => hide(site, a)));
    return a;
  }

  function renderTiles(sites) {
    $("nt-tiles").replaceChildren(...sites.map(tile));
    $("nt-tiles-empty").hidden = sites.length > 0;
  }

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

  // ---------- Weather (Open-Meteo, fetched by the app) ----------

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

  // ---------- Ask Ghost-Prime ----------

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

  const NAMES = { shortcuts: "Shortcuts", weather: "Weather", bookmarks: "Bookmarks", ask: "Ask Ghost-Prime", recent: "Jump back in", note: "Quick note", ghost: "Ghost companion" };
  let widgets = {};
  const cards = [...document.querySelectorAll(".nt-card[data-w]")];

  function applyWidgets() {
    for (const c of cards) c.hidden = !widgets[c.dataset.w];
    window.gpCompanion?.setVisible(widgets.ghost !== false); // not a card: the ghost in the corner (nt-companion.js)
    // Paired rows (shortcuts+weather, bookmarks+ask, recent+note): a card whose partner is off spans the row.
    const pairs = [["shortcuts", "weather"], ["bookmarks", "ask"], ["recent", "note"]];
    for (const [a, b] of pairs) {
      const ca = cards.find((c) => c.dataset.w === a);
      const cb = cards.find((c) => c.dataset.w === b);
      ca.classList.toggle("is-alone", !widgets[b]);
      cb.classList.toggle("is-alone", !widgets[a]);
    }
    $("nt-dash").classList.toggle("is-empty", !cards.some((c) => !c.hidden));
    cards.filter((c) => !c.hidden).forEach((c, i) => c.style.setProperty("--i", i + 4));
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
        api("widgets", { v: JSON.stringify({ [id]: input.checked }) }).catch(() => {});
      };
      label.append(el("span", null, NAMES[id]), input);
      return label;
    }));
  }

  function togglePanel(open = $("nt-panel").hidden) {
    $("nt-panel").hidden = !open;
    $("nt-customize").setAttribute("aria-expanded", String(open));
    if (open) { renderPanel(); renderWalls(); }
  }
  $("nt-customize").onclick = (e) => { e.stopPropagation(); togglePanel(); };
  document.addEventListener("click", (e) => { if (!$("nt-panel").hidden && !$("nt-panel").contains(e.target)) togglePanel(false); });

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
      if (w.gradient) {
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
  const STYLES = [["aurora", "Aurora"], ["mesh", "Mesh"], ["linear", "Linear"], ["radial", "Radial"]];
  let draft = null;

  function preview() {
    shownWall = null;
    applyWallpaper({ id: draft.id || "custom-preview", gradient: draft });
    $("nt-grad-angle-row").hidden = draft.style !== "linear";
    $("nt-grad-angle-out").textContent = `${draft.angle}°`;
    $("nt-grad-int-out").textContent = `${Math.round(draft.intensity * 100)}%`;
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
    $("nt-grad-style").replaceChildren(...STYLES.map(([id, label]) => {
      const b = el("button", null, label);
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(draft.style === id));
      b.onclick = () => { draft.style = id; renderStyle(); preview(); };
      return b;
    }));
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

  // ---------- Liquid glass: light follows the pointer, cards tilt a touch ----------

  if (CSS.supports("backdrop-filter", "url(#nt-refract) blur(2px)") || CSS.supports("-webkit-backdrop-filter", "url(#nt-refract) blur(2px)")) {
    root.classList.add("refract");
  }
  for (const g of document.querySelectorAll(".nt-glass")) {
    g.addEventListener("pointermove", (e) => {
      const r = g.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      g.style.setProperty("--mx", `${x * 100}%`);
      g.style.setProperty("--my", `${y * 100}%`);
      g.classList.add("is-lit");
      if (!reduced && g.classList.contains("nt-card")) {
        g.classList.add("is-tilting");
        g.style.setProperty("--ry", `${(x - 0.5) * 4}deg`);
        g.style.setProperty("--rx", `${(0.5 - y) * 3}deg`);
      }
    });
    g.addEventListener("pointerleave", () => {
      g.classList.remove("is-lit", "is-tilting");
      g.style.setProperty("--rx", "0deg");
      g.style.setProperty("--ry", "0deg");
    });
  }

  // ---------- Wallpaper ----------

  const wall = root.querySelector(".gp-wall");
  let shownWall = null;
  let vwall = null, currentVideo = null;
  function showVideo(v) {
    currentVideo = v?.id ?? null;
    root.classList.toggle("gp-vw-live", !!v);
    if (!v) { if (vwall) { vwall.destroy(); vwall = null; } return; }
    if (!window.gpVideoWall) return;
    window.gpLive?.unmount(wall);
    wall.style.backgroundImage = "";
    delete wall.dataset.motion;
    wall.dataset.wp = "video";
    vwall ??= window.gpVideoWall.create(wall, { maxWidth: v.maxWidth ?? 1280, fps: v.fps ?? 30 });
    vwall.set(v);
    wall.classList.add("is-on");
  }
  // Pushed by the app (electron/video-wallpaper.js): a new effect or pause state, or a colour from the video.
  window.__gpVW = (m) => {
    if (m?.accent) applyAccent(m.accent);
    if (m && m.video !== undefined) { if (m.video) { showVideo(m.video); shownWall = `video|${m.video.src}`; } else if (vwall) { showVideo(null); shownWall = null; load(); } }
  };
  window.gpNewTabVideo = () => ({ on: !!vwall, state: vwall?.state ?? null, canvas: !!wall.querySelector("canvas.gp-vw") });
  function applyWallpaper(w) {
    if (w?.accent) applyAccent(w.accent); // "Match wallpaper": the accent changes with it
    // A video wallpaper (ui/fx-video-wall.js): full strength here; its effect and pausing update in place.
    if (w?.id === "video" && w.video) { showVideo(w.video); shownWall = `video|${w.video.src}`; return; }
    showVideo(null);
    const sig = `${w?.id}|${w?.image ?? ""}|${JSON.stringify(w?.gradient ?? null)}`;
    if (sig === shownWall) return;
    shownWall = sig;
    const id = w?.id ?? "ghost";
    wall.dataset.wp = id;
    delete wall.dataset.motion;
    window.gpLive?.unmount(wall);
    if (w?.gradient) { window.gpGradient?.apply(wall, w.gradient, { day: theme === "day" }); wall.classList.add("is-on"); return; }
    if (id.startsWith("live-")) { wall.style.backgroundImage = ""; wall.classList.add("is-on"); window.gpLive?.mount(wall, id); return; }
    if (id === "ghost") { wall.classList.remove("is-on"); wall.style.backgroundImage = ""; return; }
    if (id !== "image") { wall.style.backgroundImage = ""; wall.classList.add("is-on"); return; }
    // Fade in only once the image has loaded, so there's no half-drawn flash.
    const img = new Image();
    img.onload = () => { wall.style.backgroundImage = `url("${w.image}")`; wall.classList.add("is-on"); };
    img.src = w.image;
  }

  // ---------- Data ----------

  let first = true;
  function load() {
    if (!key) return;
    api("data").then((d) => {
      showName(d.name ?? "");
      applyWallpaper(d.wallpaper);
      widgets = d.widgets ?? {};
      walls = d.wallpapers ?? [];
      currentWall = d.wallpaper?.id ?? "ghost";
      if (!$("nt-panel").hidden) renderWalls();
      applyWidgets();
      renderTiles(d.sites ?? []);
      renderBookmarks(d.bookmarks ?? []);
      renderRecent(d.recent ?? []);
      // Don't overwrite a note that is being typed in another visible copy of this page.
      if (first || document.activeElement !== $("nt-note")) $("nt-note").value = d.note ?? "";
      if (first || city !== d.city) { city = d.city; loadWeather(); }
      first = false;
    }).catch(() => {});
  }
  load();
  // Opened from the app menu's "Create gradient…": go straight to the editor.
  if (/\.gradient\b/.test(location.hash)) setTimeout(() => openEditor(null), 300);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") load(); });

  // ---------- Entrance ----------
  // Plays on load, and again if the page first shows after being laid out at
  // zero size (the window's startup animation holds the page view back).
  document.querySelectorAll(".nt-hero > *").forEach((n, i) => n.style.setProperty("--i", i));
  document.querySelector(".nt-main > .nt-hint").style.setProperty("--i", 10);
  const enter = () => { root.classList.remove("is-in"); void root.offsetWidth; root.classList.add("is-in"); };
  if (innerWidth < 40) {
    addEventListener("resize", function once() { if (innerWidth >= 40) { removeEventListener("resize", once); enter(); } });
  } else enter();
})();
