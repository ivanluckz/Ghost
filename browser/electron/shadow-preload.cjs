// Shadow agent, a session preload for every frame (electron/shadow.js): reads a few cheap signals
// from the top-level page and hands them to the main process, which decides whether to OFFER help
// on the island. Nothing here changes the page, and nothing leaves the computer from here.
//   form     the biggest form: how many fillable fields, how many empty, which kinds (email, name…)
//   product  a product name and price (JSON-LD, microdata, meta tags, or an add-to-cart page)
//   error    a failed payment / checkout message, a "not found" or server error page
//   article  how long the main text is
//   lang     the declared language and a guess from common words
//   rubric   which "Criterion A–D" the text names, level-descriptor wording (IB MYP tasks)
//   video    the longest video's length
const { ipcRenderer } = require("electron");

if (/^(https?|file):/.test(location.protocol) && window.top === window) {
  const KINDS = [
    ["email", /e-?mail/],
    ["phone", /phone|mobile|\btel\b|telefon/],
    ["birthday", /birth|\bdob\b|bday|geburt/],
    ["company", /company|organi[sz]ation|employer|firma/],
    ["zip", /\bzip|postal|post ?code|\bplz\b/],
    ["city", /\bcity\b|\btown\b|locality|address-level2|\bstadt\b/],
    ["country", /country|\bland\b/],
    ["address", /address|street|\baddr|line ?1|strasse|straße/],
    ["name", /(^|[^a-z])(name|first|last|surname|given|family|vorname|nachname|nom)([^a-z]|$)/],
  ];
  const visible = (el) => { const r = el.getBoundingClientRect(); if (!r.width || !r.height) return false; const cs = getComputedStyle(el); return cs.visibility !== "hidden" && cs.display !== "none"; };
  const SKIP = /^(hidden|submit|button|reset|image|checkbox|radio|file|password|search|range|color)$/;
  function form() {
    const groups = new Map();
    for (const el of document.querySelectorAll("input, select, textarea")) {
      if (el.disabled || el.readOnly) continue;
      if (el.tagName === "INPUT" && SKIP.test((el.type || "text").toLowerCase())) continue;
      if (!visible(el)) continue;
      const g = el.form ?? document.body;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(el);
    }
    const best = [...groups.values()].sort((a, b) => b.length - a.length)[0];
    if (!best || best.length < 3) return null;
    const kinds = new Set();
    let empty = 0;
    for (const el of best) {
      if (!el.value) empty++;
      const t = (el.type || "").toLowerCase();
      if (t === "email") { kinds.add("email"); continue; }
      if (t === "tel") { kinds.add("phone"); continue; }
      const label = [el.autocomplete, el.name, el.id, el.placeholder, el.getAttribute("aria-label"), el.labels?.[0]?.innerText].filter(Boolean).join(" ").toLowerCase();
      if (/user ?name|login|card|cvc|cvv|coupon|search|captcha/.test(label)) continue;
      const k = KINDS.find(([, re]) => re.test(label));
      if (k) kinds.add(k[0]);
    }
    return { fields: best.length, empty, kinds: [...kinds] };
  }

  function product() {
    // JSON-LD: a Product (or one in @graph / a list) with offers.
    for (const sc of document.querySelectorAll('script[type="application/ld+json"]')) {
      let j; try { j = JSON.parse(sc.textContent); } catch { continue; }
      const stack = [j];
      while (stack.length) {
        const n = stack.pop();
        if (!n || typeof n !== "object") continue;
        if (Array.isArray(n)) { stack.push(...n); continue; }
        if (n["@graph"]) stack.push(n["@graph"]);
        const type = [].concat(n["@type"] ?? []).join(" ");
        if (/Product/.test(type) && n.offers) {
          const o = [].concat(n.offers)[0] ?? {};
          const price = o.price ?? o.lowPrice ?? o.priceSpecification?.price;
          if (price != null) return { name: String(n.name ?? ""), price: String(price), currency: o.priceCurrency ?? null };
        }
      }
    }
    const meta = (p) => document.querySelector(`meta[property="${p}"], meta[name="${p}"]`)?.content;
    const h1 = document.querySelector("h1")?.innerText?.trim() ?? "";
    const metaPrice = meta("product:price:amount") ?? meta("og:price:amount");
    if (metaPrice) return { name: meta("og:title") || h1 || document.title, price: metaPrice, currency: meta("product:price:currency") ?? meta("og:price:currency") ?? null };
    const ip = document.querySelector('[itemprop="price"]');
    if (ip) return { name: document.querySelector('[itemtype*="Product"] [itemprop="name"]')?.textContent?.trim() || h1 || document.title,
      price: ip.getAttribute("content") || ip.textContent, currency: document.querySelector('[itemprop="priceCurrency"]')?.getAttribute("content") ?? null };
    // A page with an add-to-cart button and one prominent price.
    const buy = [...document.querySelectorAll("button, input[type=submit], a")].some((b) => /add to (cart|basket|bag)|buy now|in den warenkorb|ajouter au panier/i.test(b.innerText || b.value || ""));
    if (!buy || !h1) return null;
    const el = document.querySelector('[class*="price" i], [id*="price" i]');
    const txt = el?.innerText ?? "";
    if (/[€$£¥₹]|\b(EUR|USD|GBP|CHF)\b/.test(txt)) return { name: h1, price: txt.slice(0, 40), currency: null };
    return null;
  }

  const PAY = /payment (has )?(failed|was declined|declined|unsuccessful|could not be (processed|completed))|card (was |has been )?declined|transaction (failed|declined|was declined)|checkout failed|order could not be (placed|completed)|zahlung (fehlgeschlagen|abgelehnt)|paiement (refusé|échoué)/i;
  function error() {
    const head = `${document.title} ${document.querySelector("h1")?.innerText ?? ""}`;
    const alerts = [...document.querySelectorAll('[role="alert"], .error, .alert, .alert-danger, .notice-error, [aria-live="assertive"]')].map((n) => n.innerText).join(" \n ");
    const body = (document.body?.innerText ?? "").slice(0, 5000);
    const out = {};
    const m = PAY.exec(alerts) ?? PAY.exec(head) ?? PAY.exec(body);
    if (m) {
      const src = m.input;
      const start = Math.max(0, src.lastIndexOf("\n", m.index) + 1), end = src.indexOf("\n", m.index);
      out.payment = src.slice(start, end < 0 ? undefined : end).trim().slice(0, 240) || m[0];
    }
    if (/\b404\b|not found|page (doesn['’]t|does not|no longer) exist|nicht gefunden|introuvable|no encontrada/i.test(head)) out.notFound = true;
    if (/\b50[0234]\b|internal server error|service unavailable|bad gateway|something went wrong|an error occurred/i.test(head)) out.server = true;
    return Object.keys(out).length ? out : null;
  }

  function article() {
    const root = document.querySelector("article") ?? document.querySelector("main") ?? document.body;
    if (!root) return null;
    const paras = [...root.querySelectorAll("p")].filter((p) => (p.innerText || "").length > 80).length;
    const words = (root.innerText || "").split(/\s+/).filter(Boolean).length;
    return words >= 300 ? { words, paras, tag: root.tagName.toLowerCase() } : null;
  }

  const STOPWORDS = {
    en: "the and is are was with that this for you not have from they".split(" "),
    de: "der die das und ist nicht mit sich auf für dem den ein eine".split(" "),
    fr: "le la les et est des une dans pour pas que qui sur avec".split(" "),
    es: "el la los las y es que en por una para con del se".split(" "),
    it: "il la che e di per una sono non con del della gli".split(" "),
    pt: "o a os as e que de do da em um uma para com não".split(" "),
    nl: "de het een en van is dat op te zijn niet met voor".split(" "),
  };
  function lang() {
    const sample = (document.body?.innerText ?? "").slice(0, 4000).toLowerCase().split(/[^a-zà-ÿ]+/).filter(Boolean);
    let detected = null;
    if (sample.length >= 60) {
      const score = Object.entries(STOPWORDS).map(([l, ws]) => { const set = new Set(ws); return [l, sample.filter((w) => set.has(w)).length / sample.length]; }).sort((a, b) => b[1] - a[1]);
      if (score[0][1] > 0.06 && score[0][1] > score[1][1] * 1.6) detected = score[0][0];
    }
    return { html: document.documentElement.lang || "", detected };
  }

  // An IB MYP task or rubric: which of "Criterion A/B/C/D" the text names, and level-descriptor wording.
  function rubric() {
    const txt = (document.body?.innerText ?? "").slice(0, 30000);
    const found = new Set();
    for (const m of txt.matchAll(/\b[Cc]riteri(?:on|a)\s*([A-D])\b/g)) found.add(m[1]);
    const levels = /achievement levels?|level descriptors?|task[- ]specific clarifications?|\bstrands?\b/i.test(txt);
    return found.size || levels ? { criteria: [...found].sort(), levels } : null;
  }
  // The longest video on the page (its own duration, or a page's meta itemprop="duration", e.g. PT42M10S).
  function video() {
    let d = 0;
    for (const v of document.querySelectorAll("video")) if (Number.isFinite(v.duration) && v.duration > d) d = v.duration;
    const m = /^PT?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(document.querySelector('meta[itemprop="duration"]')?.content ?? "");
    if (m) d = Math.max(d, (Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0));
    return d > 0 ? { duration: Math.round(d) } : null;
  }

  let last = "", timer = 0;
  const scan = () => {
    try {
      if (!document.body) return;
      const s = { url: location.href, title: document.title, form: form(), product: product(), error: error(), article: article(), lang: lang(), rubric: rubric(), video: video(),
        excerpt: (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 1500) };
      const key = JSON.stringify(s);
      if (key === last) return;
      last = key;
      ipcRenderer.send("shadow:signals", s);
    } catch {}
  };
  const later = (ms) => { clearTimeout(timer); timer = setTimeout(scan, ms); };
  if (document.readyState === "complete") later(1200); else addEventListener("load", () => later(1200));
  setTimeout(scan, 4500); // late content (a price, an error banner)
  addEventListener("submit", () => setTimeout(scan, 2500), true); // a checkout that fails after submitting
  addEventListener("loadedmetadata", () => later(900), true); // a video's length is known (media events reach window in the capture phase)
  ipcRenderer.on("shadow:rescan", () => { last = ""; later(1200); }); // a single-page app moved on
}
