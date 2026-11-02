// The new-tab clock (ui/newtab.js): five styles drawn into one element, no libraries.
//   minimal  thin numerals, a breathing colon        bold  Bodoni display numerals
//   analog   an SVG face with sweeping hands          word  "It's half past eight"
//   flip     split-flap cards
// const c = gpClock.create(el, { mini }) → c.render(date, { style, h24, seconds, animate })
// Only the parts that changed are touched: a digit that changes blurs out and the new one rises in
// (or the card flips), unless animate is false (reduced motion, the Customize previews).
(() => {
  const SVGNS = "http://www.w3.org/2000/svg";
  const NUMS = ["twelve", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven"];
  const PHRASE = { 5: "five past", 10: "ten past", 15: "quarter past", 20: "twenty past", 25: "twenty-five past", 30: "half past",
    35: "twenty-five to", 40: "twenty to", 45: "quarter to", 50: "ten to", 55: "five to" };

  /** "It's just after half past eight": the time to the nearest five minutes, in words. → { near, phrase, hour } */
  function words(d) {
    const h = d.getHours(), m = d.getMinutes();
    const r = Math.round(m / 5) * 5;
    const near = m < r ? "almost" : m > r ? "just after" : "";
    const five = r % 60;
    let hour = r > 30 ? (h + 1) % 24 : h;
    const name = hour === 0 && five === 0 ? "midnight" : hour === 12 && five === 0 ? "noon" : NUMS[hour % 12];
    const phrase = five === 0 ? "" : PHRASE[five];
    const tail = five === 0 && !/^(midnight|noon)$/.test(name) ? " o'clock" : "";
    return { near, phrase, hour: `${name}${tail}` };
  }

  /** Hours and minutes as text: "18:34" / "6:34" with "PM". */
  function parts(d, h24) {
    const h = d.getHours(), m = d.getMinutes();
    const hh = h24 ? String(h).padStart(2, "0") : String(h % 12 || 12);
    return { text: `${hh}:${String(m).padStart(2, "0")}`, ampm: h24 ? "" : h < 12 ? "AM" : "PM" };
  }

  const span = (cls, text) => { const e = document.createElement("span"); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const svg = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const after = (ms, fn) => setTimeout(fn, ms);

  function create(el, { mini = false } = {}) {
    let built = null; // what's drawn: { style, key, ... }

    // ---------- Digital (minimal, bold): one slot per character ----------
    function digital(d, o) {
      const { text, ampm } = parts(d, o.h24);
      const key = `${o.style}|${text.length}|${!!ampm}`;
      if (built?.key !== key) {
        const digits = span("nt-digits");
        for (const ch of text) {
          if (ch === ":") digits.append(span("nt-colon", ":"));
          else { const s = span("nt-d"); s.append(span("nt-g", ch)); digits.append(s); }
        }
        el.replaceChildren(digits, ...(ampm ? [span("nt-ampm", ampm)] : []));
        built = { key, text, style: o.style };
        return;
      }
      if (built.text === text && (!ampm || el.querySelector(".nt-ampm")?.textContent === ampm)) return;
      const slots = el.querySelectorAll(".nt-d");
      let i = 0;
      [...text].forEach((ch, at) => {
        if (ch === ":") return;
        const slot = slots[i++];
        if (built.text[at] === ch) return;
        const cur = slot.querySelector(".nt-g:not(.is-out)");
        const next = span("nt-g", ch);
        if (o.animate && cur) {
          cur.classList.add("is-out");
          next.classList.add("is-in");
          slot.append(next);
          after(720, () => cur.remove());
          after(760, () => next.classList.remove("is-in"));
        } else slot.replaceChildren(next);
      });
      const ap = el.querySelector(".nt-ampm");
      if (ap) ap.textContent = ampm;
      built.text = text;
    }

    // ---------- Flip: split-flap cards ----------
    function flip(d, o) {
      const { text, ampm } = parts(d, o.h24);
      const key = `flip|${text.length}|${!!ampm}`;
      if (built?.key !== key) {
        const row = span("nt-flip");
        for (const ch of text) {
          if (ch === ":") { row.append(span("nt-colon", ":")); continue; }
          const card = span("nt-fc");
          card.append(span("nt-fc-face", ch));
          row.append(card);
        }
        el.replaceChildren(row, ...(ampm ? [span("nt-ampm", ampm)] : []));
        built = { key, text, style: "flip" };
        return;
      }
      if (built.text === text) return;
      const cards = el.querySelectorAll(".nt-fc");
      let i = 0;
      [...text].forEach((ch, at) => {
        if (ch === ":") return;
        const card = cards[i++];
        if (built.text[at] === ch) return;
        const face = card.querySelector(".nt-fc-face");
        if (!o.animate) { face.textContent = ch; return; }
        card.classList.remove("is-flip-in");
        card.classList.add("is-flip-out");
        after(170, () => { face.textContent = ch; card.classList.remove("is-flip-out"); card.classList.add("is-flip-in"); });
        after(520, () => card.classList.remove("is-flip-in"));
      });
      const ap = el.querySelector(".nt-ampm");
      if (ap) ap.textContent = ampm;
      built.text = text;
    }

    // ---------- Word clock ----------
    function word(d, o) {
      const w = words(d);
      const sig = `${w.near}|${w.phrase}|${w.hour}`;
      if (built?.style === "word" && built.sig === sig) return;
      const line = span("nt-words");
      line.append(span("nt-w-lead", "It's "));
      if (w.near) line.append(span("nt-w-near", `${w.near} `));
      if (w.phrase) line.append(span("nt-w-key", `${w.phrase} `));
      line.append(span("nt-w-hour", w.hour));
      const old = el.querySelector(".nt-words");
      if (o.animate && old && built?.style === "word") {
        old.classList.add("is-out");
        line.classList.add("is-in");
        el.append(line);
        after(700, () => old.remove());
      } else el.replaceChildren(line);
      built = { style: "word", sig, key: "word" };
    }

    // ---------- Analog: an SVG face, hands turned by transform ----------
    function analog(d, o) {
      if (built?.style !== "analog") {
        const s = svg("svg", { viewBox: "0 0 200 200", class: "nt-analog", "aria-hidden": "true" });
        s.append(svg("circle", { cx: 100, cy: 100, r: 97, class: "nt-an-face" }));
        s.append(svg("circle", { cx: 100, cy: 100, r: 97, class: "nt-an-rim" }));
        const ticks = svg("g", { class: "nt-an-ticks" });
        for (let i = 0; i < 60; i++) {
          const hourTick = i % 5 === 0;
          if (mini && !hourTick) continue;
          const main = i % 15 === 0;
          ticks.append(svg("line", { x1: 100, y1: main ? 10 : hourTick ? 12 : 12, x2: 100, y2: main ? 26 : hourTick ? 22 : 16,
            class: main ? "is-main" : hourTick ? "is-hour" : "is-min", transform: `rotate(${i * 6} 100 100)` }));
        }
        s.append(ticks);
        const hand = (cls, y2, tail, w) => svg("line", { x1: 100, y1: 100 + tail, x2: 100, y2, class: `nt-an-hand ${cls}`, "stroke-width": w });
        s.append(hand("nt-an-h", 52, 10, 6), hand("nt-an-m", 26, 12, 3.6), hand("nt-an-s", 18, 22, 1.4));
        s.append(svg("circle", { cx: 100, cy: 100, r: 4.6, class: "nt-an-pin" }), svg("circle", { cx: 100, cy: 100, r: 1.7, class: "nt-an-pin-in" }));
        el.replaceChildren(s);
        built = { style: "analog", key: "analog", h: s.querySelector(".nt-an-h"), m: s.querySelector(".nt-an-m"), s: s.querySelector(".nt-an-s") };
      }
      const ms = d.getMilliseconds(), sec = d.getSeconds() + (o.smooth ? ms / 1000 : 0), min = d.getMinutes() + sec / 60, hr = (d.getHours() % 12) + min / 60;
      built.h.style.transform = `rotate(${hr * 30}deg)`;
      built.m.style.transform = `rotate(${min * 6}deg)`;
      built.s.style.transform = `rotate(${sec * 6}deg)`;
      built.s.style.display = o.seconds ? "" : "none";
    }

    return {
      render(d, o) {
        const opts = { style: "minimal", h24: true, seconds: false, animate: true, smooth: false, ...o };
        if (built && built.style !== opts.style) built = null;
        el.dataset.style = opts.style;
        if (opts.style === "analog") analog(d, opts);
        else if (opts.style === "word") word(d, opts);
        else if (opts.style === "flip") flip(d, opts);
        else digital(d, opts);
      },
      reset() { built = null; },
    };
  }

  window.gpClock = { create, words, parts };
})();
