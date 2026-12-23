// The window itself, drawn by the real renderer with the design preview's mock backend, in headless
// Chromium: nothing may blind the liquid glass, the thread follows new messages only while you are at
// its end, the dock never covers the last line, the capsules fit the smallest window, and the glass
// choice in Settings works. Starts its own preview server. Run: node scripts/smoke-window-ui.mjs
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium } from 'playwright'

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) pass++
  else fail++
  console.log(`${ok ? '✓' : '✗'} ${label}${!ok && extra !== '' ? `  → ${JSON.stringify(extra).slice(0, 500)}` : ''}`)
}

process.chdir(fileURLToPath(new URL('..', import.meta.url))) // the design config looks from the app's folder
const server = await createServer({ configFile: 'design.vite.config.mjs', logLevel: 'error', server: { port: 5300, strictPort: false, hmr: false } })
await server.listen()
const base = `${server.resolvedUrls.local[0]}?skipIntro=1`
// The full glass asks for a graphics chip; this software one is slow but draws the same thing.
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })

async function open({ glass = 'solid', query = '', width = 1280, height = 800 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height } })
  await ctx.addInitScript((g) => localStorage.setItem('ghost.glass', localStorage.getItem('ghost.glass') || g), glass)
  const p = await ctx.newPage()
  p.on('pageerror', (e) => check(false, 'no error on the page', e.message))
  await p.goto(base + query)
  await p.waitForSelector('.chat-input textarea', { timeout: 60000 })
  await still(p)
  return p
}
// Slow machines draw this at a few frames a second, so wait for what should happen, not for a time.
const until = async (what, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 60))) if (await what()) return true
  return false
}
const still = (p) => until(() => p.evaluate(() => document.getAnimations().every((a) => a.playState !== 'running' || !Number.isFinite(a.effect.getComputedTiming().endTime))))
const say = async (p, text) => {
  await p.locator('.chat-input textarea').fill(text)
  await p.keyboard.press('Enter')
}

// What would keep a piece of glass from seeing the page behind it: an ancestor that is a picture of
// its own (see the top of liquid-glass.js), glass inside glass, or a piece that scrolls itself.
const blind = (p) => p.evaluate(() => {
  const name = (e) => `${e.tagName.toLowerCase()}.${String(e.className.baseVal ?? e.className).trim().replace(/\s+/g, '.')}`
  const out = []
  for (const el of document.querySelectorAll('[data-lg]')) {
    if (/auto|scroll/.test(getComputedStyle(el).overflowY)) out.push(`${name(el)} scrolls itself`)
    for (let a = el.parentElement; a; a = a.parentElement) {
      const s = getComputedStyle(a)
      const why = [
        s.opacity !== '1' && 'opacity',
        s.filter !== 'none' && 'filter',
        s.maskImage !== 'none' && 'mask',
        s.clipPath !== 'none' && 'clip-path',
        s.mixBlendMode !== 'normal' && 'blend mode',
        (a.hasAttribute('data-lg') || s.backdropFilter !== 'none') && 'glass in glass',
        /opacity|filter|mask/.test(s.willChange) && 'will-change',
        a.getAnimations().some((n) => /both|forwards/.test(n.effect.getTiming().fill) && n.effect.getKeyframes().some((k) => 'opacity' in k || 'filter' in k)) && 'a fade that keeps its last frame'
      ].filter(Boolean)
      if (why.length) out.push(`${name(el)} is blind in ${name(a)}: ${why.join(', ')}`)
    }
  }
  return { pieces: document.querySelectorAll('[data-lg]').length, out }
})

try {
  // ---------- Nothing blinds the glass, whatever is on screen ----------
  const states = {
    'the start screen': async () => open({ glass: 'full' }),
    'a chat with Settings open': async () => {
      const p = await open({ glass: 'full' })
      await p.locator('.session-title').first().click()
      await p.locator('button[aria-label="Settings"]').click()
      return p
    },
    'the command menu': async () => {
      const p = await open({ glass: 'full' })
      await p.locator('.chat-input textarea').fill('/')
      return p
    },
    'an "Are you sure?" card': async () => {
      const p = await open({ glass: 'full', query: '&confirm=1' })
      await p.waitForSelector('.confirm-card')
      return p
    },
    'the microphone listening': async () => {
      const p = await open({ glass: 'full' })
      await p.locator('[aria-label="Voice input"]').click()
      return p
    },
    'a task running': async () => {
      const p = await open({ glass: 'full' })
      await say(p, 'slow please')
      await p.waitForSelector('.runbar')
      return p
    }
  }
  await Promise.all(
    Object.entries(states).map(async ([name, make]) => {
      const p = await make()
      await p.waitForTimeout(300)
      await still(p) // every entrance is over
      const seen = await blind(p)
      check(seen.pieces >= 6 && !seen.out.length, `${name}: all ${seen.pieces} pieces of glass can see`, seen.out)
      if (name === 'the start screen') {
        const plain = () => p.evaluate(() => [...document.querySelectorAll('[data-lg]')].filter((e) => !/url\("#lg\d/.test(getComputedStyle(e).backdropFilter)).map((e) => e.className))
        check(await until(async () => !(await plain()).length), 'and each has its lens', await plain())
      }
      await p.context().close()
    })
  )

  // ---------- The thread follows you, not the other way round ----------
  let p = await open({ height: 640 })
  const thread = p.locator('.messages')
  const left = () => thread.evaluate((e) => Math.round(e.scrollHeight - e.clientHeight - e.scrollTop))
  const top = () => thread.evaluate((e) => Math.round(e.scrollTop))
  const jump = p.locator('.jump')
  const atEnd = () => until(async () => (await left()) <= 1)
  await p.locator('.session-title').first().click()
  await p.waitForSelector('.msg-assistant')
  check(await atEnd(), 'a chat opens at its newest message', await left())
  check(!(await jump.count()), 'with no "jump to newest" button there')
  await p.mouse.move(640, 300)
  await p.mouse.wheel(0, -400)
  await until(() => jump.isVisible())
  await say(p, 'slow please')
  await p.waitForSelector('.toolcard')
  check(await atEnd(), 'your own message brings you to the end', await left())
  await p.mouse.move(640, 300)
  await p.mouse.wheel(0, -500)
  await p.waitForTimeout(400)
  const reading = await top()
  await p.evaluate(() => window.__ghostEmit('delta', { requestId: 'demo_1', text: 'News while you read.\n\n'.repeat(12) }))
  await p.waitForTimeout(600)
  check((await top()) === reading && (await left()) > 400, 'news arriving while you read further up leaves you there', [reading, await top(), await left()])
  check(await jump.isVisible(), 'and the button offers the way back')
  await jump.click()
  check((await atEnd()) && (await until(async () => !(await jump.count()))), 'it takes you to the end and goes away', await left())
  await p.evaluate(() => { window.__stream = setInterval(() => window.__ghostEmit('delta', { requestId: 'demo_1', text: 'Another line.\n\n' }), 40) })
  const gaps = []
  for (let i = 0; i < 12; i++) (await p.waitForTimeout(150), gaps.push(await left()))
  check(Math.max(...gaps.slice(4)) < 400, 'fast text never leaves it behind', gaps)
  await p.mouse.move(640, 300)
  await p.mouse.wheel(0, -300)
  await p.waitForTimeout(500)
  const held = await top()
  await p.waitForTimeout(500)
  check((await top()) === held && (await left()) > 200, 'and one turn of the wheel is enough to stop it, even then', [held, await top(), await left()])
  await p.evaluate(() => clearInterval(window.__stream))
  await p.mouse.wheel(0, 20000)
  await atEnd()
  await p.evaluate(() => window.__ghostEmit('delta', { requestId: 'demo_1', text: 'More.\n\n'.repeat(8) }))
  await p.waitForTimeout(300)
  check(await atEnd(), 'scrolling back to the end follows again', await left())

  // ---------- The dock ----------
  const clear = () => p.evaluate(() => Math.round(document.querySelector('.chat-dock').getBoundingClientRect().top - document.querySelector('.messages').lastElementChild.getBoundingClientRect().bottom))
  check((await clear()) >= 8, 'the last line rests above the composer', await clear())
  await p.locator('[aria-label="Toggle terminal"]').click()
  await p.waitForSelector('.term-dock')
  await still(p)
  check((await atEnd()) && (await clear()) >= 8, 'and still does when the terminal opens in the dock', [await clear(), await left()])
  const through = await p.evaluate(() => {
    const d = document.querySelector('.chat-dock').getBoundingClientRect()
    return document.elementFromPoint(d.left + 4, d.top + 40)?.className
  })
  check(/messages/.test(through), 'the mouse reaches the thread beside the dock', through)
  await p.context().close()

  // ---------- The smallest window ----------
  p = await open({ width: 760, height: 580 })
  const caps = await p.evaluate(() => [...document.querySelectorAll('.topbar [data-lg]')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)] }).sort((a, b) => a[0] - b[0]))
  check(caps.length === 4 && caps[0][0] >= 0 && caps.at(-1)[1] <= 760 && caps.every((c, i) => !i || c[0] >= caps[i - 1][1]), 'the four capsules fit side by side at 760 px', caps)
  await p.context().close()

  // ---------- Settings: how much glass ----------
  p = await open()
  const now = () => p.evaluate(() => [document.documentElement.dataset.glass, localStorage.getItem('ghost.glass')])
  const row = p.locator('[role="group"][aria-label="Liquid glass"]')
  await p.locator('button[aria-label="Settings"]').click()
  for (const [label, drawn, saved] of [['Frosted', 'frosted', 'frosted'], ['Full', 'full', 'full'], ['Off', 'solid', 'solid']]) {
    await row.getByRole('button', { name: label, exact: true }).click()
    check(JSON.stringify(await now()) === JSON.stringify([drawn, saved]), `Settings: ${label} is drawn and remembered`, await now())
  }
  await row.getByRole('button', { name: 'Auto', exact: true }).click()
  check((await now())[1] === null, 'Settings: Auto forgets the choice', await now())
  // This test browser draws in software, which is exactly when Auto must switch the glass off.
  check((await now())[0] === 'solid' && /Right now: off/.test(await p.locator('.set-sheet').innerText()), 'and says what it chose for this computer', await now())
  await p.context().close()
  // ---------- Settings: Azure, and /brain azure ----------
  p = await open()
  const chat = (re) => until(async () => re.test(await p.locator('.messages').innerText()))
  await say(p, '/brain azure')
  check(await chat(/Azure isn't set up[^]*The brain stays auto/), '/brain azure before it is set up: it says so, and the brain stays')
  await p.locator('button[aria-label="Settings"]').click()
  const azure = p.locator('.set-section', { has: p.locator('#az-address') })
  const saveAzure = async (part, fields, says) => {
    for (const [name, value] of Object.entries(fields)) await p.fill(`#az-${name}`, value)
    await azure.getByRole('button', { name: 'Save and test' }).nth(part).click()
    return until(async () => says.test(await azure.locator('form + [role="status"]').nth(part).innerText()))
  }
  const removable = () => azure.getByRole('button', { name: 'Remove' }).count()
  const mode = await p.locator('.mode').innerText()
  await p.focus('#az-key')
  await p.keyboard.press('Shift+Tab')
  check((await p.evaluate(() => document.activeElement.id)) === 'az-address' && (await p.locator('.mode').innerText()) === mode, 'Settings, Azure: Shift+Tab goes back a field, and leaves the mode alone')
  await p.focus('#az-address')
  for (let i = 0; i < 3; i++) await p.keyboard.press('Shift+Tab')
  check((await p.evaluate(() => !!document.activeElement.closest('[role="dialog"]') && !document.activeElement.closest('form'))) && (await p.locator('.mode').innerText()) === mode, 'and in the rest of Settings')
  check((await saveAzure(0, { address: 'my-resource', key: 'bad', deployment: 'gpt-6-luna' }, /didn't accept the key/)) && (await p.inputValue('#az-key')) === 'bad' && !(await removable()), 'Settings, Azure: a wrong key says so, and what was typed stays')
  const anyway = azure.getByLabel('Use gateway.example.com anyway')
  check((await saveAzure(0, { address: 'https://gateway.example.com/ai', key: 'good' }, /isn't one of Microsoft's own/)) && !(await anyway.isChecked()), "an address that isn't Microsoft's asks first")
  await anyway.check()
  await azure.getByRole('button', { name: 'Save and test' }).first().focus()
  await p.keyboard.press('Enter')
  check((await until(async () => /^It works/.test(await azure.locator('[role="status"]').first().innerText()))) && (await p.inputValue('#az-key')) === '' && (await removable()) === 1, 'and is saved once you agree, with the key field empty again')
  check((await p.evaluate(() => document.activeElement.textContent.trim())) === 'Save and test', 'saving with the keyboard leaves the keyboard where it was')
  check((await saveAzure(1, { region: 'southafricanorth', voiceKey: 'good' }, /Azure is now the voice/)) && (await removable()) === 2, 'the voice has its own form')
  await p.locator('[aria-label="Close settings"]').click()
  await say(p, '/brain azure')
  check(await chat(/Brain → azure \(your deployment gpt-6-luna, billed by Azure\)/), '/brain azure now names the deployment and who bills it')
  await p.context().close()

  p = await open({ query: '&azure=saved' })
  await p.locator('button[aria-label="Settings"]').click()
  const meter = p.locator('.set-meter')
  const used = p.locator('.set-section', { has: meter })
  check(/214 answers, 3,412,880 tokens/.test(await used.innerText()) && (await meter.getAttribute('aria-valuemax')) === '5000000' && Math.round(await meter.locator('i').evaluate((e) => (100 * e.offsetWidth) / e.parentElement.offsetWidth)) === 68, 'Settings, Azure: what was used this month, and how much of the limit that is', await used.innerText())
  await p.selectOption('#az-limit', '2000000')
  check(await until(async () => (await p.locator('.set-meter.full').count()) === 1 && /Reached: Azure doesn't answer here any more in December/.test(await used.innerText())), 'a limit below that is reached at once, and says so')
  await p.selectOption('#az-limit', '0')
  check((await until(async () => !(await meter.count()))) && (await p.inputValue('#az-limit')) === '0', 'and "No limit" takes it away')
  await p.context().close()

  // ---------- No internet ----------
  p = await open({ query: '&offline=60' })
  const bar = p.locator('.runbar')
  const says = (re) => until(async () => re.test(await bar.innerText().catch(() => '')))
  await say(p, 'go offline halfway')
  check((await says(/^No internet\s+The task waits and goes on by itself when it's back\. Waiting since \d\d:\d\d\.\s+Stop$/)) && /no internet/i.test(await p.locator('.status').innerText()), 'no internet: the bar says that the task waits, and since when', await bar.innerText())
  await say(p, 'and this after it')
  check((await says(/Your messages wait and go out by themselves/)) && /1 queued/.test(await p.locator('.status').innerText()), 'a second message waits along', await bar.innerText())
  await p.evaluate(() => window.__ghostEmit('tool', { requestId: 'demo_1', kind: 'online', after: '12 min' }))
  check((await says(/^Working/)) && (await until(async () => /Back online after 12 min\. Going on\./.test(await p.locator('.messages').innerText()))), "back online: it says so and goes on", await bar.innerText())
  await p.evaluate(() => window.__ghostEmit('tool', { requestId: 'demo_1', kind: 'offline', since: Date.now() }))
  await says(/^No internet/)
  await bar.getByRole('button', { name: 'Stop' }).click()
  check((await says(/^You have control/)) && !/no internet/i.test(await p.locator('.status').innerText()), 'Stop ends the waiting', await bar.innerText())
  await p.context().close()

  // The line broke in the middle of a sentence: the brain says it again, so the half goes.
  p = await open({ query: '&lateDone=1' })
  await say(p, 'slow please')
  await p.waitForSelector('.toolcard')
  const emit = (kind, more) => p.evaluate(([k, m]) => window.__ghostEmit(k, { requestId: 'demo_1', ...m }), [kind, more])
  const bubble = p.locator('.msg-assistant').last()
  await emit('delta', { text: 'First part. ' })
  await emit('delta', { text: 'The answer' })
  await emit('tool', { kind: 'take_back', length: 10 })
  await emit('delta', { text: 'The answer is 42.' })
  check(await until(async () => /^\s*First part\. The answer is 42\.\s*$/.test(await bubble.locator('.md, .msg-body, .bubble').first().innerText().catch(() => bubble.innerText()))), 'a sentence that broke off is there once', await bubble.innerText())
  const before = await p.locator('.msg-assistant').count()
  await emit('tool', { kind: 'take_back', length: 29 })
  check(await until(async () => (await p.locator('.msg-assistant').count()) === before - 1), 'and a bubble with nothing left in it goes')
  await p.context().close()
} catch (e) {
  check(false, 'the checks ran to the end', e.message)
} finally {
  await browser.close()
  await server.close()
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
