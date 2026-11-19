# Roadmap and ideas

Not promises, just a list so ideas don't live only in chat. Move items to `CHANGELOG.md` when built.

## Open findings from the review
`docs/review-2026-11-19.md` lists every open finding from the 19 November 2026 repo review (342, 7 of them
high: the agent's `evaluate` and Enter-to-send gating, the extension's side-panel agent, the phone app's
pairing and launch crash), with the file, line and suggested fix.

## Next up
- **Homework and assignment tracker** (school use). Read the school calendar page and the MYP tasks the
  browser already gets, then plan the week and feed the daily check-in. Details to decide: where the
  tasks come from, how often to refresh, and whether it nags or only shows on request.
- **One approval inbox.** Approve/Deny cards exist in every app. A single queue that shows pending
  approvals from every device, answerable from the phone while the PC works.
- **Run history across all four apps.** The browser has Rewind (`ghost://runs`); extend it to the PC app.
- **Per-task spending cap.** A hard stop such as "no more than N tokens or minutes". The browser tracks
  usage (`electron/usage.js`) but does not enforce a limit.
- **Offline mode that works.** Switch to a local model (Ollama support exists) when the network drops and
  queue what needs the internet.

## Smaller ideas
- Phone to PC handoff: "continue this on my laptop".
- Wake word on the phone.
- "Explain what just happened" on a failed run, in plain words.
- Battery and data-saver mode for the phone agent (fewer screenshots, slower polls).
- Skill sharing by QR code between the apps.

## Organisation work not done yet
- Split the rest of the big files: `extension/background.js` (about 2,100 lines), `pc-app/src/main/tools/browser.js` (about 1,900) and `browser/ui/app.js`. `browser/electron/main.js` and `pc-app/src/main/agent/provider.js` are already split; `createWindow()` in `main.js` is still one 500-line function.
- Regroup `browser/electron/` (about 150 flat files) into folders. The preload scripts, `ghost://assets/`
  serving and the tests reference files by path, so it needs one careful commit. See `browser/electron/README.md`.
- Tests for the phone app (none yet) and more for the extension.

## Already done
See `CHANGELOG.md`.
