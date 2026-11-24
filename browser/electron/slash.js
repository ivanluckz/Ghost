// Slash commands: "/research black holes", "/flash", "/exam"… typed in the sidebar's
// composer or the ghost chat (electron/ghost-chat.js). Each one is a shortcut into a feature that
// already exists; nothing here has logic of its own:
//
//   rewrite   the command becomes the words that feature already understands, and the request goes on
//             through runTask as usual ("/research x" → "Research: x",
//             "/flash" → an agent request) — so the AI setup check, plans,
//             permission rules and approval cards all apply as they do for typed requests
//   run       a palette command or a module's own entry point (/watch → Watch along,
//             /show → Show me presented by the ghost,
//             /trick name and /<trick> → that trick, /<skill> → that skill)
//
// The list (with groups, descriptions and argument hints) is what the autocomplete popover shows
// (ui/gp-slash.js): built-in commands, then installed skills and tricks.
//
// INTEGRATION (main.js): slash = setupSlash({ ... }); runTask: const r = slash.fromPrompt(prompt) —
//   true: handled; a string: run that request instead; false: not a slash command.
//   ipcMain.handle("slash:list") answers the sidebar and the ghost chat.

import { ipcMain } from "electron";
import { tutorLive } from "./tutor.js";

const slug = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/**
 * ctx: { tabs, skills(), runSkill(skill), tricks() (electron/tricks.js), palette() (all palette commands),
 *        showMe(question) (the ghost presents Show me: electron/ghost-chat.js), openInternal(page),
 *        say(text) (a line in the conversation), openSidebar() }
 */
export function setupSlash(ctx) {
  const pal = (id) => { const c = (ctx.palette?.() ?? []).find((x) => x.id === id); if (!c?.run) return false; c.run(); return true; };
  const say = (text) => { try { ctx.say?.(text); } catch {} return true; };
  const need = (arg, what) => (arg ? null : say(`Type what to ${what} after the command, e.g. ${what === "research" ? "*/research how black holes form*" : "…"}.`));

  // name, group, desc, args (a hint; "" = none), run(arg) → true | "rewritten request" | false
  const BUILTIN = [
    { name: "flash", group: "Study", desc: "Flashcards from this page, saved to the Library", args: "[topic]",
      run: (a) => `Make 10 flashcards (question → answer) from this page${a ? `, about ${a}` : ""}. Save them to the library tagged "flashcards", then show them to me.` },
    { name: "explain", group: "Study", desc: "Explain this page (or a part of it), with visuals", args: "[what]",
      run: (a) => (ctx.showMe ? (ctx.showMe(`Explain ${a || "this page"} simply`), true) : `Explain ${a || "this page"} in simple words.`) },
    { name: "summarise", group: "Study", desc: "A short summary of this page", args: "[focus]", alias: ["summarize", "tldr"],
      run: (a) => `Summarise this page in a few short bullet points${a ? `, focusing on ${a}` : ""}.` },
    { name: "quiz", group: "Study", desc: "Quiz me on this page, one question at a time", args: "[topic]",
      run: (a) => `Quiz me on this page${a ? ` (${a})` : ""}: ask me 5 questions one at a time with ask_user, tell me if I'm right, and give my score at the end.` },
    // The MYP exam simulator (electron/tutor.js): practice and feedback only.
    { name: "exam", group: "Study", desc: "A timed MYP-style practice exam from your notes", args: "[topic]", alias: ["practice-exam"],
      run: (a) => { const t = tutorLive.api; if (!t) return say("The exam simulator isn't available."); t.openExam(a ? `?topic=${encodeURIComponent(a.slice(0, 160))}` : ""); return say("Opening the exam simulator…"); } },
    { name: "show", group: "Page", desc: "Show me: the ghost points at it and explains", args: "<question>",
      run: (a) => (ctx.showMe ? (ctx.showMe(a || "Show me the most important part of this page"), true) : (pal("showme"), true)) },
    { name: "boost", group: "Page", desc: "Change how this site looks or works (a Boost)", args: "[what to change]",
      run: (a) => (a ? `Boost this site: ${a}` : pal("boost") || say("Open a web page first, then */boost* it.")) },
    { name: "watch", group: "Page", desc: "Watch along: notes and flashcards for the video playing", args: "",
      run: () => pal("watchalong-stop") || pal("watchalong") || say("Watch-along isn't available here.") },
    { name: "research", group: "Agent", desc: "Deep research: many sources, a cited report", args: "<question>",
      run: (a) => need(a, "research") ?? `Research: ${a}` },
    // The ghost builds with you (electron/ghost-builds.js): it proposes, a card shows it, you finish it.
    { name: "connect", group: "Agent", desc: "Ask the ghost to connect an app (an MCP connector you finish on ghost://connectors)", args: "<app>",
      run: (a) => (a ? `Connect an app for me: ${a}. Use find_connector, then propose_connector so I can finish it on ghost://connectors. Never ask me for tokens or keys here.` : say("Say which app, e.g. */connect Notion* or */connect my Google Calendar*.")) },
    { name: "trick", group: "Agent", desc: "Run one of your tricks (or teach one)", args: "[name]",
      run: (a) => {
        if (!a) return pal("tricks:page") || say("Tricks aren't available.");
        if (/^teach\b/i.test(a)) return `teach a trick: ${a.replace(/^teach\s*(a\s+trick)?\s*:?\s*/i, "")}`;
        const t = findTrick(a);
        if (t) { ctx.tricks?.()?.run?.(t, { via: "slash" }); return true; }
        return a; // its phrase as typed: runTask's trick matcher forgives filler and typos
      } },
  ];

  const tricksList = () => { try { return (ctx.tricks?.()?.store?.list?.() ?? []).filter((t) => t.enabled !== false); } catch { return []; } };
  const findTrick = (a) => { const k = slug(a); return tricksList().find((t) => slug(t.name) === k || (t.phrases ?? []).some((p) => slug(p) === k)) ?? null; };
  const skillsList = () => { try { return ctx.skills?.() ?? []; } catch { return []; } };

  /** Everything the popover lists: [{ name, group, desc, args, kind, emoji? }] */
  function list() {
    const taken = new Set(BUILTIN.flatMap((c) => [c.name, ...(c.alias ?? [])]));
    const out = BUILTIN.map(({ name, group, desc, args, alias }) => ({ name, group, desc, args, alias: alias ?? [], kind: "command" }));
    for (const s of skillsList()) {
      const n = slug(s.name);
      if (!n || taken.has(n)) continue;
      taken.add(n);
      out.push({ name: n, group: "Skills", desc: String(s.description || `Run the skill “${s.name}”`).slice(0, 120), args: s.params?.length ? "(asks for its inputs)" : "", kind: "skill" });
    }
    for (const t of tricksList()) {
      const n = slug(t.name);
      if (!n || taken.has(n)) continue;
      taken.add(n);
      out.push({ name: n, group: "Tricks", desc: `Trick: “${(t.phrases ?? [t.name])[0]}”`.slice(0, 120), args: "", kind: "trick" });
    }
    return out;
  }

  /** A slash request → true (done), a string (run this request instead) or false (not a slash command). */
  function fromPrompt(text) {
    const m = String(text ?? "").trim().match(/^\/([\p{L}\p{N}_-]+)(?:\s+([\s\S]*))?$/u);
    if (!m) return false;
    const name = m[1].toLowerCase(), arg = (m[2] ?? "").trim();
    try {
      const b = BUILTIN.find((c) => c.name === name || c.alias?.includes(name));
      if (b) return b.run(arg) ?? true;
      const skill = skillsList().find((s) => slug(s.name) === name);
      if (skill) { ctx.runSkill?.(skill); return true; }
      const t = tricksList().find((x) => slug(x.name) === name);
      if (t) { ctx.tricks?.()?.run?.(t, { via: "slash" }); return true; }
    } catch (err) {
      say(`That command didn't work: ${err?.message ?? err}`);
      return true;
    }
    return say(`There's no */${m[1]}* command. Type */* to see them all.`);
  }

  const onList = () => list();
  ipcMain.handle("slash:list", onList);
  return { list, fromPrompt, dispose: () => ipcMain.removeHandler("slash:list") };
}
