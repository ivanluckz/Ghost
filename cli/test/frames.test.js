// node --test cli/test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLIENT_FRAMES, SERVER_FRAMES, PROTOCOL, framer, encode, describeEvent } from '../src/frames.js'
import { studioPaths } from '../src/studio.js'
import { bridgeFile } from '../src/pcapp.js'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('protocol constants are what Studio implements', () => {
  assert.equal(PROTOCOL, 1)
  assert.deepEqual(CLIENT_FRAMES, ['hello', 'ask', 'answer', 'stop', 'open', 'browse', 'status', 'layout'])
  assert.deepEqual(SERVER_FRAMES, ['ready', 'event', 'result', 'error'])
})

test('framer reassembles frames split across chunks and skips junk', () => {
  const got = []
  const feed = framer((f) => got.push(f))
  feed('{"type":"ready","ver')
  feed('sion":"1"}\n{"type":"res')
  feed('ult","id":"a"}\nnot json\n\n')
  assert.deepEqual(got, [{ type: 'ready', version: '1' }, { type: 'result', id: 'a' }])
  assert.equal(encode({ type: 'hello' }), '{"type":"hello"}\n')
})

test('describeEvent turns agent events into terminal lines', () => {
  assert.deepEqual(describeEvent({ kind: 'text', text: 'hi' }), { inline: 'hi' })
  assert.equal(describeEvent({ kind: 'tool_start', name: 'Edit', input: { file_path: '/home/me/x.ts' } }).line, '  ▸ Edit ~/x.ts')
  assert.equal(describeEvent({ kind: 'tool_end', id: 't', isError: false }), null)
  assert.match(describeEvent({ kind: 'result', turns: 2, cost: 0.1234 }).line, /2 turns · \$0\.123/)
  assert.ok(describeEvent({ kind: 'approval', id: 'a1', req: { kind: 'edit', title: 'x' } }).approval)
})

test('paths: env overrides win, defaults are owner-local', () => {
  const p = studioPaths({ GHOST_SOCK: '/tmp/s.sock', GHOST_TOKEN_FILE: '/tmp/t' })
  assert.equal(p.sock, '/tmp/s.sock'); assert.equal(p.tokenFile, '/tmp/t')
  const d = studioPaths({ XDG_CONFIG_HOME: '/cfg' })
  assert.match(d.tokenFile, /^\/cfg\/Ghost Studio\/cli\.token$/)
  assert.match(bridgeFile({ XDG_CONFIG_HOME: '/cfg' }), /\/cfg\/Ghost-Prime Link\/bridge\.json$/)
  // Studio's current builds still use the old names: their env and their install are found too.
  const o = studioPaths({ SPECTRE_SOCK: '/tmp/o.sock', SPECTRE_TOKEN_FILE: '/tmp/o' })
  assert.equal(o.sock, '/tmp/o.sock'); assert.equal(o.tokenFile, '/tmp/o')
  const cfg = mkdtempSync(join(tmpdir(), 'ghost-cli-'))
  mkdirSync(join(cfg, 'Spectre Studio')); writeFileSync(join(cfg, 'Spectre Studio', 'cli.token'), 'x')
  assert.equal(studioPaths({ XDG_CONFIG_HOME: cfg }).tokenFile, join(cfg, 'Spectre Studio', 'cli.token'))
  mkdirSync(join(cfg, 'Ghost Studio')); writeFileSync(join(cfg, 'Ghost Studio', 'cli.token'), 'y')
  assert.equal(studioPaths({ XDG_CONFIG_HOME: cfg }).tokenFile, join(cfg, 'Ghost Studio', 'cli.token'), 'a renamed Studio wins')
  rmSync(cfg, { recursive: true, force: true })
})
