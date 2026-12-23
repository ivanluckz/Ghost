# Architecture

```
                       ┌────────────────────────────────────────┐
                       │ pc-app  (Electron, "the brain")        │
   voice / chat  ───▶  │ agent/provider.js: Claude/Gemini/Azure │
   Discord       ───▶  │ tools: shell, files+undo, web, memory  │
                       │ tools/browser-bridge.js  127.0.0.1:8731│
                       └───────▲──────────▲──────────▲──────────┘
                  long-poll /poll, POST /result   (token-gated, one queue per device)
              ┌───────────────┘          │          └────────────────┐
     ┌────────┴────────┐       ┌─────────┴────────┐        ┌─────────┴────────┐
     │ extension/      │       │ browser/         │        │ phone-app/       │
     │ your real Chrome│       │ Ghost-Prime      │        │ Android          │
     │ kind: browser   │       │ Browser          │        │ kind: phone      │
     └─────────────────┘       │ electron/ghost-  │        │ BridgeService.kt │
                               │ link.js          │        └──────────────────┘
                               └──────────────────┘
```

## The bridge

`pc-app/src/main/tools/browser-bridge.js` is a small HTTP server. Each client identifies itself
(`id`, `name`, `kind`) on `GET /poll`, receives queued commands, and returns results on
`POST /result`. Commands go to the selected device; the Ghost-Prime Browser is the default browser
when connected. Requests with a foreign `Origin` are rejected, POSTs must be JSON, and binding beyond
loopback requires a private token. The token is `GHOST_BRIDGE_TOKEN` from `.env`, else a random one the
desktop app creates on first run and saves in `<appData>/Ghost-Prime Link/bridge-token` (mode 0600,
`tools/bridge-token.js`), else the public default `ghost-local` (only outside the real app, e.g. in tests).

The Ghost-Prime Browser finds the bridge through a file the PC app writes
(`<appdata>/Ghost-Prime Link/bridge.json`, `ext-config.js`); the extension reads
`bridge-config.json`, written next to it; the phone gets the address and a token of its own from a pairing
QR code (`tools/pairing.js`).

The phone is the only client that comes over the Wi-Fi, so its requests travel locked inside `POST /line`
(`tools/locked-line.js`, `phone-app/.../Line.kt`): AES-256-GCM with keys made from its token, which itself is
never sent. Each request counts once, and each answer fits only its own request. Plain requests are answered
only when they come from this computer (on a Chromebook also from its own Chrome, outside the Linux container).

## Claude controlling the browser (MCP)

The Ghost-Prime Browser can be an MCP server for an outside Claude (`browser/electron/mcp-server.js`, wired by
`mcp-setup.js`, off until the user turns it on). It is a second way in, next to the bridge above: loopback HTTP,
stateless MCP, bearer token, Host/Origin checks. It serves 17 of the agent's own web tools (`mcp-tools` list in
`agent-run.js`), so the per-site permissions, approval cards and untrusted-page marking apply. Clients that only
launch commands use `browser/mcp/ghost-browser-mcp.mjs`, which reads the address and token from
`<appData>/Ghost-Prime Link/browser-mcp.json`. `.mcp.json` at the repo root registers that bridge for Claude Code.

## Checking the bridge

`GET /health?token=…` (or `npm run health` at the repo root) reports what the bridge bound to, each device's last
poll and queued commands, and warnings such as the default token or no browser connected. It never returns the token.

## Each app

- **pc-app**: `src/main` (index.js, `agent/` brains and gates, with `agent/mcp/` holding one file per Claude tool
  server (browser, shell, files, memory, reminders, phone, system, screen, extras) and `agent/claude-guard.js` the Stop /
  "Are you sure?" wrapper they share; `tools/`, `memory/` SQLite, `voice/`,
  `discord/`), `src/preload` (the only renderer to main bridge), `src/renderer` (React).
  Two brains chosen per turn (`pickBrain`): Claude via the Agent SDK, Gemini via an OpenAI-compatible
  endpoint. A third, Azure, answers only when it is picked (`/brain azure`), because Azure bills for it.
  Modes: PLAN (read-only), AUTO, FULL.
- **browser**: `electron/` main-process modules (`main.js` plus the files split from it; see `electron/README.md`), `ui/` pages and overlays,
  `src/` the agent (runners, providers, tools, memory), `test/` unit and e2e.
- **extension**: `background.js` (command executor, bridge client), `agent.js` + `sidepanel.js`
  (standalone agent), `popup`/`options`.
- **phone-app**: Kotlin. `BridgeService` (poll loop), `CommandExecutor`, `GhostAccessibilityService`,
  `ScreenCaptureService`, `PhoneAgent` + `AiClient` (standalone assistant), UI in `MainActivity`.

## Azure

Every app can use models on the user's own Azure resource (Azure OpenAI or Microsoft Foundry). It is off until an
address, a key and a deployment are filled in, and each app tests those with one tiny message before it saves them.

`shared/azure.js` is the one client, used by the browser, the extension and the PC app; `phone-app`'s `Azure.kt` is the
same thing in Kotlin. The apps talk to it in ordinary Chat Completions. It does the rest: which models take tools only on
the Responses API, what a deployment refuses (learned from its refusals, never from a model's name), encrypted thinking
that has to go back untouched, waiting out a rate limit, and refusals in plain words. Three rules keep the key safe: it
is sent only to the address it was entered for, no redirect is followed with it, and it is stored encrypted where the
system can do that (Electron's `safeStorage`, which needs a keyring on Linux, and the Android Keystore. Chrome has
nothing like it for extensions, so there the key sits in the extension's own storage).

`shared/azure-speech.js` is Azure Speech, for the PC app's voice and the browser's dictation. Its free tier is enough for
one person.

`shared/test/fake-azure.mjs` is a stand-in for the service, written from Microsoft's documentation, with a deployment
for every kind of model and mistake. All the tests run against it. **None of this has been tried on a real Azure
resource yet.**

Azure bills every answer, and its own budgets only send a warning. So each app counts the tokens of every request it
sends there and can stop at a number the user picks: `azure-meter.js` in the PC app, `meterAzure` and `azureStop` in the
browser, `AzureMeter.kt` on the phone. The extension has no such count.

## When the internet goes

A task that loses the internet waits, and goes on where it was. The first question is always whether nothing answers at
all (then it waits, for up to 12 hours or until Stop) or only the AI is down (then the usual second try or the next AI).
`shared/internet.js` answers it for the PC app and the browser, `Internet.kt` for the phone, which also asks before it uses
the screen again when it took longer than a minute. A finished step isn't done twice, and the AI is told how long it took.
"Nothing answers" needs certainty: a school's filter or proxy that answers with its own certificate counts as an answer, and
on a slow line (no answer yet, but no error either) the request that is under way stays under way.
The extension keeps trying for five minutes only: Chrome stops a background worker that has nothing to do.

`shared/test/fake-internet.mjs` is a line that can be cut, go silent or come back in the middle of a test.

## Liquid Glass

The look of all four apps: glass that bends and splits what is behind it at the rim, frosts it in the middle, catches
light from the pointer, and changes with what lies under it so that its words stay readable.

- `shared/design/liquid-glass.css` and `liquid-glass.js` are the material and its engine for the PC app, the browser and
  the extension, loaded after the kit. Mark an element with `data-lg="bar | panel | sheet | chip | lens"`. The top of
  both files has the rules, including the CSS that quietly switches glass off (an ancestor with opacity, a filter, …).
- `phone-app`'s `Glass.kt` does the same with Android's own shaders.
- Each app has one setting: Auto, Full, Frosted, Off. Auto measures what the machine can draw and steps down by itself;
  software rendering, "reduce transparency" and high contrast always get solid panels.
- In the browser a web page is drawn above the window's own document, so the bars show the wallpaper through their glass,
  and only the panels that float over a page (palette, Show me, the sidekick, …) show the page.

## Things that are copied on purpose

| What | Source of truth | Kept in step by |
|---|---|---|
| Design kit CSS and boards | `shared/design/` | `scripts/check-shared.mjs` (`--sync` to fix) |
| Liquid Glass (`liquid-glass.css`, `.js`) | `shared/design/` | `scripts/check-shared.mjs` (`--sync` to fix) |
| Azure client and Azure Speech | `shared/azure.js`, `shared/azure-speech.js` | `scripts/check-shared.mjs` (`--sync` to fix); `Azure.kt` by hand |
| Waiting for the internet | `shared/internet.js` | `scripts/check-shared.mjs` (`--sync` to fix); `Internet.kt` by hand |
| The marks around text from outside | `shared/untrusted.js` | `scripts/check-shared.mjs` (`--sync` to fix); the phone's in `PhoneAgent.kt` and the browser's own `src/untrusted.js` by hand |
| Claude model ids | `shared/models.json` | `scripts/check-shared.mjs` |
| In-page click/fill/snapshot code in the browser | `extension/background.js` | `browser/scripts/sync-link-page.js`; CI fails if `link-page.js` drifts |

`browser/ui/ghost-prime.css` is the kit plus the browser's own additions; the check makes sure it
still contains the shared kit.

## Safety model

Irreversible actions (buy, send, post, delete) need approval (Approve/Deny cards in every app).
Sites can be blocked per app. Untrusted page text is marked as such before the model sees it
(`browser/src/untrusted.js`). Secrets live in `.env` (gitignored) and are never printed; keys typed into an app are
encrypted where the system offers it (see Azure above).
