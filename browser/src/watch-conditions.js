// Page watchers' conditions (electron/watchers.js), kept apart from Electron so they're testable.

/** The first price-like number in a text: "$1,299.00" → 1299, "1.299,00 €" → 1299. */
export function parseNumber(text) {
  const m = String(text ?? "").match(/-?\d[\d.,\s ]*\d|\d/);
  if (!m) return null;
  let s = m[0].replace(/[\s ]/g, "");
  const lastDot = s.lastIndexOf("."), lastComma = s.lastIndexOf(",");
  if (lastComma > lastDot) s = /,\d{1,2}$/.test(s) ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** A short fingerprint of the whole text read, for "changes" (the saved value is only its first 200 characters). */
export function signature(text) {
  const s = String(text ?? "");
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${s.length}:${(h >>> 0).toString(16)}`;
}

/** Whether a reading meets the condition (prev: the last reading, for "changes"). */
export function test(w, reading, prev) {
  const v = w.kind === "number" ? parseNumber(reading.text) : reading.text;
  switch (w.op) {
    case "below": return v != null && v < Number(w.value);
    case "above": return v != null && v > Number(w.value);
    case "changes": {
      if (!prev) return false;
      if (w.kind === "number") return prev.value != null && v != null && v !== Number(prev.value);
      if (prev.sig != null) return signature(reading.text) !== prev.sig; // the whole text, not a 200-character prefix
      return prev.ok !== false && prev.value != null && reading.text.slice(0, 200) !== prev.value; // a reading saved before signatures
    }
    case "contains": return reading.text.toLowerCase().includes(String(w.value ?? "").toLowerCase());
    case "missing": return !reading.text.toLowerCase().includes(String(w.value ?? "").toLowerCase());
    default: return false;
  }
}

export function describeCondition(w) {
  const v = w.value;
  return { below: `drops below ${v}`, above: `goes above ${v}`, changes: "changes", contains: `shows "${v}"`, missing: `no longer shows "${v}"` }[w.op] ?? w.op;
}
