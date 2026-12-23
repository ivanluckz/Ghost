# Roadmap and ideas

Not promises, just a list so ideas don't live only in chat. Move items to `CHANGELOG.md` when built.

## Next up
- **Homework and assignment tracker** (school use). Read the school calendar page and the MYP tasks the
  browser already gets, then plan the week. Details to decide: where the
  tasks come from, how often to refresh, and whether it nags or only shows on request.
- **One approval inbox.** Approve/Deny cards exist in every app. A single queue that shows pending
  approvals from every device, answerable from the phone while the PC works.
- **Run history across all four apps.** One timeline of agent runs on every device (the browser's
  Rewind, `ghost://runs`, was removed on 24 Nov 2026).
- **A brain for when there is no internet.** Tasks already wait for the line and go on by themselves. What is missing is
  a small local model for the simple ones (the browser's Ollama support was removed on 24 Nov 2026).
- **Data saver**, for a phone or laptop on mobile data. Count the megabytes of every task, send the screen's text instead
  of a picture where that is enough, and smaller pictures where it isn't. Fewer polls also save battery.
- **Read any page in Kinyarwanda, French or Swahili.** One button in the browser that translates the open page where it
  stands, and back again. With the AI you use, or with Azure Translator, which knows written Kinyarwanda and is free up to
  2 million characters a month. The request to it is written and tested (`azureTranslate` in `shared/azure-speech.js`); what is
  missing is the part that takes a page's words out and puts them back, and the button.
- **Kinyarwanda by voice, the rest of it.** The phone listens for it now (Settings → Language you speak; Google's voice
  typing has understood it since October 2022), and the AIs read and write it. The laptop needs a model of its own for it:
  neither Whisper nor Azure Speech knows it. Speaking it back is the bigger gap, on both. There are open voices to try
  (Digital Umuganda's, KinyaTTS); check their licences and their speed on a cheap phone first.

## Smaller ideas
- **Pair the phone without touching `.env`.** The line to the phone is locked and has a key of its own now, so the PC app
  could listen for that line alone once you press *Pair your phone*, instead of opening the whole bridge to the Wi-Fi
  with `GHOST_BRIDGE_HOST`. With it a button for a new code, which shuts out a lost phone (today: delete `phone-token`,
  start the app again, pair again).
- **Talk to the PC app on Windows.** Push-to-talk records with a Linux program (`arecord`). The window can record as well,
  which is how Live voice does it.
- Teach by showing on the phone, as in the browser: do it once by hand, keep it as a skill.
- Skill sharing by QR code between the apps.
- **A demo that needs no internet and no key**: a scripted task against the stand-ins the tests use
  (`shared/test/`), for a stage or a fair where the Wi-Fi can't be trusted.

## Organisation work not done yet
- Split the rest of the big files: `extension/background.js` (about 2,100 lines), `pc-app/src/main/tools/browser.js` (about 1,900) and `browser/ui/app.js`. `browser/electron/main.js` and `pc-app/src/main/agent/provider.js` are already split; `createWindow()` in `main.js` is still one 500-line function.
- Regroup `browser/electron/` (about 150 flat files) into folders. The preload scripts, `ghost://assets/`
  serving and the tests reference files by path, so it needs one careful commit. See `browser/electron/README.md`.
- More tests for the extension.

## Already done
See `CHANGELOG.md`.
