import fs from "node:fs";
import path from "node:path";

// The soap-bubble engine (ui/vendor/soap-bubble, ES modules) as one classic script, for running in
// a website's isolated world, where modules can't be imported. The three modules are joined in one
// function scope: their imports point at each other and their top-level names don't clash, so the
// import lines and export keywords just come out. The backdrop capture (html-to-image) isn't
// available there; the website boost doesn't use a backdrop. Ends by running ui/gp-bubble-site.js.
// Built once per launch.
let cached = null;
export function bubbleSiteScript(root) {
  if (cached) return cached;
  const dir = path.join(root, "ui/vendor/soap-bubble");
  const parts = ["soap-bubble-shaders", "soap-bubble-gl", "soap-bubble-renderer"].map((n) => {
    let src = fs.readFileSync(path.join(dir, `${n}.js`), "utf8");
    src = src.replace(/^import\s*\{[^}]*\}\s*from\s*'[^']+';?/gm, "");
    src = src.replace(/import\('\.\.\/html-to-image\/index\.js'\)/g, "Promise.reject(new Error('no backdrop capture here'))");
    src = src.replace(/^export (?=const|function|let|class)/gm, "");
    return `// ---- ${n} ----\n${src}`;
  });
  const site = fs.readFileSync(path.join(root, "ui/gp-bubble-site.js"), "utf8");
  cached = `(() => { if (window.__gpBubbleSite) return;\n${parts.join("\n")}\nconst __engine = { createSoapBubbleRenderer, normalizeSoapBubble };\n${site}\n})();`;
  return cached;
}
