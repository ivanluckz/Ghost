// node --test cli/test
// open, layout and studio need Ghost Studio (the code editor): there is no fallback to the browser,
// which has no editor, and the errors say what to do.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HELP, main } from '../src/main.js'
import { connectStudioFor } from '../src/studio.js'

test('open and layout refuse the browser and name Ghost Studio', async () => {
  await assert.rejects(connectStudioFor('open', 'browser'), /ghost open works only with Ghost Studio, the code editor: the Ghost-Prime Browser has none/)
  await assert.rejects(connectStudioFor('layout', 'browser'), /ghost layout works only with Ghost Studio/)
  await assert.rejects(main(['open', 'src/x.js', '--browser']), /works only with Ghost Studio/)
  await assert.rejects(main(['layout', 'code', '--browser']), /works only with Ghost Studio/)
})

test('without Ghost Studio running they say so, and how to start it, instead of trying the browser', async () => {
  const d = mkdtempSync(join(tmpdir(), 'ghost-cli-')) // no Studio install, no socket env: nothing to reach
  try {
    await assert.rejects(connectStudioFor('open', null, { env: { XDG_CONFIG_HOME: d, XDG_RUNTIME_DIR: d } }),
      /works only with Ghost Studio, the code editor\. Ghost Studio is not running[\s\S]*ghost studio start/)
  } finally { rmSync(d, { recursive: true, force: true }) }
})

test('ghost studio only starts Ghost Studio', async () => {
  await assert.rejects(main(['studio']), /ghost studio start/)
})

test('the help says open, layout and studio need Ghost Studio, and nothing about a browser Studio', () => {
  assert.match(HELP, /ghost open[\s\S]*ghost layout[\s\S]*ghost studio start[\s\S]*need Ghost Studio, the code editor/)
  assert.doesNotMatch(HELP, /ghost:\/\/studio|browser's own Studio/i)
})
