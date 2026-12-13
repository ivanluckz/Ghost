// The GHOST terminal (the red dashboard shell, a separate repository) has a `ghost` command too. Where it is
// installed it is the front door: it hands our words to this CLI with GHOST_PRIME_DIRECT=1, and a word we do
// not know goes to it. Its shell sets GHOST_HOME to its folder.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

/** The GHOST terminal's launcher, or null: not installed, or it is the one that called us. */
export function terminalGhost(env = process.env) {
  if (env.GHOST_PRIME_DIRECT || !env.GHOST_HOME) return null
  const bin = join(env.GHOST_HOME, 'bin', 'ghost')
  return existsSync(bin) && existsSync(join(env.GHOST_HOME, 'ghost', 'cli.py')) ? bin : null
}

/** Runs it on this terminal with the same arguments; resolves its exit code. */
export function handOver(bin, argv, env = process.env) {
  const r = spawnSync(bin, argv, { stdio: 'inherit', env })
  if (r.error) throw r.error
  return r.status ?? 1
}
