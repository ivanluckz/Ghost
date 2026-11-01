// Draws the Ghost-Prime agent cursor and target highlight inside the page so the
// user can see what the agent is about to do. It lives in a closed shadow root
// with pointer-events:none, so it never intercepts clicks or shows up in snapshots.
const SHOW = ({ x, y, box, label, accent, reduced }) => {
  const MARK = '<svg class="mk" viewBox="0 0 32 32"><path class="mkb" d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z"/><path fill="#0d0d0f" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"/></svg>';
  let host = document.getElementById("__ghost_prime_cursor");
  let root = host?.__root;
  if (!host) {
    host = document.createElement("div");
    host.id = "__ghost_prime_cursor";
    host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
    root = host.attachShadow({ mode: "closed" });
    host.__root = root;
    const ease = "cubic-bezier(.2,.8,.2,1)";
    root.innerHTML = `<style>
      :host { all: initial; --a: #ff1a3c; --b: #d0001f; --e: #ff4d2e; --ink: #ff8a9a; }
      .mkb { fill: var(--a); }
      .wrap { position: fixed; inset: 0; transition: opacity 400ms cubic-bezier(.22,1,.36,1); font: 600 11px/1 "Geist", system-ui, -apple-system, "Segoe UI", sans-serif; }
      .wrap.idle { opacity: 0; }
      .wrap.idle .tag { opacity: 0; }
      .box { position: fixed; left: 0; top: 0; width: 0; height: 0; border-radius: 12px; border: 2px solid var(--a); background: color-mix(in srgb, var(--a) 6%, transparent);
        box-shadow: 0 0 0 1px rgba(10,0,2,.5), inset 0 0 0 1px rgba(255,255,255,.55), 0 0 22px color-mix(in srgb, var(--a) 45%, transparent), inset 0 0 18px color-mix(in srgb, var(--a) 16%, transparent);
        opacity: 0; transition: left 420ms ${ease}, top 420ms ${ease}, width 420ms ${ease}, height 420ms ${ease}, border-radius 420ms ${ease}, opacity 250ms; }
      .box.on { opacity: 1; }
      .box::before { content: ""; position: absolute; inset: -8px; filter: drop-shadow(0 0 1px rgba(0,0,0,.55));
        background:
          linear-gradient(var(--e),var(--e)) left top / 11px 2px no-repeat, linear-gradient(var(--e),var(--e)) left top / 2px 11px no-repeat,
          linear-gradient(var(--e),var(--e)) right top / 11px 2px no-repeat, linear-gradient(var(--e),var(--e)) right top / 2px 11px no-repeat,
          linear-gradient(var(--e),var(--e)) left bottom / 11px 2px no-repeat, linear-gradient(var(--e),var(--e)) left bottom / 2px 11px no-repeat,
          linear-gradient(var(--e),var(--e)) right bottom / 11px 2px no-repeat, linear-gradient(var(--e),var(--e)) right bottom / 2px 11px no-repeat; }
      .at { position: fixed; left: 0; top: 0; width: 0; height: 0; transition: left 420ms ${ease}, top 420ms ${ease}; }
      .ptr { position: absolute; left: -4px; top: -3px; width: 26px; height: 26px; overflow: visible; transition: transform 120ms;
        filter: drop-shadow(0 1px 1.5px rgba(0,0,0,.55)) drop-shadow(0 0 8px color-mix(in srgb, var(--a) 55%, transparent)); }
      .ptr .base { fill: var(--b); stroke: #fff; stroke-width: 1.7; stroke-linejoin: round; paint-order: stroke; }
      .ptr .facet { fill: var(--e); }
      .at.press .ptr { transform: scale(.84); }
      .tag { position: absolute; left: 15px; top: 19px; display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 9px 0 4px;
        border-radius: 4px 11px 11px 11px; background: #0d0d0f; color: #fff; letter-spacing: .01em; white-space: nowrap;
        box-shadow: 0 0 0 1px color-mix(in srgb, var(--a) 70%, transparent), 0 0 0 2.5px rgba(255,255,255,.14), 0 6px 16px -4px rgba(0,0,0,.45), 0 0 14px color-mix(in srgb, var(--a) 35%, transparent);
        transition: opacity 200ms; }
      .mk { width: 14px; height: 14px; }
      .act { color: var(--ink); font-weight: 500; }
      .ripple { position: absolute; left: -22px; top: -22px; width: 44px; height: 44px; border-radius: 50%; border: 2px solid var(--a);
        box-shadow: 0 0 12px color-mix(in srgb, var(--a) 60%, transparent), inset 0 0 8px color-mix(in srgb, var(--a) 40%, transparent); animation: r 600ms cubic-bezier(.22,1,.36,1) forwards; }
      .ripple.r2 { border-color: var(--e); animation-delay: 90ms; }
      @keyframes r { 0% { transform: scale(.1); opacity: 1; } 40% { opacity: .9; } 100% { transform: scale(1); opacity: 0; } }
      /* Reduced motion (system or the app's setting): jump to the target, no trail, one static ring on click. */
      .wrap.rm .box, .wrap.rm .at { transition: none; }
      .wrap.rm .ripple { animation: none; transform: scale(.7); opacity: .85; }
      .wrap.rm .ripple.r2 { display: none; }
    </style>
    <div class="wrap idle">
      <canvas class="trail" style="position:fixed;left:0;top:0;width:100vw;height:100vh"></canvas>
      <div class="box"></div>
      <div class="at">
        <svg class="ptr" viewBox="0 0 26 26"><path class="base" d="M4 3L22 12.6L14.2 14.6L11 22.6Z"/><path class="facet" d="M4 3L22 12.6L14.2 14.6Z"/></svg>
        <div class="tag">${MARK}<span>Ghost-Prime</span><span class="act"></span></div>
      </div>
    </div>`;
    const at = root.querySelector(".at");
    at.style.left = `${innerWidth / 2}px`;
    at.style.top = `${innerHeight / 2}px`;
  }
  // The browser's accent colour (electron/main.js setAccent); custom properties pierce the shadow root.
  if (accent) for (const [k, v] of Object.entries(accent)) host.style.setProperty(`--${k}`, v);
  // Re-append so it stays above anything the page added since.
  if (host.parentNode !== document.documentElement || host.nextSibling) document.documentElement.appendChild(host);

  const wrap = root.querySelector(".wrap");
  const at = root.querySelector(".at");
  const still = !!reduced || matchMedia("(prefers-reduced-motion: reduce)").matches;
  wrap.classList.toggle("rm", still);
  wrap.classList.remove("idle");
  const from = at.getBoundingClientRect();
  at.style.left = `${x}px`;
  at.style.top = `${y}px`;

  // A fading trail behind the cursor while it glides. Drawn on a canvas sampled
  // from the cursor's animated position; its colour follows the highlight's.
  if (!still && Math.hypot(from.left - x, from.top - y) > 24) {
    const cv = root.querySelector(".trail");
    const g = cv.getContext("2d");
    const trail = (host.__trail ??= { pts: [], raf: 0 });
    const color = getComputedStyle(root.querySelector(".box")).borderTopColor;
    const dpr = devicePixelRatio || 1;
    const LIFE = 520;
    const until = performance.now() + 460;
    cv.width = innerWidth * dpr;
    cv.height = innerHeight * dpr;
    const draw = (now) => {
      if (now < until) { const r = at.getBoundingClientRect(); trail.pts.push({ x: r.left, y: r.top, t: now }); }
      trail.pts = trail.pts.filter((p) => now - p.t < LIFE);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, innerWidth, innerHeight);
      g.lineCap = "butt"; // round caps would stack into beads where segments meet
      g.strokeStyle = color;
      g.shadowColor = color;
      for (let i = 1; i < trail.pts.length; i++) {
        const a = trail.pts[i - 1];
        const p = trail.pts[i];
        // Fades with age and tapers towards the tail.
        const life = Math.min(1 - (now - p.t) / LIFE, i / trail.pts.length);
        g.globalAlpha = life * 0.6;
        g.lineWidth = 1 + life * 6;
        g.shadowBlur = 12 * life;
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(p.x, p.y);
        g.stroke();
      }
      trail.raf = trail.pts.length || now < until ? requestAnimationFrame(draw) : 0;
    };
    cancelAnimationFrame(trail.raf);
    trail.raf = requestAnimationFrame(draw);
  }
  root.querySelector(".act").textContent = label ? `· ${label}` : "";

  const b = root.querySelector(".box");
  if (box) {
    Object.assign(b.style, { left: `${box.x - 4}px`, top: `${box.y - 4}px`, width: `${box.width + 8}px`, height: `${box.height + 8}px` });
    b.classList.add("on");
  } else b.classList.remove("on");

  // Fade out when the agent has been quiet for 1.6 s, so the cursor doesn't linger over the page.
  clearTimeout(host.__idle);
  host.__idle = setTimeout(() => wrap.classList.add("idle"), 1600);
};

// Press animation + double ripple at the cursor, played as the click happens.
const CLICK = () => {
  const root = document.getElementById("__ghost_prime_cursor")?.__root;
  if (!root) return;
  const at = root.querySelector(".at");
  at.classList.add("press");
  const rings = ["ripple", "ripple r2"].map((cls) => {
    const r = document.createElement("div");
    r.className = cls;
    at.appendChild(r);
    return r;
  });
  setTimeout(() => { rings.forEach((r) => r.remove()); at.classList.remove("press"); }, 700);
};

// Fades the cursor out at once (the user took over), run in the page by main.js.
export const HIDE_POINTER = `(() => {
  const root = document.getElementById("__ghost_prime_cursor")?.__root;
  root?.querySelector(".wrap")?.classList.add("idle");
})()`;

// The accent colours the cursor is drawn in; set by the browser app, crimson otherwise.
let pointerAccent = null;
export function setPointerAccent(colors) { pointerAccent = colors; }
// The browser's "Reduce motion" setting; the page's own media query is checked too.
let pointerReduced = false;
export function setPointerMotion({ reduced }) { pointerReduced = !!reduced; }

export async function showPointer(page, { x, y, box, label }) {
  await page.evaluate(SHOW, { x, y, box, label, accent: pointerAccent, reduced: pointerReduced }).catch(() => {});
  await page.waitForTimeout(pointerReduced ? 120 : 440); // let the cursor glide (420 ms) before acting
}

export function showClick(page) {
  page.evaluate(CLICK).catch(() => {});
}
