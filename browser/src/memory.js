import fs from "node:fs";
import path from "node:path";
import { writeAtomic } from "../electron/json-file.js";

// Ghost-Prime's long-term memory: a GHOST.md file in its own data folder (not
// your CLAUDE.md, not ~/.claude). It's added to the system prompt of every task;
// the agent appends facts with its remember tool and removes them with forget,
// and you can edit the whole file on ghost://memory.

const TEMPLATE = `# Ghost-Prime memory

This is Ghost-Prime's long-term memory, read at the start of every task. Edit it freely:
write instructions for how Ghost-Prime should behave under Instructions, and correct or
delete anything under Notes.

## Instructions

## Notes
`;

// Things that must never be written to memory (also used for site notes, src/site-notes.js).
export const SECRET = [
  /\b(?:\d[ -]?){13,19}\b/,                                   // card numbers
  /\b(password|passcode|passwd|pin|cvv|cvc|one[- ]time|otp|2fa|verification code)\b/i,
  /\bsk-ant-[\w-]+/i,                                          // API keys
];

export class Memory {
  constructor(dir) {
    this.file = path.join(dir, "GHOST.md");
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(this.file)) fs.writeFileSync(this.file, TEMPLATE);
  }

  read() {
    try { return fs.readFileSync(this.file, "utf8"); } catch { return TEMPLATE; }
  }

  write(content) {
    writeAtomic(this.file, content.replace(/\r\n/g, "\n"));
  }

  /** Appends a fact under "## Notes". Returns false (and saves nothing) for secrets. */
  remember(fact) {
    const clean = String(fact).replace(/\s+/g, " ").trim().slice(0, 300);
    if (!clean || SECRET.some((re) => re.test(clean))) return false;
    let md = this.read();
    if (!/^## Notes\s*$/m.test(md)) md = `${md.trimEnd()}\n\n## Notes\n`;
    const date = new Date().toISOString().slice(0, 10);
    const line = `- ${clean} _(${date})_`;
    // Insert at the end of the Notes section (before the next heading, if any).
    md = md.replace(/(^## Notes\s*\n)([\s\S]*?)(?=^## |\s*$(?![\s\S]))/m, (_m, head, body) => `${head}${body.trimEnd() ? `${body.trimEnd()}\n` : ""}${line}\n`);
    this.write(md.replace(/([^\n])\n(## )/g, "$1\n\n$2"));
    return true;
  }

  /** Removes note lines containing the text. Returns how many were removed. */
  forget(text) {
    const needle = String(text).toLowerCase().trim();
    if (!needle) return 0;
    let removed = 0;
    const lines = this.read().split("\n").filter((l) => {
      const hit = /^\s*[-*] /.test(l) && l.toLowerCase().includes(needle);
      if (hit) removed++;
      return !hit;
    });
    if (removed) this.write(lines.join("\n"));
    return removed;
  }
}
