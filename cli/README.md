# ghost — the CLI

The terminal companion for the Ghost family. One binary, no dependencies, Node 20+.

```
ghost ask "fix the camera aspect"        run the Spectre Studio agent; approvals asked right here
ghost attach                             watch Studio's current run and answer its approval cards
ghost open src/scene/Camera.ts:12        open a file (or a folder as the project) in Studio
ghost browse localhost:5173              open a page in the Ghost Prime browser inside Studio
ghost layout debug                       arrange Studio (code · research · preview · debug · overview)
ghost stop                               stop the agent's current turn
ghost status [--json]                    Studio and PC-app status
ghost studio start                       launch Spectre Studio when it is not running

ghost pc "open my calendar"              queue a task for the Ghost PC app's agent
ghost pc confirms  ·  ghost pc confirm <id> [--no]
```

## Install
```sh
cd cli && npm run install:local      # links bin/ghost into ~/.local/bin
```
`ghost` is also on the PATH of every terminal inside Spectre Studio; there `SPECTRE_SOCK` and
`SPECTRE_TOKEN_FILE` are set by Studio so `ghost ask` reaches that window.

## How it connects
- **Spectre Studio:** newline-delimited JSON over a local socket (`$XDG_RUNTIME_DIR/spectre-studio/ghost.sock`,
  mode 0600; a named pipe on Windows). The first frame is `hello{token}`; the token lives in
  `<userData>/cli.token` (0600), rotated on every Studio start. Never TCP. Studio's end is
  `studio/src/main/services/cli-server.ts` in the spectre-studio repo.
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
