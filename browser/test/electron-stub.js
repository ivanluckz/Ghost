// Lets a unit test in plain Node import the modules in electron/: "electron" and the app's own start file (electron/main.js)
// are stand-ins, whose every export takes any call and gives itself back. Import this file first, then the module with a
// dynamic import(). What a test needs from main.js it puts in globalThis.mainStub before that: { send, settings, … }.
import { registerHooks } from "node:module";
import fs from "node:fs";

const dir = new URL("../electron/", import.meta.url), names = { electron: new Set(), "./main.js": new Set() };
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".js")))
  for (const [, list, from] of fs.readFileSync(new URL(f, dir), "utf8").matchAll(/import\s*\{([^}]+)\}\s*from\s*"(electron|\.\/main\.js)"/g)) for (const n of list.split(",")) if (n.trim()) names[from].add(n.trim().split(/\s+as\s+/)[0]);
const any = `const any = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : any), apply: () => any, construct: () => any });\n`;
const source = {
  "stub:electron": `${any}${[...names.electron].map((n) => `export const ${n} = any;`).join("\n")}\nexport default any;`,
  "stub:main": `${any}const given = globalThis.mainStub ?? {};\n${[...names["./main.js"]].map((n) => `export const ${n} = given.${n} ?? any;`).join("\n")}`,
};
const isMain = (id, from) => id === "./main.js" && String(from).startsWith(dir.href);
registerHooks({
  resolve: (id, ctx, next) => (id === "electron" || isMain(id, ctx.parentURL) ? { url: id === "electron" ? "stub:electron" : "stub:main", format: "module", shortCircuit: true } : next(id, ctx)),
  load: (url, ctx, next) => (source[url] ? { format: "module", source: source[url], shortCircuit: true } : next(url, ctx)),
});
