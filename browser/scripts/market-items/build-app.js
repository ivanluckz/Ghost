// Builds a starter-feed mini app from scripts/market-items/apps/<file>.html: the shared dark-glass
// styles (/*BASE*/), small helpers ($, esc, ghostApp storage, toast; /*HELPERS*/) and the MYP data
// (/*MYP*/) are pasted in, so each app stays one self-contained HTML file.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "apps");
const part = (f) => fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n").trimEnd();

export function appHtml(file) {
  return part(file)
    .replace("/*BASE*/", () => `\n${part("_base.css")}`)
    .replace("/*HELPERS*/", () => `\n${part("_helpers.js")}`)
    .replace("/*MYP*/", () => part("_myp.js"))
    // Agentic apps (ghostApp.ai / agent / schedule): capability checks and states (/*AGENTIC*/), and an awaitable agent task (/*TASK*/).
    .replace("/*AGENTIC*/", () => part("_agentic.js"))
    .replace("/*TASK*/", () => part("_task.js"));
}
