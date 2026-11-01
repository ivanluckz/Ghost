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

/** Whether a reading meets the condition (prev: the reading before, for "changes"). */
export function test(w, reading, prev) {
  const v = w.kind === "number" ? parseNumber(reading.text) : reading.text;
  switch (w.op) {
    case "below": return v != null && v < Number(w.value);
    case "above": return v != null && v > Number(w.value);
    case "changes": return prev != null && prev.value != null && v != null && String(v) !== String(prev.value);
    case "contains": return reading.text.toLowerCase().includes(String(w.value ?? "").toLowerCase());
    case "missing": return !reading.text.toLowerCase().includes(String(w.value ?? "").toLowerCase());
    default: return false;
  }
}

export function describeCondition(w) {
  const v = w.value;
  return { below: `drops below ${v}`, above: `goes above ${v}`, changes: "changes", contains: `shows "${v}"`, missing: `no longer shows "${v}"` }[w.op] ?? w.op;
}
