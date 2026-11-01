import fs from "node:fs";
import { createRequire } from "node:module";

// Reader mode's engine: Mozilla's Readability (the code behind Firefox's Reader View), run inside
// the page itself. readerScript() is JavaScript source to evaluate in a page; it returns
//   "check": whether the page looks like an article (isProbablyReaderable)
//   "parse": the article { title, byline, siteName, lang, dir, excerpt, content (cleaned HTML),
//            text, length } or null
// Used by the browser (electron/reader.js, in an isolated world so pages can't see it) and by the
// agent's read_article tool (src/tools.js).

const require = createRequire(import.meta.url);
let lib = null;
const source = () => (lib ??= [
  fs.readFileSync(require.resolve("@mozilla/readability/Readability-readerable.js"), "utf8"),
  fs.readFileSync(require.resolve("@mozilla/readability/Readability.js"), "utf8"),
].join("\n;\n"));

export function readerScript(mode = "parse") {
  return `(() => {
  const module = undefined; // the library's own export lines look for CommonJS
  ${source()}
  if (${JSON.stringify(mode)} === "check") {
    try { return isProbablyReaderable(document, { minContentLength: 140, minScore: 20 }); } catch { return false; }
  }
  try {
    const a = new Readability(document.cloneNode(true), { charThreshold: 400, keepClasses: false }).parse();
    if (!a || !a.content) return null;
    return { title: a.title || document.title, byline: a.byline, siteName: a.siteName, lang: a.lang, dir: a.dir,
      excerpt: a.excerpt, content: a.content, text: (a.textContent || "").replace(/\\n{3,}/g, "\\n\\n").trim(), length: a.length };
  } catch { return null; }
})()`;
}

/** Minutes to read, at about 230 words a minute. */
export const readingMinutes = (text) => Math.max(1, Math.round(String(text ?? "").split(/\s+/).filter(Boolean).length / 230));
