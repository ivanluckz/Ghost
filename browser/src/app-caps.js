// Agentic mini apps (electron/app-agent.js): the capabilities an app made with "Make an app" can
// ask for, the manifest it declares them in, and the per-app limits. No Electron here, so the
// marketplace scanner (src/market.js) and plain-Node tests use it too.
//
// The manifest lives in the app's own HTML, so share codes carry it:
//   <meta name="ghost-capabilities" content="ai,agent,schedule,notify,library">
//   <meta name="ghost-sites" content="amazon.com, store.steampowered.com">   (where the agent may work)

export const CAPS = {
  ai: { label: "Use the AI", short: "AI", desc: "one-shot answers from your AI provider (private mode keeps it on your local model)" },
  agent: { label: "Run the agent", short: "Agent", desc: "start Ghost-Prime's browsing agent as a background task; every step goes through your permission rules, and buying, sending or deleting always asks you" },
  schedule: { label: "Schedule tasks", short: "Schedules", desc: "run its tasks by themselves on a schedule (they show in the Tasks drawer)" },
  notify: { label: "Show notifications", short: "Notifications", desc: "short pop-ups on the island" },
  library: { label: "Save to your Library", short: "Library", desc: "add reports, tables and lists to ghost://library" },
};
export const CAP_IDS = Object.keys(CAPS);
// Capabilities that let an app act on the web by itself: the marketplace rates them at least Caution.
export const AGENTIC = new Set(["agent", "schedule"]);

export const DEFAULT_LIMITS = { aiPerHour: 30, aiPerDay: 200, tokensPerDay: 150_000, jobsPerDay: 12, maxConcurrent: 1 };
export const LIMIT_TEXT = {
  aiPerHour: "AI calls per hour", aiPerDay: "AI calls per day", tokensPerDay: "AI tokens per day (estimated)",
  jobsPerDay: "Agent tasks per day", maxConcurrent: "Agent tasks at once",
};
const LIMIT_MAX = { aiPerHour: 500, aiPerDay: 5000, tokensPerDay: 5_000_000, jobsPerDay: 200, maxConcurrent: 3 };

/** Tidies limits typed on ghost://apps: whole numbers between 0 and a ceiling; missing ones take the default. */
export function cleanLimits(input = {}) {
  const out = {};
  for (const [k, d] of Object.entries(DEFAULT_LIMITS)) {
    const n = Math.floor(Number(input?.[k]));
    out[k] = Number.isFinite(n) && input?.[k] !== "" && input?.[k] != null ? Math.max(0, Math.min(LIMIT_MAX[k], n)) : d;
  }
  return out;
}

const cleanHost = (s) => String(s ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "");
const metaContent = (html, name) => {
  const tags = String(html ?? "").match(/<meta\b[^>]*>/gi) ?? [];
  for (const t of tags) {
    if (!new RegExp(`\\bname\\s*=\\s*["']?${name}["'\\s>/]`, "i").test(t)) continue;
    const m = t.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    return m ? (m[1] ?? m[2] ?? m[3] ?? "") : "";
  }
  return null;
};

/** The app's manifest: { caps: [...known capability ids, in CAP_IDS order], sites: [host patterns] }. */
export function parseManifest(html) {
  const raw = metaContent(html, "ghost-capabilities") ?? "";
  const asked = new Set(raw.toLowerCase().split(/[\s,;]+/).filter(Boolean));
  const caps = CAP_IDS.filter((c) => asked.has(c));
  const sites = [...new Set((metaContent(html, "ghost-sites") ?? "").split(/[\s,;]+/).map(cleanHost)
    .filter((h) => /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$|^localhost$|^127\.0\.0\.1$/.test(h)))].slice(0, 12);
  return { caps, sites: caps.includes("agent") ? sites : [] };
}

/** A stable key for a manifest, so a change can be noticed. */
export const manifestKey = (m) => `${[...(m?.caps ?? [])].sort().join(",")}|${[...(m?.sites ?? [])].sort().join(",")}`;

/** Whether a grant (the caps and sites the user allowed) covers a manifest. A grant with no sites lets the agent go anywhere. */
export function covers(grant, m) {
  if (!grant) return !m.caps.length;
  if (!m.caps.every((c) => grant.caps.includes(c))) return false;
  if (!m.caps.includes("agent") || !grant.sites.length) return true;
  return m.sites.length > 0 && m.sites.every((s) => grant.sites.includes(s));
}

/** Plain-language lines for a manifest (the consent card, the marketplace's check). */
export function describeManifest(m) {
  return m.caps.map((c) => {
    if (c === "agent") return `${CAPS.agent.label} ${m.sites.length ? `on ${m.sites.join(", ")}` : "on any site"}: ${CAPS.agent.desc}`;
    return `${CAPS[c].label}: ${CAPS[c].desc}`;
  });
}

/** Does a site (host, no www.) fall under one of the patterns ("amazon.com" covers smile.amazon.com; "*.x.com" only subdomains)? */
export function siteAllowed(patterns, site) {
  if (!patterns?.length) return true;
  if (!site) return true; // a blank or internal page
  return patterns.some((p) => (p.startsWith("*.") ? site.endsWith(`.${p.slice(2)}`) : site === p || site.endsWith(`.${p}`)));
}

/** The capability API calls an app's code makes, by capability (ghostApp.save is "library"). */
export function capsUsed(js) {
  const used = new Set();
  for (const m of String(js ?? "").matchAll(/\bghostApp\s*\.\s*(ai|agent|job|jobs|onJob|schedule|unschedule|schedules|onSchedule|notify|save)\s*\(/g)) {
    const f = m[1];
    used.add(f === "save" ? "library" : f === "ai" ? "ai" : f === "notify" ? "notify" : /chedule/.test(f) ? "schedule" : "agent");
  }
  return CAP_IDS.filter((c) => used.has(c));
}
