// The ghost sets up connectors for you, always as a proposal you confirm (README "The ghost proposes
// connectors"). The checks are in electron/builds-core.js.
//
//   find_connector searches the catalogue; propose_connector shows a card with the exact command or address,
//   downloads, expected tools and the secrets needed (ui/gp-build-card.js, in the sidebar and the ghost chat),
//   and "Open connector page to finish" prefills ghost://connectors (electron/connectors-page.js proposals). The
//   user types the secrets, saves, confirms the command (the page's own "Run this command?") and Tests. Refused
//   when the call carries a secret-looking value, or when the run read web content (src/untrusted.js taint).
//   list_connectors: names, status and tool names, never secrets.
//
// INTEGRATION (main.js): builds = setupGhostBuilds({ connectors(), openInternal, ask(payload) });
//   toolsFor: connectorTools: builds.connectorTools; palette: builds.commands().

import { randomUUID } from "node:crypto";
import { findConnectors, proposeConnector, secretsIn, SECRET_REFUSAL } from "./builds-core.js";
import { proposals } from "./connectors-page.js";

const DRAFT_MS = 3600_000;
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export function setupGhostBuilds(ctx) {
  const store = () => ctx.connectors?.() ?? null;
  const connectorTools = {
    find({ need }) {
      const hits = findConnectors(need);
      if (!hits.length) return `Nothing in Ghost-Prime's catalogue or its list of well-known official servers matches "${clip(need, 80)}". If the user knows a server (its docs page, command or address), propose it with name, transport and command/args or url; it's marked as unknown and they check it before anything runs. Don't guess package names.`;
      return `${hits.map((h, i) => `${i + 1}. ${h.name} [id: ${h.id}] (${h.source === "catalogue" ? "built-in catalogue" : "well-known official server"}): ${h.blurb}\n   ${h.type === "stdio" ? `runs: ${h.how}${h.downloads ? " (downloads the package)" : ""}` : `${h.type.toUpperCase()} address: ${h.how}`}`
        + `${h.secrets.length ? `\n   the user will need: ${h.secrets.join(", ")} (they type these themselves)` : ""}${h.note ? `\n   note: ${h.note}` : ""}\n   docs: ${h.docs}`).join("\n")}\n\nTo set one up, call propose_connector with its id and why it helps.`;
    },
    async propose(args, { approve, taint } = {}) {
      if (taint?.tainted) {
        const from = (taint.sources ?? []).slice(0, 3).join(", ") || "a web page";
        return `Refused: this task has read content from ${from}, so Ghost-Prime won't set up a connector in it (a page could be trying to get a program installed or an account connected). Tell the user why, and that they can add it themselves on ghost://connectors (Ctrl+K → Manage connectors) or ask you again in a new request.`;
      }
      if (secretsIn(args).length) throw new Error(SECRET_REFUSAL);
      const p = proposeConnector(args);
      const dup = store()?.all().find((s) => (p.type === "stdio" ? s.command === p.command && JSON.stringify(s.args ?? []) === JSON.stringify(p.args) : s.url === p.url));
      const card = { kind: "connector", id: randomUUID(), name: p.name, why: p.why, blurb: p.blurb, type: p.type, line: p.line, url: p.url, where: p.where, downloads: p.downloads, pkg: p.pkg,
        known: p.known, docs: p.docs, note: p.note, secrets: p.secrets, tools: p.tools, existing: dup?.name ?? null };
      const ok = await approve({ action: `Set up connector: ${p.name}`, details: `${p.type === "stdio" ? `Runs: ${p.line}` : `Address: ${p.url}`}${p.downloads ? " · downloads a package" : ""}${p.secrets.length ? ` · You type: ${p.secrets.join(", ")}` : ""}`, card });
      if (!ok) return "The user cancelled: nothing was set up. Don't retry unless they ask.";
      const pid = randomUUID();
      proposals.set(pid, { ...p, at: Date.now() });
      for (const [k, v] of proposals) if (Date.now() - v.at > DRAFT_MS) proposals.delete(k);
      ctx.openInternal?.("connectors", `?proposal=${pid}`);
      return `Opened ghost://connectors with ${p.name} filled in. The user finishes it there: ${p.secrets.length ? `types ${p.secrets.join(", ")} themselves, ` : ""}saves, `
        + `${p.type === "stdio" ? "confirms the exact command before it runs, " : ""}and presses Test to see its tools. You can't do those steps and never see the secrets. Once it's set up, list_connectors shows it, and its tools appear next to yours in a new request (on Claude), each call asking the user first.`;
    },
    list() {
      const s = store();
      const all = s?.all() ?? [];
      if (!all.length) return "No connectors yet. find_connector + propose_connector can help the user add one.";
      return all.map((x) => {
        const st = !x.enabled ? "off" : x.type === "stdio" && !s.confirmed(x) ? "waiting for the user to confirm its command" : !x.status ? "not tested yet" : x.status.ok ? "connected" : "error";
        const tools = (x.status?.tools ?? []).map((t) => t.name).filter((n) => !(x.blocked ?? []).includes(n));
        return `- ${x.name} (${x.type === "stdio" ? "local command" : x.type.toUpperCase()}): ${st}${tools.length ? `; tools: ${tools.join(", ")}` : ""}${x.ask === false ? "; runs without asking" : "; asks before each call"}`;
      }).join("\n");
    },
  };

  const commands = () => [
    { id: "builds:connect", title: "Ask the ghost to connect an app…", sub: "It finds a connector and fills in ghost://connectors; you finish it", group: "Agent & tasks", icon: "code",
      run: () => ctx.ask?.({ text: "Connect an app for me: ", prefill: true }), keywords: "connect app connector mcp integration notion github slack calendar ghost set up" },
  ];

  return { connectorTools, commands };
}
