// file_search and file_grep on Windows, which has no find and no grep: tools/find-files.js looks by itself. Checked on any
// system by saying it is Windows and leaving no program in the PATH; where find and grep exist, their answers are the measure.
// Also: a regular expression that never ends is stopped, and the app goes on meanwhile.
// Run: node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-file-search.mjs
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, truncateSync, statSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 400)}` : ''}`)
}

const { platform } = process
const { PATH } = process.env
Object.defineProperty(process, 'platform', { value: 'win32' })
const { fileSearch, fileGrep } = await import('../src/main/tools/files.js')

const dir = mkdtempSync(join(tmpdir(), 'ghost-search-'))
const at = (...parts) => join(dir, ...parts)
const put = (path, content) => {
  mkdirSync(join(at(path), '..'), { recursive: true })
  writeFileSync(at(path), content)
}
const search = async (pattern, directory = dir) => {
  const r = await fileSearch({ pattern, directory })
  return r.error || r.files.map((f) => f.slice(dir.length + 1).replaceAll('\\', '/')).join(' ')
}
const grep = async (pattern, where) => {
  const r = await fileGrep({ pattern, ...where })
  return (r.error || r.matches).replaceAll(dir, '…').replaceAll('\\', '/')
}

try {
  process.env.PATH = at('nothing') // no find and no grep, as on Windows
  put('Report.PDF', '')
  put('b[1].pdf', '')
  put('one/two/three/deep.pdf', '')
  put('one/two/three/four/deeper.pdf', '')
  put('one/letters.pdf/note.md', '')
  symlinkSync(dir, at('one', 'round'), 'junction') // leads back to the start, for ever

  // --- file_search: wildcards as find -name has them
  const all = await search('*.pdf')
  check(all === 'Report.PDF b[1].pdf one/letters.pdf one/two/three/deep.pdf', 'file_search on Windows: big or small letters, folders too, four levels down, and no link is followed', all)
  const wild = [await search('?eport.*'), await search('[ab]*'), await search('[!a-q]*'), await search('*[[]*'), await search('b\\[1].pdf'), await search('report')]
  check(wild.join(' | ') === 'Report.PDF | b[1].pdf | Report.PDF one/round one/two one/two/three | b[1].pdf | b[1].pdf | ', '…with ? [ab] [!ab] and \\', wild.join(' | '))
  for (let i = 0; i < 60; i++) put(`many/sub/file${i}.log`, '')
  put('near.log', '')
  const many = (await search('*.log')).split(' ')
  check(many.length === 50 && many[0] === 'near.log', '…the first fifty, the near ones first', `${many.length} ${many[0]}`)
  const missing = await search('*', at('no such folder'))
  check(/^Search failed: there is no .*no such folder/.test(missing), 'a folder that is not there: said so', missing)

  // --- file_grep: the lines around a match, in grep's form
  put('src/a.txt', 'first\nthe Needle\nafter\n\nfar\nneedle again\n')
  put('src/windows.txt', 'x\r\nneedle\r\ny\r\n')
  put('src/utf16.txt', Buffer.from('\uFEFFneedle in UTF-16: ü\r\n', 'utf16le'))
  put('src/picture.png', Buffer.from('needle\0needle'))
  for (const folder of ['node_modules', '.git', 'dist', 'out', '.cache', '.npm', '.local', 'AppData']) put(`src/${folder}/x.txt`, 'needle')
  const found = await grep('needle', { directory: at('src') })
  const blocks = ['…/src/a.txt-1-first', '…/src/a.txt:2:the Needle', '…/src/a.txt-3-after', '--', '…/src/a.txt-5-far', '…/src/a.txt:6:needle again', '--', '…/src/utf16.txt:1:needle in UTF-16: ü', '--', '…/src/windows.txt-1-x', '…/src/windows.txt:2:needle', '…/src/windows.txt-3-y']
  check(found === blocks.join('\n'), 'file_grep on Windows: a line before and after, no pictures, node_modules or AppData; PowerShell\'s UTF-16 is read', found)
  const inFile = await grep('needle', { path: at('src', 'a.txt') })
  check(inFile === '1-first\n2:the Needle\n3-after\n4-\n5-far\n6:needle again', '…in one file: two lines around, without its name', inFile)
  put('signs.txt', 'foo|bar\nfoo\na+b\naab\n**bold**\nüber\nf(x)\n12:30\n')
  const signs = async (re) => (await grep(re, { path: at('signs.txt') })).split('\n').filter((l) => /^\d+:/.test(l)).map((l) => l.split(':')[0]).join(',')
  const basic = [await signs('foo\\|b+'), await signs('foo|bar'), await signs('a\\+b'), await signs('**bold**'), await signs('\\<Über\\>'), await signs('f(x)'), await signs('[[:digit:]]\\{2\\}:'), await signs('^foo$')]
  check(basic.join(' ') === '1,2 1 4 5 6 7 8 2', "…with grep's regular expressions, where \\| is the sign and | a letter", basic.join(' '))
  put('saved page.html', `${'x'.repeat(3e6)}<p>the needle</p>${'😀'.repeat(1e5)}`)
  const long = await grep('needle', { path: at('saved page.html') })
  check(long.length < 1100 && /^1:…x+<p>the needle<\/p>/.test(long) && long.isWellFormed(), '…a page that is one long line: the part around the match', `${long.length} ${long.slice(0, 80)}`)
  const broken = await grep('[a-', { directory: dir })
  check(/^Grep failed: .*no \]/.test(broken), 'a pattern that is none: said so', broken)
  put('cloud/big.txt', '')
  truncateSync(at('cloud', 'big.txt'), 9000)
  if (statSync(at('cloud', 'big.txt')).blocks === 0) {
    const cloud = await grep('needle', { directory: at('cloud') })
    check(cloud === 'No matches found.\n[Not searched: 1 file that OneDrive only has online]', 'a file with nothing on the disk is not read, and named', cloud)
  }

  // --- A regular expression that never ends. It ran in the app itself, that would be the end of the app.
  put('trap.txt', 'a'.repeat(60) + 'c\n')
  const { grepFiles } = await import('../src/main/tools/find-files.js')
  let beats = 0
  const heart = setInterval(() => beats++, 20)
  const began = performance.now()
  const ended = await grepFiles(at('trap.txt'), '\\(a*\\)*b', 1, 1500).then(() => 'an answer', (e) => (e.killed ? 'stopped' : e.message))
  const took = Math.round(performance.now() - began)
  clearInterval(heart)
  check(ended === 'stopped' && took < 4000 && beats > 20, 'a search without an end is stopped, and the app goes on meanwhile', `${ended}, ${took} ms, ${beats} beats`)

  // --- The same question to find and grep.
  if (platform !== 'win32') {
    process.env.PATH = PATH
    const program = (cmd, args) => {
      try {
        return execFileSync(cmd, args, { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'ignore'] })
      } catch (e) {
        return e.stdout
      }
    }
    const same = (a, b) => a.split('\n').filter(Boolean).sort().join('\n') === b.split('\n').filter(Boolean).sort().join('\n')
    const names = ['*', '*.pdf', '[a-c]*', '[!a-c]*', '*e*r*', '?', '*.*.*', '[[:digit:]]*', '[]x]*', '[x', '\\*', 'one']
    const otherNames = []
    for (const p of names) if (!same(program('find', [at('one'), '-maxdepth', '4', '-iname', p]), (await fileSearch({ pattern: p, directory: at('one') })).files.join('\n'))) otherNames.push(p)
    check(!otherNames.length, `find gives the same (${names.length} patterns)`, otherNames.join('  '))
    const patterns = ['needle', '^', '^$', '.', 'x*', '*b', 'a\\?b', 'a\\{1,2\\}b', '\\(o\\)\\1', '[^a-z]', '^[^a-z]*$', '[]|]', '\\bfoo\\b', '\\w\\+(', '(x)$', 'r$\\|^a', '\\*\\*', 'needle\nüber', '[[:space:]]', 'nothing like it']
    const otherLines = []
    for (const p of patterns) {
      for (const file of ['signs.txt', 'src/a.txt']) {
        const r = await fileGrep({ pattern: p, path: at(file) })
        if ((program('grep', ['-n', '-C', '2', '-i', '--', p, at(file)]).trimEnd() || 'No matches found.') !== r.matches) otherLines.push(`${p} in ${file}`)
      }
    }
    check(!otherLines.length, `grep gives the same (${patterns.length} patterns)`, otherLines.join('  '))

    // --- Everywhere else grep itself does it, and gives every line whole.
    Object.defineProperty(process, 'platform', { value: platform })
    const own = await grep('needle', { path: at('saved page.html') })
    check(own === long, 'file_grep on Linux and macOS: of a page that is one long line also just the part around the match', `${own.length} ${own.slice(0, 80)}`)
    put('src/12-3:4/b.txt', 'needle: 5-6\n')
    const tree = await fileGrep({ pattern: 'needle', directory: at('src') })
    const skip = ['node_modules', '.git', 'dist', 'out', '.cache', '.npm', '.local'].map((d) => `--exclude-dir=${d}`)
    const plain = program('grep', ['-rn', '-C', '1', '-i', ...skip, '--', 'needle', at('src')]).split('\n').filter(Boolean).join('\n')
    check(tree.matches === plain && /12-3:4\/b\.txt:1:needle: 5-6/.test(plain), '…a whole folder comes as grep writes it', tree.matches)
    put('trap long.txt', `${'a'.repeat(5000)}c\n`)
    const start = performance.now()
    const first = await grep('\\(a*\\)*b\\|c', { path: at('trap long.txt') })
    check(/^1:a{1000}…$/.test(first) && performance.now() - start < 3000, '…and an expression that would never end here gives the beginning of the line', `${Math.round(performance.now() - start)} ms ${first.slice(0, 60)}`)
  }
} catch (e) {
  check(false, 'the search does not crash', e.stack || e.message)
} finally {
  process.env.PATH = PATH
  rmSync(dir, { recursive: true, force: true })
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
