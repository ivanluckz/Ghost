# Ghost-Prime extension

## On its own (no PC app)

Click the toolbar icon for the **popup** and press **Open side panel** (or press **Ctrl+Shift+E**, or
right-click the page → *Open Ghost-Prime chat panel*). In the panel open **Settings** (the sliders
icon), pick **Gemini** (free key from aistudio.google.com/apikey), **Claude** (API key from
console.anthropic.com) or **Azure** (below), paste the key and choose a model. Then ask it to do
things: it reads the page, clicks, types, scrolls, opens sites and switches tabs in the window the
panel belongs to.
Steps show as it goes; anything irreversible (buying, sending, posting, deleting) shows an
**Approve / Deny** card first (Esc denies), and so does a page's own "Are you sure?". It goes by the
words on the button, in English, German, French and Kinyarwanda. Questions (a code, a choice) show as
a card you answer. **Take over** pauses it (its next browser action waits until **Resume**); the square
button or Esc **stops** the task; **New chat** starts a fresh conversation. If you close the tab it
works in, it says so instead of going on in another one. The key stays in the extension's local
storage and only goes to that provider.

**Azure** answers with a model on your own Azure resource, billed by Azure. It needs three things: the
resource's address (its name is enough, and a deployment's whole Target URI fills in the deployment
too), Key 1 or Key 2 of that resource, and the name you gave the deployment, such as `gpt-6-luna`.
**Save** first sends one tiny test message (a fraction of a cent); if something is wrong it says what,
and the old Azure settings stay (when Azure is only too busy to tell, it saves and says so). An address
that isn't Microsoft's, such as a company gateway, is only used once you turn on **Use this address
anyway**. The saved key isn't shown again: leave the field blank to keep it, or press **Remove the
saved key**. The extension needs no new permission for this; if you limited its site access in Chrome,
Save asks Chrome for that one address. So far this has only been tested against a stand-in for Azure,
not a real resource.

The toolbar popup shows what the panel's agent is doing in that window (status, last steps,
Take over / Stop) and a per-site switch: turning a site off makes the panel's agent refuse to act
there (stored as `blockedSites` in extension storage; the PC app keeps its own site rules).
While it acts, the page gets the design's red energy edge and an agent cursor with a
"Ghost-Prime · clicking" tag at the target (same "glow" option as before in the bridge settings).

Look: the Ghost-Prime UI kit (`ghost-prime.css`, a copy of `design/ghost-prime.css`, keep it
identical) plus `ext.css` for the extension's own pieces; boards in `design/`. Night and Day follow
the browser's light/dark setting unless Settings → Appearance says otherwise (`theme.js`). The same
card has **Liquid glass**: *Auto* (full glass where the computer can keep up), *Full* (bends light),
*Frosted* (blur only) or *Off*. The side panel uses the shared engine (`liquid-glass.js`, a copy of
`shared/design/liquid-glass.js`); the popup and the bridge page are small and only need its CSS. Fonts
come from Google Fonts (allowed by the default MV3 CSP); offline it falls back to system fonts.
Icons are the kit's inline SVGs (`icons.js`).

Works in Chrome, Edge, Brave, Opera and Vivaldi (any Chromium browser with side panels). Busy
providers are retried a few times, and a turn that takes over 90 seconds stops with a message (4
minutes on Azure, which may ask to wait for up to a minute at a time). When the connection is lost it
keeps trying for five minutes. After that, as after **Stop**, it still knows the conversation: say "go on".
The agent code is `agent.js` (providers, tools, loop) and `sidepanel.js` (chat, settings, cards);
`azure.js` is a copy of `shared/azure.js` (keep it identical) and does the talking to Azure;
the popup is `popup.js`; the browser actions are the same commands the PC app uses, in `background.js`.
Test: `node ../extension/test/agent-check.mjs` from the `browser/` folder (fake providers and a
stand-in for Azure; nothing leaves the computer).

## With the Ghost-Prime PC app

Choose **The Ghost-Prime PC app** in Settings to mirror the app's chat instead, and tick **Let the
Ghost-Prime PC app control this browser** for the bridge below. A copy deployed by the app (it has
a `bridge-config.json`) starts in that mode.


Lets Ghost-Prime drive your **real, already-open Chrome** — the one inside the Crostini Linux
container — instead of launching a separate Playwright browser. No profile lock, full access to
your logged-in sessions, and you watch it work in your own tabs.

## How it fits together

```
Ghost-Prime app (Claude Agent SDK)
  browser_* tools ──▶ local HTTP bridge  127.0.0.1:8731   (src/main/tools/browser-bridge.js)
                                 ▲  long-poll  │ commands
                                 │             ▼
                       this extension (background.js) ──▶ active Chrome tab
```

Same Claude brain as the app — the extension is just its hands in your browser. The connection is
plain `127.0.0.1` (no external tunnel), gated by a shared token, bound to loopback unless you set a
private token (see step 4 below).

## Install (once)

Load it from a **Chrome OS ↔ Linux shared folder** so it survives restarts — a `~/Projects/...`
path vanishes for the host browser when Crostini isn't running, so Chrome disables the extension on
reboot.

1. Share Downloads with Linux: **Files app → Downloads → ⋮ → Share with Linux**.
2. Start the Ghost-Prime app with `GHOST_EXT_DEPLOY` set (default mirrors to
   `…/Downloads/ghost-prime-extension`). It copies the extension there on launch and keeps it synced.
   (Or one-shot it: `GHOST_EXT_DEPLOY=/mnt/chromeos/MyFiles/Downloads/ghost-prime-extension npm run ext:deploy`.)
3. `chrome://extensions` → **Developer mode** → **Load unpacked** → pick that
   `Downloads/ghost-prime-extension` folder (in the host browser: My files → Downloads).
4. Extension **Details → Extension options** → set Host / Port / Token to match the app's `.env`:
   - **Crostini Linux Chrome:** Host `127.0.0.1` (leave `GHOST_BRIDGE_HOST=127.0.0.1`).
   - **Chrome OS host browser:** Host `penguin.linux.test`, and set `GHOST_BRIDGE_HOST=0.0.0.0` in
     `.env` so the bridge is reachable from the host. **A private `GHOST_BRIDGE_TOKEN` is REQUIRED
     first** (set it in `.env` and the same value here in the options page): with the default
     `ghost-local` token the app refuses `0.0.0.0` and binds `127.0.0.1` instead, since anything that
     could reach the port would otherwise be able to run tasks through the agent.

After this, edits auto-reload while the app runs (`GHOST_EXT_AUTORELOAD=1`) — no manual reload, and
the synced copy means it stays put across restarts.

## Use

1. Start the Ghost-Prime app (it opens the bridge on launch).
2. Ask Ghost to do something in the browser. With the extension connected, `browser_*` tools run in
   **this** Chrome (the tab you have focused). If the extension isn't connected, the app falls back
   to Playwright automatically.

Force a backend with `GHOST_BROWSER_BACKEND=extension` or `=playwright` in `.env` (`auto` is the default).

### Several devices at once

The bridge accepts more than one client (two Chromes, a Brave, the Android connector app). Each
polls `/poll` with its own `id`, `name` and `kind` (`browser` for this extension, `phone` for the
connector) and gets its own command queue. Commands go to the **selected** device (the app's device
picker; the first live device is auto-selected).

The bridge API is **kind-aware**. On the app side, `bridgeConnected(id?, kind?)` /
`sendCommand(cmd, args, ms, id?, kind?)` take an optional kind, and the shorthands
`browserConnected()` / `sendBrowserCommand()` and `phoneConnected()` / `sendPhoneCommand()` pin it.
Callers that use the browser-kind forms only ever target a `kind=browser` device: a connected phone
never counts as "Chrome is connected" and never receives browser commands, and if the phone is the
selected device a browser command quietly uses the connected Chrome instead (and the same the other
way round, so phone commands never land in a browser). An explicit device id is all-or-nothing — if
that device is stale, unknown or the wrong kind the command is refused with a clear error rather
than rerouted to another device. `/poll` normalises `kind` to `browser` or `phone` (anything else is
treated as a browser). The extension live-reload (`GHOST_EXT_AUTORELOAD=1`) is sent to browsers
only, and `GET /ping` reports `connected`, `browser` and `phone` separately.

Note: `browser_*` tools in `src/main/tools/browser.js` still call the kind-less `bridgeConnected()`
/ `sendCommand()`, so until they are switched to `browserConnected()` / `sendBrowserCommand()` a
connected phone with no Chrome makes the app pick the extension backend rather than Playwright.

### The Ghost-Prime Browser

The Ghost-Prime Browser (`../browser`) connects to the same bridge as one more browser device,
answering the same commands. It needs no setup: the app writes its port and token to
`Ghost-Prime Link/bridge.json` in the OS app-data folder, and the browser reads it. Pick it in the
app's device picker like any other browser. It is the **default**: while it's connected, browser
commands go to it rather than to Chrome, unless you pick Chrome in the device picker (set
`GHOST_DEFAULT_BROWSER=` empty to go back to "most recently active device"). Auto-launch also opens
it before Chrome when it's installed next to the app.

## Notes & limits (v1)

- Acts on your **active tab**. Click prefers visible text (e.g. "Log In") and searches iframes.
- Uses ordinary DOM events (`.click()`, input events). Works on the vast majority of sites; a few
  that demand OS-level "trusted" events may need the future `chrome.debugger` mode.
- It cannot be on the Web Store, so it loads unpacked (developer mode). That's expected.
- Security: anyone who can reach `127.0.0.1:<port>` **and** knows the token could drive your browser.
  Keep the token private; change it in both `.env` and the extension options if unsure.
