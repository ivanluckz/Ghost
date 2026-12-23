// Reversible file tools + undo (src/main/tools/file-undo.js), the tools behind Demo 2 ("make me a
// revision plan in a new folder called Showcase… actually, undo that"). Runs against a throwaway
// $HOME, no LLM. Covers create/undo, delete/undo (content restored), move into a folder/undo,
// overwrite/undo (previous content back), undo order (last in, first out), an empty stack, and the
// refusals that keep undo honest (directories, blank paths, overwriting with create). And a restore that fails (the
// file is open in Word, the disk is full): the step and its copy stay, and the next try works. And a write or a move that
// breaks off half way: what was there before is back.
// Run: node --import ./scripts/lib/register-electron-stub.mjs scripts/smoke-file-undo.mjs
import { mkdtempSync, existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync, renameSync, rmSync, promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const HOME = mkdtempSync(join(tmpdir(), 'ghost-undo-home-'))
process.env.HOME = HOME // os.homedir() reads $HOME on Linux; set before the module resolves paths
const fu = await import('../src/main/tools/file-undo.js')
const { app } = await import('electron')

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra ? `  → ${String(extra).slice(0, 300)}` : ''}`)
}
const rejects = async (p) => {
  try {
    await p
    return ''
  } catch (e) {
    return e.message || String(e)
  }
}

try {
  const plan = join(HOME, 'Showcase', 'chemistry-revision-plan.txt')
  const msg = await fu.createFile('~/Showcase/chemistry-revision-plan.txt', 'Day 1 learn\nDay 2 practise\nDay 3 test yourself\n')
  check(existsSync(plan) && /Created/.test(msg), 'create makes the file inside a new Showcase folder', msg)
  check(/create .*chemistry-revision-plan\.txt/.test(fu.undoList()), 'undo_list shows the create')
  const u1 = await fu.undoLast()
  check(!existsSync(plan) && /Undid: create/.test(u1), 'undo removes the created file (Demo 2)', u1)

  writeFileSync(join(HOME, 'notes.txt'), 'original notes')
  await fu.deleteFile('notes.txt')
  check(!existsSync(join(HOME, 'notes.txt')), 'delete removes the file')
  await fu.undoLast()
  check(readFileSync(join(HOME, 'notes.txt'), 'utf8') === 'original notes', 'undo restores a deleted file with its content')

  mkdirSync(join(HOME, 'Screenshots'))
  writeFileSync(join(HOME, 'shot1.png'), 'png-bytes')
  const mv = await fu.moveFile('~/shot1.png', '~/Screenshots')
  check(existsSync(join(HOME, 'Screenshots', 'shot1.png')) && !existsSync(join(HOME, 'shot1.png')), 'move into a folder works like mv', mv)
  await fu.undoLast()
  check(existsSync(join(HOME, 'shot1.png')) && !existsSync(join(HOME, 'Screenshots', 'shot1.png')), 'undo puts a moved file back')

  await fu.writeFile('~/notes.txt', 'rewritten')
  check(readFileSync(join(HOME, 'notes.txt'), 'utf8') === 'rewritten', 'write overwrites')
  await fu.undoLast()
  check(readFileSync(join(HOME, 'notes.txt'), 'utf8') === 'original notes', 'undo brings the previous version back')

  // Last in, first out.
  await fu.createFile('~/a.txt', 'a')
  await fu.createFile('~/b.txt', 'b')
  await fu.undoLast()
  check(existsSync(join(HOME, 'a.txt')) && !existsSync(join(HOME, 'b.txt')), 'undo takes back the most recent change first')
  await fu.undoLast()
  check(!existsSync(join(HOME, 'a.txt')), 'a second undo takes back the one before')

  check(/nothing to undo/.test(await rejects(fu.undoLast())), 'undo with nothing left says so')
  check(/Undo stack is empty/.test(fu.undoList()), 'undo_list says the stack is empty')

  check(/directory/.test(await rejects(fu.deleteFile('~/Screenshots'))), 'deleting a folder is refused (undo only covers files)')
  check(/path is required/.test(await rejects(fu.deleteFile(''))), 'a blank path is refused, never the home folder')
  check(/already exists/.test(await rejects(fu.createFile('~/notes.txt', 'x'))), 'create refuses to overwrite an existing file')
  check(readFileSync(join(HOME, 'notes.txt'), 'utf8') === 'original notes', '…and leaves it untouched')
  check(/refusing to move the home directory/.test(await rejects(fu.moveFile('~', '~/elsewhere'))), 'moving the home folder is refused')

  // --- Regression (overnight 25 Sep): undo must not destroy changes made AFTER the step it undoes.
  // Claude edits files with its own Edit tool, which is not on the undo stack: "undo that" after an
  // edit used to pop the earlier create and delete the file, edits and all.
  await fu.createFile('~/essay.txt', 'first draft')
  writeFileSync(join(HOME, 'essay.txt'), 'first draft + two hours of edits') // an edit outside the undo tools
  const refused = await rejects(fu.undoLast())
  check(/changed since/.test(refused) && existsSync(join(HOME, 'essay.txt')), 'undo refuses to delete a created file that was edited since', refused)
  check(readFileSync(join(HOME, 'essay.txt'), 'utf8').includes('two hours'), '…and the edits are kept')
  check(/create .*essay\.txt/.test(fu.undoList()), '…and the step stays on the undo list')
  writeFileSync(join(HOME, 'essay.txt'), 'first draft') // back to what the step created
  await fu.undoLast()
  check(!existsSync(join(HOME, 'essay.txt')), 'once the file matches again, undo works')

  writeFileSync(join(HOME, 'report.txt'), 'v1')
  await fu.writeFile('~/report.txt', 'v2')
  writeFileSync(join(HOME, 'report.txt'), 'v3 typed by hand')
  check(/changed since/.test(await rejects(fu.undoLast())) && readFileSync(join(HOME, 'report.txt'), 'utf8') === 'v3 typed by hand', 'undoing a rewrite never overwrites later changes')
  writeFileSync(join(HOME, 'report.txt'), 'v2')
  await fu.undoLast()
  check(readFileSync(join(HOME, 'report.txt'), 'utf8') === 'v1', 'a clean rewrite still undoes to the previous version')

  writeFileSync(join(HOME, 'old.txt'), 'old')
  await fu.deleteFile('~/old.txt')
  writeFileSync(join(HOME, 'old.txt'), 'a NEW file with the same name')
  check(/changed since|exists again/.test(await rejects(fu.undoLast())) && readFileSync(join(HOME, 'old.txt'), 'utf8').startsWith('a NEW'), 'undoing a delete never overwrites a new file of the same name')
  rmSync(join(HOME, 'old.txt'))
  await fu.undoLast()
  check(readFileSync(join(HOME, 'old.txt'), 'utf8') === 'old', 'with the name free again, the deleted file comes back')

  // A destination ending in "/" means "into this folder", even before the folder exists.
  writeFileSync(join(HOME, 'plan.txt'), 'plan')
  const mvMsg = await fu.moveFile('~/plan.txt', '~/Showcase2/')
  check(readFileSync(join(HOME, 'Showcase2', 'plan.txt'), 'utf8') === 'plan', 'moving into a new folder ("~/Showcase2/") creates it and keeps the file name', mvMsg)
  await fu.undoLast()
  check(existsSync(join(HOME, 'plan.txt')), '…and undo puts it back')
  writeFileSync(join(HOME, 'plan2.txt'), 'plan2')
  await fu.moveFile(join(HOME, 'plan2.txt'), join(HOME, 'Abs') + '/')
  check(existsSync(join(HOME, 'Abs', 'plan2.txt')), 'the same with an absolute folder path ending in "/"')

  // --- A restore that fails. The step was taken off the list first, so it and the saved copy were lost.
  const at = (name) => join(HOME, name)
  const text = (name) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8') : '(missing)')
  const thesis = () => writeFileSync(at('thesis.txt'), 'three months of work')
  // One undo, while whatever is written to a file that `matches` fails with that code.
  const failing = async (matches, code) => {
    const real = { copyFile: fsp.copyFile, rename: fsp.rename }
    for (const method of ['copyFile', 'rename'])
      fsp[method] = async (from, to) => {
        if (!matches(to)) return real[method](from, to)
        if (code === 'ENOSPC') writeFileSync(to, readFileSync(from, 'utf8').slice(0, 3)) // it gets that far
        throw Object.assign(new Error(`${code}: made up`), { code })
      }
    const said = await rejects(fu.undoLast())
    Object.assign(fsp, real)
    return said
  }

  thesis()
  await fu.writeFile('~/thesis.txt', 'oops')
  rmSync(at('thesis.txt'))
  mkdirSync(at('thesis.txt')) // a folder in its place: a real failure, on every system
  const inTheWay = await rejects(fu.undoLast())
  const copy = /The saved copy is (.*)\.$/.exec(inTheWay)?.[1]
  check(/^Not undone: /.test(inTheWay) && /write .*thesis\.txt/.test(fu.undoList()) && copy && readFileSync(copy, 'utf8') === 'three months of work', 'a restore that fails keeps the step and its copy, and says so', inTheWay)
  rmSync(at('thesis.txt'), { recursive: true })
  const again = await fu.undoLast().catch((e) => e.message)
  check(text('thesis.txt') === 'three months of work' && !existsSync(copy), '…and once the way is free, undo works', again)

  thesis()
  await fu.writeFile('~/thesis.txt', 'oops')
  const open = await failing((to) => to === at('thesis.txt'), 'EBUSY')
  check(/another program has the file open/.test(open) && text('thesis.txt') === 'oops' && !readdirSync(HOME).some((f) => f.includes('ghost-undo')), 'open in another program: said in plain words, nothing changed, nothing left behind', open)
  await fu.undoLast().catch(() => {})
  check(text('thesis.txt') === 'three months of work', '…and undone when it is closed', text('thesis.txt'))

  thesis()
  await fu.deleteFile('~/thesis.txt')
  const full = await failing(() => true, 'ENOSPC')
  check(/the disk is full/.test(full) && !existsSync(at('thesis.txt')), 'a full disk leaves no half file', `${full} ${text('thesis.txt')}`)
  const freed = await fu.undoLast().catch((e) => e.message)
  check(text('thesis.txt') === 'three months of work', '…which the next try would have taken for a new one', freed)

  thesis()
  await fu.moveFile('~/thesis.txt', '~/moved.txt')
  renameSync(at('moved.txt'), at('elsewhere.txt'))
  const gone = await rejects(fu.undoLast())
  check(/moved\.txt is no longer there/.test(gone) && /move .*thesis\.txt/.test(fu.undoList()), 'a moved file that is gone since: said, and kept', gone)
  renameSync(at('elsewhere.txt'), at('moved.txt'))
  await fu.undoLast().catch(() => {})
  check(text('thesis.txt') === 'three months of work' && !existsSync(at('moved.txt')), '…and moved back when it is there again', text('thesis.txt'))

  thesis()
  writeFileSync(at('taken.txt'), 'what was there before')
  await fu.moveFile('~/thesis.txt', '~/taken.txt')
  const halfWay = await failing((to) => to.startsWith(at('taken.txt')), 'ENOSPC')
  check(/Not undone/.test(halfWay) && text('thesis.txt') === 'three months of work' && text('taken.txt') === '(missing)', 'a move over another file, undone half way: the file is back, the other one not yet', halfWay)
  const rest = await fu.undoLast().catch((e) => e.message)
  check(text('taken.txt') === 'what was there before' && text('thesis.txt') === 'three months of work', '…and the next try brings that one', rest)

  // --- A write or a move that breaks off: the file is cut off by then, and its saved copy was thrown away.
  const breaksOff = async (step, methods, code = 'ENOSPC') => {
    const real = Object.fromEntries(methods.map((m) => [m, fsp[m]]))
    if (real.writeFile) fsp.writeFile = async (to, content) => {
      writeFileSync(to, content.slice(0, 3))
      throw Object.assign(new Error(`${code}: made up`), { code })
    }
    if (real.rename) fsp.rename = async () => { throw Object.assign(new Error('EXDEV: made up'), { code: 'EXDEV' }) } // from one disk to another
    if (real.cp) fsp.cp = async (from, to) => real.cp(from, to, { force: true }).then(() => fsp.writeFile(to, 'hal')).then(() => { throw Object.assign(new Error(`${code}: made up`), { code }) })
    if (real.copyFile) fsp.copyFile = async (from, to) => (to.includes('undo-trash') ? real.copyFile(from, to) : Promise.reject(Object.assign(new Error(`${code}: made up`), { code })))
    const said = await rejects(step())
    Object.assign(fsp, real)
    return said
  }
  const steps = fu.undoList()
  const saved = () => readdirSync(join(app.getPath('userData'), 'undo-trash')).length
  thesis()
  const copies = saved()
  const wrote = await breaksOff(() => fu.writeFile('~/thesis.txt', 'a new version'), ['writeFile'])
  check(/ENOSPC/.test(wrote) && text('thesis.txt') === 'three months of work' && fu.undoList() === steps && saved() === copies, 'a write that breaks off leaves the old version, and nothing to undo', `${wrote} ${text('thesis.txt')}`)
  const lost = await breaksOff(() => fu.writeFile('~/thesis.txt', 'a new version'), ['writeFile', 'copyFile'])
  const kept = /The version before it is saved as (.*)$/.exec(lost)?.[1]
  check(kept && readFileSync(kept, 'utf8') === 'three months of work', '…and when that can’t be put back either, the error says where it is', lost)
  const fresh = await breaksOff(() => fu.writeFile('~/fresh.txt', 'something new'), ['writeFile'])
  const made = await breaksOff(() => fu.createFile('~/made.txt', 'something new'), ['writeFile'])
  check(/ENOSPC/.test(fresh) && /ENOSPC/.test(made) && !existsSync(at('fresh.txt')) && !existsSync(at('made.txt')), 'a new file that breaks off leaves no half one, which the next try would run into', `${text('fresh.txt')} ${text('made.txt')}`)
  thesis()
  writeFileSync(at('taken.txt'), 'what was there before')
  const moved = await breaksOff(() => fu.moveFile('~/thesis.txt', '~/taken.txt'), ['rename', 'cp'])
  const across = await breaksOff(() => fu.moveFile('~/thesis.txt', '~/free.txt'), ['rename', 'cp'])
  check(/ENOSPC/.test(moved) && /ENOSPC/.test(across) && text('thesis.txt') === 'three months of work' && text('taken.txt') === 'what was there before' && !existsSync(at('free.txt')), 'a move to another disk that breaks off changes neither file', `${moved} ${text('taken.txt')} ${text('free.txt')}`)

  // Two calls in one answer of the AI ("undo the last two"): both took the last step, and the other was lost.
  await fu.createFile('~/one.txt', '1')
  await fu.createFile('~/two.txt', '2')
  const both = await Promise.all([fu.undoLast(), fu.undoLast()].map((p) => p.catch((e) => e.message)))
  check(!existsSync(at('one.txt')) && !existsSync(at('two.txt')) && !/one\.txt|two\.txt/.test(fu.undoList()), 'two undos at once take back two steps', JSON.stringify(both))
} catch (e) {
  fail++
  console.log('✗ unexpected error:', e?.stack || e)
} finally {
  rmSync(HOME, { recursive: true, force: true })
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
