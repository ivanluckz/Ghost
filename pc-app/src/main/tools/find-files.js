// file_search and file_grep where there is no find and no grep: Windows (files.js uses the programs everywhere else).
// The same answers in the same form, from a worker thread: a regular expression can take for ever over one long line,
// and only a worker can be stopped in the middle of it while the app goes on.
import { runInNewContext } from 'node:vm'
import { Worker } from 'node:worker_threads'

const MOST = 50 // files.js gives no more
// As in the call of grep in files.js. AppData is what .cache and .local are on Linux: huge, and none of it the user's own.
const NOT_IN = ['node_modules', '.git', 'dist', 'out', '.cache', '.npm', '.local', 'AppData']

// find base -maxdepth 4 -name pattern; big and small letters are the same, as they are for Windows.
export const findFiles = (base, pattern, timeoutMs) =>
  inWorker({ base, name: fromWildcards(pattern), depth: 4, not: [], most: MOST }, timeoutMs)

// grep -n -i -C around -- pattern target, and -r with a folder.
export const grepFiles = (target, pattern, around, timeoutMs) =>
  inWorker({ base: target, text: fromGrep(pattern), around, depth: Infinity, not: NOT_IN, most: MOST }, timeoutMs)

// A saved web page can be one line of a megabyte, and no AI takes that: the part around the match is enough.
const cut = (line, hit = 0) => {
  const from = Math.max(0, hit - 200)
  return line.length > 1000 ? `${from ? '…' : ''}${line.slice(from, from + 1000)}…` : line
}

/** The same for the lines of the real grep, asked with --null. It doesn't say where in a line the match is. */
export function shorten(lines, pattern) {
  const parts = lines.map((line) => /^(?:([^\0]*)\0)?(\d+)([:-])([^]*)$/.exec(line))
  const long = parts.map((p) => (p?.[3] === ':' && p[4].length > 1000 ? p[4] : ''))
  let hits = []
  try {
    if (long.some(Boolean)) hits = runInNewContext('long.map((text) => text && re.exec(text)?.index)', { long, re: fromGrep(pattern) }, { timeout: 500 })
  } catch {} // an expression that never ends here, or one that only grep understands: then the beginning of the line
  return parts.map((p, i) => (p ? `${p[1] ? p[1] + p[3] : ''}${p[2]}${p[3]}${cut(p[4], hits[i] || 0)}` : lines[i]))
}

function inWorker(job, timeoutMs) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(`(${look})(${cut})`, { eval: true, workerData: job })
    const timer = setTimeout(() => {
      worker.terminate()
      reject(Object.assign(new Error('it took too long'), { killed: true })) // like a program that ran into its timeout
    }, timeoutMs)
    worker.once('message', (lines) => resolve({ stdout: lines.join('\n').toWellFormed() }))
    worker.once('error', reject)
    worker.once('exit', () => clearTimeout(timer))
  })
}

// This is what runs in the worker. Only its text gets there, so it must not use anything else of this file.
function look(cut) {
  const { readdirSync, lstatSync, statSync, fstatSync, openSync, readSync, closeSync } = process.getBuiltinModule('node:fs')
  const { join, basename } = process.getBuiltinModule('node:path')
  const { StringDecoder } = process.getBuiltinModule('node:string_decoder')
  const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads')
  const { base, name, text, around, depth, not, most } = workerData
  const lines = []
  const buffer = text && Buffer.allocUnsafe(1024 * 1024)
  let online = 0

  const grep = (file, prefix) => {
    const fd = openSync(file, 'r')
    try {
      const { size, blocks } = fstatSync(fd)
      // OneDrive has the name here and the content on the internet: reading it would download it, one file after the other.
      if (size > 4096 && blocks === 0) return online++
      let utf16
      let decoder
      let rest = ''
      let n = 0 // the line we are at
      let given = 0 // the last one given
      let after = 0 // how many more to give behind a match
      const before = [] // the ones just passed
      const give = (at, sign, line, hit) => {
        lines.push(`${prefix ? file + sign : ''}${at}${sign}${cut(line, hit)}`)
        given = at
      }
      for (let got = 1; got; ) {
        got = readSync(fd, buffer)
        const bytes = buffer.subarray(0, got)
        // PowerShell and Notepad write UTF-16 as well, where every second byte is 0. In any other file a 0 means: no text.
        utf16 ??= bytes[0] === 0xff && bytes[1] === 0xfe
        if (!utf16 && bytes.includes(0)) return
        decoder ??= new StringDecoder(utf16 ? 'utf16le' : 'utf8')
        const read = (got ? decoder.write(bytes) : decoder.end()).split('\n')
        read[0] = rest + read[0]
        rest = got ? read.pop() : ''
        if (!got && !read[0]) return // the file ended with its last line
        for (let line of read) {
          if (++n === 1) line = line.replace(/^\uFEFF/, '')
          if (line.endsWith('\r')) line = line.slice(0, -1)
          const hit = text.exec(line)
          if (hit) {
            if (lines.length && (!given || n - before.length > given + 1)) lines.push('--')
            before.forEach((passed, i) => give(n - before.length + i, '-', passed))
            before.length = 0
            give(n, ':', line, hit.index)
            after = around
          } else if (after) {
            after--
            give(n, '-', line)
          } else if (before.push(line) > around) before.shift()
          if (lines.length >= most) return
        }
      }
    } finally {
      closeSync(fd)
    }
  }

  const isFolder = statSync(base, { throwIfNoEntry: false })?.isDirectory()
  if (isFolder == null) throw new Error(`there is no ${base}`)
  if (name?.test(basename(base))) lines.push(base)
  if (text && !isFolder) grep(base, false)
  const folders = isFolder ? [[base, 1]] : [] // the near ones first: only the first lines are given
  for (const [folder, level] of folders) {
    let entries = []
    try {
      entries = readdirSync(folder, { withFileTypes: true })
    } catch {} // not ours to read
    for (const entry of entries) {
      if (lines.length >= most) break
      const path = join(folder, entry.name)
      if (name?.test(entry.name)) lines.push(path)
      try {
        // Links are not followed, as find and grep do it: they can lead in a circle. What OneDrive keeps is listed as a
        // link too, but is a normal folder or file when it is asked itself.
        const kind = entry.isSymbolicLink() ? lstatSync(path) : entry
        if (text && kind.isFile()) grep(path, true)
        if (kind.isDirectory() && level < depth && !not.includes(entry.name)) folders.push([path, level + 1])
      } catch {} // gone, or in use by a program that lets nobody else read it
    }
    if (lines.length >= most) break
  }
  if (online) lines.push(...(lines.length ? [] : ['No matches found.']), `[Not searched: ${online} file${online === 1 ? '' : 's'} that OneDrive only has online]`)
  parentPort.postMessage(lines)
}

// --- Patterns: what find and grep understand, as regular expressions of JavaScript.
const literal = (c) => c.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&')
const CLASSES = {
  alpha: '\\p{L}', digit: '0-9', alnum: '\\p{L}\\p{N}', upper: '\\p{Lu}', lower: '\\p{Ll}', space: '\\s', blank: ' \\t',
  punct: '!-\\/:-@\\[-`{-~', xdigit: '0-9A-Fa-f', cntrl: '\\0-\\x1f\\x7f', print: ' -~\\p{L}\\p{N}', graph: '!-~\\p{L}\\p{N}'
}
// What stands in [a-z], [^a-z] or [[:digit:]_]. A ] right at the start is one of the characters.
const IN_SET = /((?:\[:\w+:\]|[^])(?:\[:\w+:\]|[^\]])*)/.source
const set = (not, chars) =>
  `[${not && '^'}${chars.replace(/\[:(\w+):\]|[\\^[\]]/g, (c, name) => (name ? (CLASSES[name] ?? '') : `\\${c}`))}]`

const fromWildcards = (pattern) => {
  const parts = new RegExp(`\\[([!^]?)${IN_SET}\\]|\\\\?([^])`, 'gu')
  const re = pattern.replace(parts, (part, not, chars, c) => (chars ? set(not, chars) : part === '*' ? '.*' : part === '?' ? '.' : literal(c)))
  return new RegExp(`^${re}$`, 'isu')
}

const WORD = '[\\p{L}\\p{M}\\p{N}_]' // é and ü are letters for grep
const GREP_SIGNS = {
  '(': '(', ')': ')', '{': '{', '}': '}', '|': '|', '+': '+', '?': '?',
  w: WORD, W: WORD.replace('[', '[^'), s: '\\s', S: '\\S', d: '[0-9]',
  '<': `(?<!${WORD})(?=${WORD})`, '>': `(?<=${WORD})(?!${WORD})`,
  b: `(?:(?<!${WORD})(?=${WORD})|(?<=${WORD})(?!${WORD}))`, B: `(?:(?<=${WORD})(?=${WORD})|(?<!${WORD})(?!${WORD}))`
}

// grep's basic regular expressions, where \( \) \{ \} \| \+ \? are the signs and the same without a \ are plain text:
// the other way round than in JavaScript. A line break in the pattern stands between two patterns.
function fromGrep(pattern) {
  const parts = new RegExp(`\\[(\\^?)${IN_SET}\\]|(\\\\?)([^])`, 'gu')
  let before = 'start' // of an expression: only there a ^ is a sign, and a * is none
  const re = pattern.replace(parts, (part, not, chars, escaped, c, at) => {
    const was = before
    before = ['\n', '\\(', '\\|'].includes(part) || (part === '^' && was === 'start') ? 'start' : part === '*' && was !== 'start' ? 'star' : ''
    if (chars) return set(not, chars)
    if (escaped) return /[1-9]/.test(c) ? part : (GREP_SIGNS[c] ?? literal(c))
    if (c === '\n') return '|'
    if (c === '[') throw new Error('a [ in the pattern has no ]')
    if (c === '*' && was === 'star') return '' // "e**" is "e*" for grep, and an error here
    const sign = c === '.' || (c === '*' && was !== 'start') || (c === '^' && was === 'start') || (c === '$' && /^($|\n|\\[)|])/.test(pattern.slice(at + 1)))
    return sign ? c : literal(c)
  })
  return new RegExp(re, 'iu')
}
