# ghost — the CLI

The terminal companion for the Ghost family. One binary, no dependencies, Node 20+.

```
ghost ask "fix the camera aspect"        run the agent (Ghost Studio's, else the browser's); approvals asked right here
ghost attach                             watch the current run and answer its approval cards
ghost browse localhost:5173              open a page in a Ghost-Prime tab
ghost stop                               stop the agent's current turn

ghost open src/scene/Camera.ts:12        open a file (or a folder as the project) in Ghost Studio
ghost layout debug                       arrange Ghost Studio (code · research · preview · debug · overview)
ghost studio start                       launch Ghost Studio when it is not running

ghost status [--json]                    Studio, browser and PC-app status
ghost pc "open my calendar"              queue a task for the Ghost PC app's agent
ghost pc confirms [--json]  ·  ghost pc confirm <id> [--no]
```

`ask`, `attach`, `browse` and `stop` go to Ghost Studio when it's running, else to the Ghost-Prime
Browser; `--studio` / `--browser` (or `GHOST_TARGET`) picks one. `open`, `layout` and `studio` need
Ghost Studio, the code editor: the browser has none, so when Studio isn't running they say so (and
point at `ghost studio start`) rather than going anywhere else.

## With the GHOST terminal
The GHOST terminal (the red dashboard shell, its own repository) also has a `ghost` command. One name
serves both:

- When the terminal's `ghost` is the one on the PATH, it hands `ask`, `attach`, `browse`, `stop`, `open`,
  `layout`, `studio` and `pc` to this CLI as typed (it runs `node cli/bin/ghost …` with
  `GHOST_PRIME_DIRECT=1`; it looks in `~/Ghost/cli`, or where `GHOST_PRIME_CLI` points). There,
  `ghost ask` reaches this agent while Ghost Studio or the browser is running and asks Claude Code when
  neither is; `ghost prime` shows which apps are up, and its dock shows the same.
- When this CLI is the one on the PATH, a word it does not know (`deck`, `find`, `fix`, `ports`, …) goes to
  the terminal's `ghost`, found through `GHOST_HOME` (set by the terminal's shell). Without the terminal
  the word is an unknown command, as before. `src/terminal.js`.
- `ghost status --json` also gives `pcApp.confirms`, the number of "Are you sure?" cards that wait in the
  PC app (the terminal's dock shows it), and `ghost status` adds "· N cards waiting".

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
  `studio/src/main/services/cli-server.ts` in the spectre-studio repo. `ghost open <file>` opens the file's
  git root as the project.
  Studio's builds still use its old name (`SPECTRE_SOCK`, `SPECTRE_TOKEN_FILE`, `~/.config/Spectre Studio`,
  `spectre-studio/ghost.sock`, the `spectre-studio` launcher), so the CLI looks for the Ghost Studio names
  first and then those (`LEGACY` in `src/studio.js`); drop them once Studio is renamed.
- **Ghost-Prime Browser** (its agent and tabs): the same frames over the browser's own socket
  (`$XDG_RUNTIME_DIR/ghost-browser/ghost.sock`, 0600), found through
  `<appData>/Ghost-Prime Link/browser-cli.json`; the token is `<userData>/cli.token`, new on every start. It
  answers `ask`, `answer`, `stop`, `browse` and `status`. Browser side: `browser/electron/cli-server.js`; off
  with Settings → "Let the ghost CLI use this browser". Test: `cd browser && npm run e2e:cli`.
- **Ghost PC app:** its existing bridge, `http://127.0.0.1:8731`, token read from
  `<appData>/Ghost-Prime Link/bridge.json` (written by the app, mode 0600). The CLI never prints the token.
  (The browser also answers the PC app's bridge, as device `ghost-prime-browser`.)

A `ghost ask` run is the same run the app's agent panel (Studio's, or the browser's sidebar) shows:
approval cards appear in both places and whichever answers first wins. Without a TTY (scripts, CI)
approvals are declined unless `--yes` is passed.

## Test
```sh
cd cli && npm test
```
