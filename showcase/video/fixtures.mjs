// The local web pages the browser shows in the video (made-up sites, no real brands), served by
// capture.mjs on 127.0.0.1. Each has its own favicon so the vertical tab strip looks like real browsing.

const icon = (bg, glyph, fg = "#fff") => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${bg}"/><text x="16" y="22" font-family="Arial,sans-serif" font-size="17" font-weight="700" text-anchor="middle" fill="${fg}">${glyph}</text></svg>`)}`;
const shell = (title, fav, body, css = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<link rel="icon" href="${fav}"><meta name="viewport" content="width=device-width">
<style>*{box-sizing:border-box}body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d1d22;background:#fff}a{color:inherit}${css}</style></head><body>${body}</body></html>`;

export const HUBS = [
  { id: "nimbus", name: "Nimbus 4-in-1 USB-C Hub", price: 19.99, rating: 4.7, reviews: 2184, spec: "4K HDMI · 100 W PD · 2× USB-A", hue: 205 },
  { id: "arc", name: "Arc 7-in-1 Travel Hub", price: 27.5, rating: 4.5, reviews: 961, spec: "4K HDMI · SD/microSD · 100 W PD", hue: 265 },
  { id: "pebble", name: "Pebble 5-in-1 Slim Hub", price: 24.0, rating: 4.4, reviews: 1532, spec: "4K HDMI · Ethernet · 60 W PD", hue: 150 },
  { id: "titan", name: "Titan 11-in-1 Dock", price: 64.99, rating: 4.8, reviews: 407, spec: "Dual 4K · 2.5G Ethernet · 100 W", hue: 25 },
  { id: "loop", name: "Loop 3-in-1 Mini Hub", price: 12.99, rating: 3.9, reviews: 388, spec: "USB-A ×3 · no video out", hue: 330 },
  { id: "volt", name: "Volt 6-in-1 Pro Hub", price: 34.99, rating: 4.6, reviews: 1203, spec: "4K60 HDMI · SD · 100 W PD", hue: 45 },
];

const store = () => shell("Voltora · USB-C hubs", icon("#ffb020", "V", "#1a1205"), `
<header><b class="logo">⚡ Voltora</b><nav>Laptops · Phones · <u>Accessories</u> · Deals</nav><span class="cart">Cart (0)</span></header>
<main><p class="crumbs">Accessories › Hubs &amp; docks</p><h1>USB-C hubs</h1>
<div class="bar"><span>${HUBS.length} results</span><span class="sort">Sort: <b>Best match</b> ▾</span></div>
<div class="grid">${HUBS.map((h) => `<article class="p" id="${h.id}"><div class="img" style="--h:${h.hue}"><div class="dev"></div></div>
<h3>${h.name}</h3><p class="spec">${h.spec}</p><p class="stars">${"★".repeat(Math.round(h.rating))}${"☆".repeat(5 - Math.round(h.rating))} <small>${h.rating} (${h.reviews.toLocaleString("en")})</small></p>
<p class="price">$${h.price.toFixed(2)}</p><button>Add to cart</button></article>`).join("")}</div></main>`,
`header{display:flex;align-items:center;gap:28px;padding:16px 36px;background:#111014;color:#fff}.logo{font-size:20px;color:#ffb020}nav{opacity:.8;font-size:14px}.cart{margin-left:auto;font-size:14px}
main{max-width:1120px;margin:0 auto;padding:18px 36px 60px}.crumbs{color:#888;font-size:13px;margin:6px 0}h1{font-size:30px;margin:4px 0 10px}
.bar{display:flex;justify-content:space-between;color:#666;font-size:14px;border-bottom:1px solid #eee;padding-bottom:10px;margin-bottom:18px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}.p{border:1px solid #ececf0;border-radius:14px;padding:14px;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.04)}
.img{height:120px;border-radius:10px;background:radial-gradient(circle at 30% 30%,hsl(var(--h) 80% 92%),hsl(var(--h) 60% 80%));display:grid;place-items:center}
.dev{width:110px;height:34px;border-radius:9px;background:linear-gradient(180deg,hsl(var(--h) 15% 35%),hsl(var(--h) 15% 18%));box-shadow:0 8px 16px rgba(0,0,0,.25),inset 0 1px 0 rgba(255,255,255,.25)}
h3{font-size:16px;margin:12px 0 2px}.spec{color:#777;font-size:13px;margin:0}.stars{color:#f5a524;margin:6px 0 0;font-size:14px}.stars small{color:#888}
.price{font-size:22px;font-weight:700;margin:6px 0 10px}button{width:100%;padding:9px;border:0;border-radius:9px;background:#ffb020;font-weight:700;cursor:pointer}`);

const notes = () => shell("Photosynthesis · LeafNotes", icon("#2bd67b", "B", "#06210f"), `
<main><p class="kicker">MYP Sciences · Unit 4: Energy in living things</p><h1>Photosynthesis</h1>
<p class="lede">How plants turn light into chemical energy, and why almost every food chain starts here.</p>
<div class="eq">6CO₂ + 6H₂O <span>light →</span> C₆H₁₂O₆ + 6O₂</div>
<h2>Two stages</h2><p><b>The light-dependent reactions</b> happen in the thylakoid membranes. Chlorophyll absorbs light, water is split, and the energy is stored in ATP and NADPH. Oxygen is released.</p>
<p><b>The Calvin cycle</b> runs in the stroma. It uses ATP and NADPH to fix carbon dioxide into glucose.</p>
<h2>Limiting factors</h2><ul><li>Light intensity</li><li>Carbon dioxide concentration</li><li>Temperature (enzymes)</li></ul>
<p class="note">Chlorophyll absorbs mostly red and blue light and reflects green, which is why leaves look green.</p></main>`,
`main{max-width:760px;margin:0 auto;padding:48px 32px 80px}.kicker{color:#1a8f52;font-weight:600;font-size:13px;letter-spacing:.04em;text-transform:uppercase}
h1{font:700 44px/1.1 Georgia,serif;margin:6px 0 10px}.lede{font-size:19px;color:#555}h2{font-size:21px;margin-top:30px}
.eq{margin:24px 0;padding:18px 22px;border-radius:14px;background:#f0faf4;font:600 20px/1.3 Georgia,serif;text-align:center}.eq span{color:#1a8f52;font-size:15px;margin:0 10px}
.note{padding:14px 18px;border-left:4px solid #2bd67b;background:#f7fbf8;border-radius:6px}`);

const calendar = () => {
  const days = ["Mon 23", "Tue 24", "Wed 25", "Thu 26", "Fri 27"];
  const ev = [[0, 2, 2, "Maths", "#5b8cff"], [0, 5, 1, "Football", "#2bd67b"], [1, 1, 2, "Biology test", "#ff5f6d"], [1, 4, 1, "Design", "#b06bff"],
    [2, 2, 1, "History essay due", "#f5a524"], [3, 0, 2, "Physics lab", "#22c3ee"], [3, 4, 2, "Music", "#ff5fa8"], [4, 1, 1, "Assembly", "#8a8a99"], [4, 3, 2, "Personal Project", "#5b8cff"]];
  return shell("This week · WeekPlan", icon("#5b8cff", "24"), `
<header><b>November 2026</b><span>‹ Today ›</span><span class="v">Week ▾</span></header>
<div class="cal"><div></div>${days.map((d) => `<div class="d">${d}</div>`).join("")}
${Array.from({ length: 7 }, (_, h) => `<div class="h">${8 + h}:00</div>${days.map(() => "<div class=\"c\"></div>").join("")}`).join("")}
${ev.map(([d, s, n, t, c]) => `<div class="e" style="grid-column:${d + 2};grid-row:${s + 2}/span ${n};--c:${c}">${t}</div>`).join("")}</div>`,
`header{display:flex;gap:24px;align-items:center;padding:16px 28px;border-bottom:1px solid #eee;font-size:15px}header b{font-size:20px}.v{margin-left:auto;color:#666}
.cal{display:grid;grid-template-columns:70px repeat(5,1fr);grid-auto-rows:64px;padding:0 28px}.d{font-weight:600;text-align:center;padding-top:20px;color:#444}
.h{color:#999;font-size:12px;padding-top:4px}.c{border-top:1px solid #f0f0f3}.e{margin:3px;border-radius:9px;padding:6px 9px;font-size:13px;font-weight:600;color:#fff;background:var(--c);box-shadow:0 4px 12px -4px var(--c)}`);
};

const news = () => shell("Science · Orbit News", icon("#111", "O"), `
<header><b>ORBIT</b><nav>World · <u>Science</u> · Tech · Climate · Space</nav></header>
<main><article class="lead"><div class="pic"></div><div><p class="tag">Space</p><h1>A new map of the Milky Way's spiral arms</h1><p>Astronomers stitched together a decade of observations into the most detailed map yet.</p></div></article>
<div class="row">${["Ocean heat hits a record high", "Tiny robots that swim through blood", "Why some birds dream in song"].map((t, i) => `<article><div class="pic s${i}"></div><h3>${t}</h3></article>`).join("")}</div></main>`,
`header{display:flex;gap:32px;align-items:center;padding:18px 40px;border-bottom:3px solid #111}header b{font:900 26px Georgia,serif;letter-spacing:.12em}nav{color:#555;font-size:14px}
main{max-width:1100px;margin:0 auto;padding:30px 40px}.lead{display:grid;grid-template-columns:1.3fr 1fr;gap:28px;align-items:center}
.pic{height:280px;border-radius:12px;background:radial-gradient(circle at 40% 45%,#fff6 0 2%,transparent 3%),radial-gradient(ellipse at 50% 50%,#8a5cff 0,#2a1a5e 45%,#05030f 75%)}
.tag{color:#c0392b;font-weight:700;text-transform:uppercase;font-size:12px;letter-spacing:.1em}h1{font:700 34px/1.15 Georgia,serif;margin:6px 0}
.row{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin-top:30px}.row .pic{height:150px}.s0{background:linear-gradient(135deg,#0b6e99,#5fd3f3)}.s1{background:linear-gradient(135deg,#b3124b,#ff8fa3)}.s2{background:linear-gradient(135deg,#1f7a3a,#c8f07a)}h3{font:700 18px/1.3 Georgia,serif}`);

const music = () => shell("Lo-fi Focus Mix · TuneWave", icon("#ff5fa8", "♪"), `
<main><div class="art"></div><div><p class="tag">Playlist</p><h1>Lo-fi Focus Mix</h1><p class="sub">2 h 14 min · 38 tracks</p>
<ol>${["Rain on the window", "Late bus home", "Pencil sketches", "Library hours", "Soft static"].map((t, i) => `<li><span>${i + 1}</span>${t}<em>${["3:12", "2:48", "3:30", "2:59", "4:05"][i]}</em></li>`).join("")}</ol></div></main>`,
`body{background:linear-gradient(180deg,#2a1030,#0e0a12 60%);color:#fff}main{display:grid;grid-template-columns:300px 1fr;gap:36px;padding:56px;max-width:1100px;margin:0 auto}
.art{height:300px;border-radius:16px;background:radial-gradient(circle at 30% 30%,#ffb3d9,transparent 40%),linear-gradient(135deg,#ff5fa8,#6a2ae0);box-shadow:0 30px 60px -20px #ff5fa880}
.tag{text-transform:uppercase;font-size:12px;letter-spacing:.12em;opacity:.7}h1{font-size:46px;margin:6px 0}.sub{opacity:.7}ol{list-style:none;padding:0;margin-top:24px}
li{display:flex;gap:18px;padding:11px 8px;border-bottom:1px solid #ffffff14}li span{opacity:.5;width:18px}li em{margin-left:auto;opacity:.6;font-style:normal}`);

// Slow pages a background task walks through (the parallel-chats scene).
const step = (who, n) => shell(who === "Trip" ? `Musanze weekend · day ${n} · TripMap` : `Coral bleaching · source ${n} · ReefSearch`, icon(who === "Trip" ? "#22c3ee" : "#b06bff", who === "Trip" ? "T" : "R"),
  `<main style="max-width:760px;margin:0 auto;padding:56px 32px;font-size:19px"><p style="color:#888;font-size:13px;text-transform:uppercase;letter-spacing:.1em">${who === "Trip" ? "TripMap" : "ReefSearch"}</p>
<h1 style="font:700 40px/1.15 Georgia,serif">${who === "Trip" ? `Day plan ${n}: Volcanoes, lakes and markets` : `Source ${n}: Heat stress and reef recovery`}</h1>
<p>${who === "Trip" ? "Gorilla trekking permits, a lakeside lodge and a walk up to the twin lakes viewpoint." : "Marine heatwaves push corals to expel their algae; recovery takes years if waters cool."}</p></main>`);

// The made-up sites, served over HTTPS on 127.0.0.1 (capture.mjs maps the names there for the browser).
export const SITES = { "voltora.shop": "/usb-c-hubs", "leafnotes.app": "/biology/photosynthesis", "weekplan.app": "/week", "orbitnews.today": "/science", "tunewave.fm": "/lofi-focus", "tripmap.travel": "/musanze", "reefsearch.org": "/bleaching" };
export const url = (host, extra = "") => `https://${host}${SITES[host]}${extra}`;

export function route(host, q) {
  host = String(host ?? "").replace(/:\d+$/, "");
  if (host === "voltora.shop") return store();
  if (host === "leafnotes.app") return notes();
  if (host === "weekplan.app") return calendar();
  if (host === "orbitnews.today") return news();
  if (host === "tunewave.fm") return music();
  if (host === "tripmap.travel") return step("Trip", q.get("day") ?? "1");
  if (host === "reefsearch.org") return step("Essay", q.get("source") ?? "1");
  return null;
}
