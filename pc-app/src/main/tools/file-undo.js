// Reversible file operations + an in-memory undo stack. The agent uses these instead of raw
// writes when the user might want to take an action back — moves, renames, creates, deletes and
// content writes all snapshot what they replaced, so "undo that" restores it. Snapshots live in
// a trash dir under userData; the stack itself just holds closures (nothing runs until undo).
import { promises as fs } from 'node:fs'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, dirname, basename } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { app } from 'electron'

const MAX_STACK = 50
const stack = [] // { id, label, at, backup, undo: async () => void, guard: async () => string }
let trashPurged = false

function trashDir() {
  const d = join(app.getPath('userData'), 'undo-trash')
  if (!trashPurged) {
    // Stack is in-memory only, so anything left from a previous process is orphaned.
    trashPurged = true
    try { rmSync(d, { recursive: true, force: true }) } catch {}
  }
  if (!existsSync(d)) mkdirSync(d, { recursive: true })
  return d
}

// Expand ~ and resolve relative paths against $HOME — the agent's cwd everywhere else
// (terminal_run, shell sessions, the Claude SDK query). process.cwd() is the app repo because
// the launcher cd's there, which is never what the user means. Shared with files.js.
export function resolvePath(p) {
  const s = String(p || '').trim()
  if (!s || s === '.' || s === '~') return homedir()
  // Windows paths may say ~\Documents as well as ~/Documents.
  if (s.startsWith('~/') || (process.platform === 'win32' && s.startsWith('~\\'))) return join(homedir(), s.slice(2))
  return resolve(homedir(), s) // absolute paths pass through unchanged
}

// Mutating ops must never inherit the search tools' "empty means $HOME" default — a blank
// `path` from a malformed tool call would otherwise target the home directory itself.
function requirePath(p) {
  if (!String(p ?? '').trim()) throw new Error('path is required')
  return resolvePath(p)
}

// Best-effort: cleanup failures must never fail the user-visible operation.
async function discardBackup(backup) {
  if (!backup) return
  try { await fs.rm(backup, { force: true }) } catch {}
}

// Content fingerprint of a file (null = missing). Undo compares it with what the step left behind, so
// it never throws away changes made later — e.g. by Claude's Edit tool, which isn't on this stack.
async function fingerprint(p) {
  try {
    return createHash('sha1').update(await fs.readFile(p)).digest('hex')
  } catch {
    return null
  }
}
const changedSince = async (p, fp) => {
  const now = await fingerprint(p)
  return now !== null && now !== fp ? `${p} has changed since then` : ''
}

function push(label, undo, backup = null, guard = null) {
  stack.push({ id: randomUUID(), label, at: Date.now(), backup, undo, guard })
  while (stack.length > MAX_STACK) {
    const dropped = stack.shift()
    void discardBackup(dropped.backup)
  }
  return label
}

async function snapshot(path) {
  const dest = join(trashDir(), `${randomUUID()}-${basename(path)}`)
  await fs.copyFile(path, dest)
  return dest
}

// Puts a snapshot back. The copy is made beside the file and takes its place when it is complete: half a file (the disk
// is full) would look like a change somebody made since, and the next try would refuse to touch it.
async function restore(backup, path) {
  await fs.mkdir(dirname(path), { recursive: true }) // its folder may have been removed since
  const p = await fs.realpath(path).catch(() => path) // through a link, the way it was written
  const part = `${p}.ghost-undo`
  try {
    await fs.copyFile(backup, part)
    await fs.rename(part, p)
  } catch (err) {
    await discardBackup(part)
    if (!['EACCES', 'EPERM', 'EBUSY'].includes(err.code)) throw err
    // A folder can refuse new files, and Windows the swap, where writing into the file itself still works.
    await fs.copyFile(backup, p)
  }
}

// A write that fails half way (the disk is full) has cut the file off already. What was there before goes back into it; when
// that fails as well, the saved copy stays, and the error says where it is.
async function takeBack(path, backup, err) {
  if (!backup) await fs.rm(path, { force: true }).catch(() => {})
  else if ((await fingerprint(path)) !== (await fingerprint(backup))) {
    try {
      await fs.copyFile(backup, path)
    } catch {
      err.message += `. The version before it is saved as ${backup}`
      return
    }
  }
  await discardBackup(backup)
}

export async function writeFile(path, content = '') {
  const p = requirePath(path)
  const existed = existsSync(p)
  if (existed && (await fs.stat(p)).isDirectory()) throw new Error(`${p} is a directory — refusing`)
  const backup = existed ? await snapshot(p) : null
  try {
    await fs.mkdir(dirname(p), { recursive: true })
    await fs.writeFile(p, String(content))
  } catch (err) {
    await takeBack(p, backup, err)
    throw err
  }
  const fp = await fingerprint(p)
  push(`write ${p}`, async () => {
    if (existed && backup) await restore(backup, p)
    else await fs.rm(p, { force: true })
  }, backup, () => changedSince(p, fp))
  return `Wrote ${p}${existed ? ' (previous version can be undone)' : ' (new file; undo removes it)'}`
}

export async function createFile(path, content = '') {
  const p = requirePath(path)
  if (existsSync(p)) throw new Error(`already exists: ${p} (use file_write to overwrite)`)
  await fs.mkdir(dirname(p), { recursive: true })
  try {
    await fs.writeFile(p, String(content))
  } catch (err) {
    await takeBack(p, null, err)
    throw err
  }
  const fp = await fingerprint(p)
  push(`create ${p}`, async () => fs.rm(p, { force: true }), null, () => changedSince(p, fp))
  return `Created ${p} (undo removes it)`
}

export async function deleteFile(path) {
  const p = requirePath(path)
  if (!existsSync(p)) throw new Error(`not found: ${p}`)
  const st = await fs.stat(p)
  if (st.isDirectory()) throw new Error(`${p} is a directory — refusing (undo only covers files)`)
  const backup = await snapshot(p)
  await fs.rm(p, { force: true })
  push(`delete ${p}`, () => restore(backup, p), backup, async () => (existsSync(p) ? `${p} exists again (a new file with that name)` : ''))
  return `Deleted ${p} (undo restores it)`
}

// rename() can't cross filesystems (e.g. ~ → the Chrome OS 9p share); fall back to copy + rm.
async function moveAny(from, to) {
  try { await fs.rename(from, to) }
  catch (err) {
    if (err.code !== 'EXDEV') throw err
    await fs.cp(from, to, { recursive: true, force: true, errorOnExist: false })
    await fs.rm(from, { recursive: true, force: true })
  }
}

export async function moveFile(src, dst) {
  const s = requirePath(src)
  let d = requirePath(dst)
  // "…/Folder/" means INTO that folder, even if it doesn't exist yet (like mv into a new dir).
  if (/[\\/]$/.test(String(dst).trim())) d = join(d, basename(s))
  if (s === homedir()) throw new Error('refusing to move the home directory')
  if (!existsSync(s)) throw new Error(`not found: ${s}`)
  // Files only: the EXDEV copy+rm fallback would make a half-copied directory move irreversible.
  if ((await fs.stat(s)).isDirectory()) throw new Error(`${s} is a directory — refusing (undo only covers files)`)
  // "move report.pdf to ~/Downloads" — a directory destination means "into", like mv.
  if (existsSync(d) && (await fs.stat(d)).isDirectory()) d = join(d, basename(s))
  if (s === d) return `Already at ${d}`
  if (existsSync(d) && (await fs.stat(d)).isDirectory()) throw new Error(`${d} is a directory — refusing to overwrite it`)
  const overwrote = existsSync(d) ? await snapshot(d) : null
  try {
    await fs.mkdir(dirname(d), { recursive: true })
    await moveAny(s, d)
  } catch (err) {
    if (existsSync(s)) await takeBack(d, overwrote, err)
    throw err
  }
  const fp = await fingerprint(d)
  let back = false // the file is back already, and only the one it had replaced is missing (that part failed)
  push(`move ${s} → ${d}`, async () => {
    if (!back) {
      if (!existsSync(d)) throw new Error(`${d} is no longer there`)
      await fs.mkdir(dirname(s), { recursive: true })
      try {
        await moveAny(d, s)
      } catch (err) {
        if (existsSync(d)) await discardBackup(s) // half a copy, from one disk to another
        throw err
      }
      back = true
    }
    if (overwrote) await restore(overwrote, d)
  }, overwrote, async () => {
    const taken = back ? d : s
    return existsSync(taken) ? `${taken} exists again (a new file with that name)` : back ? '' : await changedSince(d, fp)
  })
  return `Moved ${s} → ${d} (undo puts it back)`
}

const WHY_NOT = {
  ENOSPC: 'the disk is full',
  EROFS: 'the disk is write-protected',
  EBUSY: 'another program has the file open',
  EPERM: 'the file is write-protected, or another program has it open',
  EACCES: 'the file or its folder is write-protected, or another program has it open'
}

// One after the other: two calls at once would both take back the same step.
let undoing = Promise.resolve()
export function undoLast() {
  const turn = undoing.then(undoStep)
  undoing = turn.catch(() => {})
  return turn
}

async function undoStep() {
  const entry = stack[stack.length - 1]
  if (!entry) throw new Error('nothing to undo')
  const problem = entry.guard ? await entry.guard() : ''
  if (problem) {
    throw new Error(
      `Not undone: ${problem}. Undoing "${entry.label}" now would lose those later changes, so it stays on the undo list.`
    )
  }
  try {
    await entry.undo()
  } catch (err) {
    const copy = entry.backup && existsSync(entry.backup) ? ` The saved copy is ${entry.backup}.` : ''
    throw new Error(`Not undone: ${WHY_NOT[err.code] || err.message}. "${entry.label}" stays on the undo list and can be tried again.${copy}`)
  }
  // Only after the restore succeeded. A step added meanwhile is on top of it.
  const at = stack.indexOf(entry)
  if (at >= 0) stack.splice(at, 1)
  await discardBackup(entry.backup)
  return `Undid: ${entry.label}`
}

export function undoList() {
  if (!stack.length) return 'Undo stack is empty.'
  return stack
    .slice()
    .reverse()
    .map((e, i) => `${i + 1}. ${e.label}  (${new Date(e.at).toLocaleTimeString()})`)
    .join('\n')
}
