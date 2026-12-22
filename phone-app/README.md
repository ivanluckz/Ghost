# Ghost-Prime — Android app

## Look (v1.5): the Claude Design boards
The app follows the boards in `design/` (`Phone*.dc.html`, Tokens, Icons, Motion, kit CSS
`ghost-prime.css` / `ghost-prime-surfaces.css`). Night tokens are `res/values/colors.xml`, Day
tokens `res/values-notnight/colors.xml`, picked by the phone's dark-mode setting; radii and
spacing are `dimens.xml`, the type ramp and button/input/chip styles `themes.xml` (`Ghost.*`).
"Liquid glass" surfaces are layer-list drawables (`bg_*.xml`: chromatic 145° rim under a ~90%
glass tint plus a top sheen; real blur isn't possible in Android views), icons are the Icons
board's 1.7-stroke paths as vectors (`ic_*.xml`), the mark is `ic_ghost.xml` (+ blink/working
animated vectors, `ic_stat_ghost` for notifications). `Gp.kt` holds the Motion board timings
(enter 240 ms, cards 480 ms spring, check pop, fail shake, 120 ms press scale), the conic
`GlowRing` (energy frame round the screen while the Assistant works; moving approval border) and
the live dot. Loops only run when the phone's animations are on, and pause when the app is in
the background. Assistant tab = the board's phone screen: hello + suggestion cards (they only
fill the box), run island (working / waiting for you / done or stopped, with Stop), step lists
(running spinner, done check, failed cross), approval sheet and question card that fold into a
one-line result, pill composer whose Send turns into Stop. There is no "paused / take over"
state because the agent has no pause, only Stop. Fonts: the kit's Bodoni Moda / Geist / Geist
Mono aren't bundled (Google downloadable fonts need Play Services font certificates that aren't
available offline here), so system serif / sans-serif / monospace stand in. Not yet seen on a
real phone; previews were checked as an HTML mock built from the same colour values.

## Ghost over every app (v1.7)
Run on an Android 14 emulator with scripted AI replies (1.8), not yet on a real phone. All of it needs the Accessibility switch and nothing else to draw over apps.

- **Floating ghost** (`GhostPet.kt`): tap to talk, hold to draw, drag to move; it dozes when idle, steps
  aside when the agent taps where it sits, and hides while the app itself is open. Also called by the
  "Ghost" quick settings tile and, when Ghost-Prime is the digital assistant app, by that gesture (`Summon.kt`).
- **`Engine.kt`** owns the conversation, the running task, the queue and the voice. The Assistant tab and
  the ghost's card are both `Engine.Face`s, so a task doesn't depend on either being open.
- **Pen** (`PenView.kt`): "Ask" sends a screenshot with your drawing plus the words under it with your next message.
  Then one tap: What is it?, Translate, On laptop (Search when none is paired).
- **"… on my laptop"** (`Laptop.kt`): see *Control the laptop by voice* below.
- **Frame and Ghost's own drawings** (`Overlay.kt`): an overlay that never takes touches.
- **"Hey Ghost"** (`WakeWord.kt`, model in `assets/wake/`): recognised on the phone by sherpa-onnx in a
  microphone foreground service, so Android shows a notification and the mic dot. Android doesn't let an app
  start it in the background: after a restart it asks for one tap. On Samsung set the app's battery use to
  Unrestricted. Locked, the model gets only harmless tools, because anyone's voice can wake it.

## Assistant tab: the phone on its own (v1.4)

The **Assistant** tab works without the laptop: open its **Settings**, pick **Gemini** (free key
from aistudio.google.com/apikey) or **Claude** (API key), paste the key, and ask it to do things on
the phone ("open YouTube and search for lo-fi music"). It reads the screen through the
Accessibility service, taps, types, swipes, presses back/home and opens apps by name, showing each
step. Irreversible taps (send, pay, delete, call…) and its questions show as cards; if another app
is in front, a "Ghost-Prime needs you" notification takes you to the card. It needs only step 1
(Accessibility) from the Connection tab; step 2 is for the computer's screenshots. Code:
`AiClient.kt` (providers), `PhoneAgent.kt` (tools and loop), `AssistantPanel.kt` (the tab).

**Two modes** (switch above the message box, remembered):
- **Talk**: reads its replies, questions and approval requests aloud with Android's own voice.
- **Just do it**: acts at once, no commentary, never speaks, not even when it's done. Approvals still show.

**Queue**: anything sent while a task runs goes next, in order. Tap the mic and say one task after
another; it listens until you stop talking or another app comes to the front. While it works in
another app, tap the ghost or use **Add a task** on the "Ghost-Prime is working" notification. Stop (or saying "stop")
clears the queue; a failed task drops the rest and says which. Voice is Android's own recogniser and
text to speech (`Voice.kt`), not the Gemini Live connection the PC app uses. Approving is always a tap.


The phone-side counterpart to the Chrome extension. It connects to the Ghost-Prime bridge over your
LAN and lets the agent **see and drive your Android phone** — no root, no adb, no laptop tether.

It speaks the exact same long-poll protocol the bridge proved with `scripts/fake-phone.mjs`
(`/poll` → run command → `/result`), and registers as a **named device** (`kind=phone`) so it shows
up next to Chrome/Brave in the app.

## What it can do
Backed by three sanctioned Android capabilities (granted once, revocable any time):

| Capability | Android API | Commands |
|---|---|---|
| **Accessibility service** | `AccessibilityService` | `uiDump` (live UI tree), `tap` (x,y or by text), `swipe`, `type`, `key` (back/home/recents) |
| **Screen capture** | `MediaProjection` | `screenshot` (real pixels, base64 PNG) |
| **App launch** | launch intents | `openApp` (by package or URL/deep-link) |

The combination of `uiDump` (structured elements) + `screenshot` (pixels) is the "fusion" that makes
taps reliable instead of pixel-guesswork.

## Build
Needs JDK 17+ and the Android SDK (platform-34, build-tools 34). From this folder:

```bash
# point to your SDK (this file is gitignored)
echo "sdk.dir=$HOME/Android/Sdk" > local.properties

./gradlew assembleDebug         # or: gradle assembleDebug
# → app/build/outputs/apk/debug/app-debug.apk
```

(The CI/dev box here builds with `~/tools/gradle-8.9/bin/gradle assembleDebug`, `JAVA_HOME` →
the JDK 21 install, `ANDROID_HOME` → `~/Android/Sdk`.)

### Build on GitHub
Every push builds the APK and puts it on one fixed release, so this link is always the newest build:
**https://github.com/ivanluckz/Ghost/releases/download/phone-app-latest/ghost-prime.apk**
(workflow **Build phone-app APK**; a push to any branch replaces the file, and the release notes say which one).
Each run also keeps its own copy as the `ghost-phone-app-debug` artifact.

Each run signs with a new key unless the repo secret `PHONE_DEBUG_KEYSTORE_B64` is set, and Android
refuses to update an app signed with a different key ("App not installed"): uninstall the old one
first. To fix it for good, make one keystore, save its base64 as that secret, and never commit it:

```bash
keytool -genkeypair -keystore ghost-debug.keystore -storepass android -keypass android \
  -alias androiddebugkey -dname "CN=Android Debug,O=Android,C=US" -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 ghost-debug.keystore    # paste into Settings → Secrets and variables → Actions
```

## Install + connect
1. **Sideload** `app-debug.apk` (enable "install unknown apps" for your file manager/browser).
2. Open **Ghost-Prime** on the phone and set **Bridge host** to your computer's LAN IP (same Wi-Fi),
   port `8731`, and the **private token** you set as `GHOST_BRIDGE_TOKEN` in the app's `.env` (the
   same value goes in the extension settings).
3. On the computer, run the app with the bridge reachable off-loopback: `GHOST_BRIDGE_HOST=0.0.0.0`.
   A private `GHOST_BRIDGE_TOKEN` is REQUIRED for this — with the default `ghost-local` token the
   app refuses `0.0.0.0` and binds `127.0.0.1` instead (the phone won't be able to connect), because
   anyone on the network who could reach the port would be able to run tasks through the agent.
4. In the app, tap through: **1 Enable Accessibility → 2 Grant screen capture → 3 Start connector**.
   **Android 13+ (e.g. the Galaxy A05):** a sideloaded app's Accessibility toggle is greyed out
   ("Restricted setting"). Tap it once, then Settings → Apps → Ghost-Prime → ⋮ (top right) →
   **Allow restricted settings**, and switch it on again. (`adb install` avoids this.) Play Protect
   may warn: choose "Install anyway"; turn off Samsung Auto Blocker if it refuses the APK.
5. The phone now appears as a named device (e.g. *Pixel 8*) in Mission Control. The phone's own
   status can say "waiting for Ghost-Prime" for up to 25 s after connecting: that's the long-poll.
6. First end-to-end check: from the computer run `phone_ui`, `phone_tap`, then **two**
   `phone_screenshot`s in a row (the second must succeed on an unchanged screen).

## Control the laptop from the phone (v1.3)
The **Control laptop** tab works the other way round: it shows the chat the Ghost-Prime window
mirrors (`GET /chat`, needs the app's mirror button on, which is the default), sends what you type,
say (mic, Android's built-in speech recogniser) or tap as a quick action as a new task (`POST /task`),
and shows the laptop's "Are you sure?" cards with Confirm / Cancel (`GET`/`POST /confirm`). The
tab has no Stop button. It needs only pairing, not the
Accessibility or screen-capture permissions.

## Control the laptop by voice (v1.9)
Say or type it anywhere the ghost listens: "open my slides **on my laptop**", "**tell my laptop to** play jazz",
"**laptop,** what's the weather", "lock my laptop". `Laptop.direct()` recognises these without any AI on the phone.
"Open **this** on my laptop", or a request with a part for each device, goes through the phone's AI, which gets a
`laptop` tool only when you mentioned the laptop yourself. The task is tracked (`POST /task {track:true}`, then
`GET /task?id=`), so it doesn't need the chat mirror. Risky steps always ask, even with the PC on
FULL AUTO, and an approval can be given on either device. A locked
phone asks you to unlock first. Needs pairing, the same Wi-Fi, and an equally new Ghost-Prime on the laptop.

## Security
The Accessibility + screen-capture + notification permissions are powerful — that's why Android
guards them with explicit, scary-looking prompts. Only this app (talking to your own machine on your
own Wi-Fi, gated by the shared token) uses them. Turn off the Accessibility toggle to instantly
revoke all control.

## Status
**v1.2, built 5 Oct on the Chromebook** (`/home/lol/tools/gradle-8.9/bin/gradle assembleDebug --offline`; the
`./gradlew` wrapper tries to download Gradle, which stalls on the school link). It includes the
overnight 25 Sep fixes, which were written without an Android SDK and are compiled here for the
first time: plain-HTTP to the Chromebook is now allowed (`usesCleartextTraffic`; without it Android 9+
refused every poll, so no earlier build could ever connect), a second screenshot of an unchanged
screen returns the last frame instead of failing, Stop/re-pair no longer flips the status back to
"Connected", a wrong token says so, rotating the phone no longer re-applies the QR pairing, and
openApp fails clearly when Accessibility is off.

v1 (`versionCode 1`). The accessibility actions (`uiDump`/`tap`/`type`/`key`) and `openApp` are
straightforward; `screenshot` (MediaProjection) is the piece most likely to want on-device tuning
across OEM skins. The agent-side `phone_*` tools that call these are the next step in the main app.
