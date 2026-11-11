# ghost — the CLI

The terminal companion for the Ghost family. One binary, no dependencies, Node 20+.

```
ghost ask "fix the camera aspect"        run the Ghost Studio agent; approvals asked right here
ghost attach                             watch Studio's current run and answer its approval cards
ghost open src/scene/Camera.ts:12        open a file (or a folder as the project) in Studio
ghost browse localhost:5173              open a page in the Ghost Prime browser inside Studio
ghost layout debug                       arrange Studio (code · research · preview · debug · overview)
ghost stop                               stop the agent's current turn
ghost status [--json]                    Studio and PC-app status
ghost studio start                       launch Ghost Studio when it is not running

ghost pc "open my calendar"              queue a task for the Ghost PC app's agent
ghost pc confirms  ·  ghost pc confirm <id> [--no]
```

## Install
```sh
cd cli && npm run install:local      # links bin/ghost into ~/.local/bin
```
`ghost` is also on the PATH of every terminal inside Ghost Studio; there `GHOST_SOCK` and
`GHOST_TOKEN_FILE` are set by Studio so `ghost ask` reaches that window.

## How it connects
- **Ghost Studio:** newline-delimited JSON over a local socket (`$XDG_RUNTIME_DIR/ghost-studio/ghost.sock`,
  mode 0600; a named pipe on Windows). The first frame is `hello{token}`; the token lives in
  `<userData>/cli.token` (0600), rotated on every Studio start. Never TCP. Studio's end is
  `studio/src/main/services/cli-server.ts` in the spectre-studio repo.
  Studio's builds still use its old name (`SPECTRE_SOCK`, `SPECTRE_TOKEN_FILE`, `~/.config/Spectre Studio`,
  `spectre-studio/ghost.sock`, the `spectre-studio` launcher), so the CLI looks for the Ghost Studio names
  first and then those (`LEGACY` in `src/studio.js`); drop them once Studio is renamed.
- **Ghost-Prime Browser** (its built-in Studio, `ghost://studio`): the same frames over the browser's own
  socket (`$XDG_RUNTIME_DIR/ghost-browser/ghost.sock`, 0600), found through
  `<appData>/Ghost-Prime Link/browser-cli.json`; the token is `<userData>/cli.token`, new on every start. The
  Studio commands go to Ghost Studio when it's running, else to the browser; `--studio` / `--browser` (or
  `GHOST_TARGET`) picks one. `ghost open <file>` opens the file's git root as the project, and refuses to switch
  projects while Studio has unsaved files. Browser side: `browser/electron/cli-server.js`; off with Settings →
  "Let the ghost CLI use this browser". Test: `cd browser && npm run e2e:cli`.
- **Ghost PC app:** its existing bridge, `http://127.0.0.1:8731`, token read from
  `<appData>/Ghost-Prime Link/bridge.json` (written by the app, mode 0600). The CLI never prints the token.
- **Ghost-Prime Browser:** reached through Studio (`browse`) today; the standalone browser answers the
  PC app's bridge as device `ghost-prime-browser`.

A `ghost ask` run is the same run the Studio agent panel shows: approval cards appear in both places and
whichever answers first wins. Without a TTY (scripts, CI) approvals are declined unless `--yes` is passed.

## Test
```sh
cd cli && npm test
```
