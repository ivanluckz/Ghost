import { app, webContents } from "electron";

// The browser's own processes: CPU and memory per process, and which page each renderer shows.
// Used by gaming mode's readout (electron/gaming.js), and logged every 5 s with GP_PERF=1.

/** [{ pid, type, cpu (% of one core since the last call), mb, url }] */
export function processMetrics() {
  const pages = new Map();
  for (const w of webContents.getAllWebContents()) {
    if (w.isDestroyed()) continue;
    const pid = w.getOSProcessId();
    pages.set(pid, [...(pages.get(pid) ?? []), w.getURL().replace(/^file:\/\/\/.*\/ui\//, "ui/").slice(0, 70)]);
  }
  return app.getAppMetrics().map((m) => ({
    pid: m.pid, type: m.type === "Utility" ? `Utility:${m.serviceName ?? m.name ?? ""}` : m.type,
    cpu: Math.round((m.cpu?.percentCPUUsage ?? 0) * 10) / 10, mb: Math.round((m.memory?.workingSetSize ?? 0) / 1024),
    url: (pages.get(m.pid) ?? []).join(" + "),
  }));
}

/** Totals: { cpu (%), mb, processes } */
export function totals(list = processMetrics()) {
  return { cpu: Math.round(list.reduce((s, p) => s + p.cpu, 0)), mb: list.reduce((s, p) => s + p.mb, 0), processes: list.length };
}

export function logPerf() {
  processMetrics(); // the first reading has no CPU yet
  setInterval(() => {
    const list = processMetrics().sort((a, b) => b.cpu - a.cpu);
    console.log(`[perf] ${JSON.stringify({ ...totals(list), top: list.slice(0, 8) })}`);
  }, 5000);
}
