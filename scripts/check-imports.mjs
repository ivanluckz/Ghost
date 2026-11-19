#!/usr/bin/env node
// For a set of ESM files that import each other by relative path: every imported name must be exported.
//   node scripts/check-imports.mjs dir/*.js
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, dirname, resolve, basename } from 'node:path'
const require = createRequire(join(process.cwd(), 'package.json'))
const { parse } = require('@babel/parser')
const files = process.argv.slice(2).map((f) => resolve(f))
// Every name a declaration binds: plain names, and the parts of { a, b: c, ...d } and [e, f] patterns.
const bound = (p, out) => { if (!p) return; if (p.type === 'Identifier') out.add(p.name); else if (p.type === 'ObjectPattern') p.properties.forEach((q) => bound(q.type === 'RestElement' ? q.argument : q.value, out)); else if (p.type === 'ArrayPattern') p.elements.forEach((q) => bound(q, out)); else if (p.type === 'AssignmentPattern') bound(p.left, out); else if (p.type === 'RestElement') bound(p.argument, out) }
const ALL = { has: () => true } // export * from …: anything may come from there
const exportsOf = (file) => { const ast = parse(readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['jsx'] }); const out = new Set(); for (const n of ast.program.body) { if (n.type === 'ExportAllDeclaration' && !n.exported) return ALL; if (n.type === 'ExportNamedDeclaration') { if (n.declaration?.id) out.add(n.declaration.id.name); n.declaration?.declarations?.forEach((d) => bound(d.id, out)); n.specifiers?.forEach((s) => out.add(s.exported.name)) } } return out }
const cache = new Map(); let bad = 0
for (const f of files) {
  const ast = parse(readFileSync(f, 'utf8'), { sourceType: 'module', plugins: ['jsx'] })
  for (const n of ast.program.body) {
    if (n.type !== 'ImportDeclaration' || !n.source.value.startsWith('.')) continue
    const target = resolve(dirname(f), n.source.value)
    if (!files.includes(target)) continue
    if (!cache.has(target)) cache.set(target, exportsOf(target))
    for (const s of n.specifiers) if (s.type === 'ImportSpecifier' && !cache.get(target).has(s.imported.name)) { console.log(`${basename(f)} imports ${s.imported.name} from ${basename(target)}, which does not export it`); bad++ }
  }
}
console.log(bad ? `${bad} bad import(s)` : 'all relative imports resolve')
process.exit(bad ? 1 : 0)
