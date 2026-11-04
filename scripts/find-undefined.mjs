#!/usr/bin/env node
// Lists identifiers that are used but never declared or imported in the given JS files (ESM).
// A cheap stand-in for a linter after moving code between files. Needs @babel/parser and
// @babel/traverse (present in pc-app/node_modules).
//   node scripts/find-undefined.mjs file.js [more.js ...]
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const require = createRequire(join(process.cwd(), 'package.json'))
const { parse } = require('@babel/parser')
const traverse = require('@babel/traverse').default
const GLOBALS = new Set(['process', 'console', 'Buffer', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'URL', 'URLSearchParams', 'AbortController', 'AbortSignal', 'fetch', 'Promise', 'Symbol', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Date', 'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'RegExp', 'Error', 'TypeError', 'RangeError', 'Infinity', 'NaN', 'undefined', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'structuredClone', 'queueMicrotask', 'TextDecoder', 'TextEncoder', 'globalThis', 'Intl', 'Uint8Array', 'ArrayBuffer', 'Reflect', 'Proxy', 'BigInt', 'performance', 'atob', 'btoa', 'AggregateError', 'Float32Array', 'Int16Array', 'DataView', 'Blob', 'FormData', 'Headers', 'Request', 'Response', 'EventTarget', 'Event', 'require', 'module', 'exports', '__dirname', '__filename'])
let total = 0
for (const file of process.argv.slice(2)) {
  const ast = parse(readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['jsx'] })
  const missing = new Map()
  traverse(ast, {
    ReferencedIdentifier(path) {
      const n = path.node.name
      if (path.scope.hasBinding(n) || GLOBALS.has(n)) return
      if (!missing.has(n)) missing.set(n, path.node.loc?.start.line)
    }
  })
  for (const [n, line] of missing) { console.log(`${file}:${line}  ${n} is not defined`); total++ }
}
console.log(total ? `${total} undefined name(s)` : 'no undefined names')
process.exit(total ? 1 : 0)
