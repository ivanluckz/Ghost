# Ghost monorepo: rules for Claude Code

Read `README.md` and `ARCHITECTURE.md` first. Each app also has its own README (and `pc-app/CLAUDE.md`).

## Hard rules
1. Never print or commit secrets: `pc-app/.env`, `extension/bridge-config.json`. Name keys only.
2. Don't run `npm run build` casually. The `postbuild` hooks only commit and push when `GP_AUTOPUSH=1`
   is set, but use `npx electron-vite build` (pc-app) or `node scripts/build.js` (browser) instead.
3. Commit and push only when the user asks. Never force-push or rewrite history. Git author
   `ivanluckz`. Never add `Co-Authored-By`, session links or any other AI attribution to commits or PRs.
4. Never kill processes by name (`pkill -f electron`). Find the PID you started and kill that.
5. Never start the Discord bot from a test: put `DISCORD_BOT_TOKEN=` in front.
6. Browser e2e tests: temporary `GP_USER_DATA`, `GP_OFFLINE=1`, `GP_NO_INTRO=1` (Windows: `GP_LOCK_HELLO=0`).
7. The phone app has never run on a real phone: don't claim it works.
8. Confirm before sending any email or message for the user.
9. Free options first unless told otherwise.

## Keeping copies in step
After touching `shared/` or `extension/background.js`:
`node scripts/check-shared.mjs --sync` and `cd browser && node scripts/sync-link-page.js`.

## Style
The user types short and fast. Do the task, then report plainly: what changed, what was verified,
what was not.
