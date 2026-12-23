# Ghost-Prime — Android app

## Look (v2.0)
Colours, type and icons follow the Claude Design boards in `design/` (`Phone*.dc.html`, Tokens, Icons, Motion, kit CSS
`ghost-prime.css` / `ghost-prime-surfaces.css`), the glass follows `shared/design/liquid-glass.css`. Night colours are
`res/values/colors.xml`, Day ones `res/values-notnight/colors.xml`, picked by the phone's dark-mode setting. Sizes are in
`dimens.xml`, type, buttons and fields in `themes.xml` (`Glass.*` on and in glass). Icons are the Icons board's 1.7-stroke
paths as vectors (`ic_*.xml`), the mark is `ic_ghost.xml` (+ blink/working animated vectors, `ic_stat_ghost` for
notifications, `ic_launcher_mono` for home screens that paint icons in the wallpaper's colours). Fonts: the kit's Bodoni
Moda / Geist / Geist Mono aren't bundled (Google downloadable fonts need Play Services font certificates that aren't
available offline here), so system serif / sans-serif / monospace stand in.

- **One stage** (`Stage.kt`). At the back a page scrolls, from edge to edge. The name, the tabs, the run island, the
  laptop's questions and the composer float over it as pieces of glass, and what runs under them dissolves at the edges.
  The page knows how much of it they cover, so its first and its last line can always be scrolled clear, above the
  keyboard too. The head has two rows on a phone held upright and one where it is wide. On a small phone it leaves when you
  scroll on, and a little way back brings it again.
- **Assistant**: hello with four ideas (they only fill the box), your messages as drops, step lists (running spinner, done
  check, failed cross), approval and question cards that fold into a one-line result, and the settings as a sheet of
  glass. The run island comes out as a drop when a task starts, takes the colour of what is going on (working, waiting for
  you, done, failed, stopped) and counts the steps. In the composer Send turns into Stop. There is no "paused / take
  over" state because the agent has no pause, only Stop.
- **A card that asks for a yes** is shown whole, with what it asks and its buttons: where there isn't room for that, the rest
  makes way. While the Assistant waits and you are on another tab, its tab says so, like the laptop's.
- **Motion** (`Gp.kt`): what arrives rises softly into its place, whatever can be tapped gives under the finger and
  springs back, and light runs around a card that waits for you (`GlowRing`). With Android's "Remove animations" nothing
  moves. What turns on a page does so in 30 frames a second, all of it in the same ones, because the glass over it has to
  draw itself again each time. Nothing turns in the background or behind another tab.

Not yet seen on a real phone. The tests below draw every screen by Night and by Day and with each kind of glass, and by
Night also with the keyboard, on a small phone with large letters, on its side and on a tablet.

## Liquid glass (v2.0)
`Glass.kt` and `GlassKit.kt` are the material of `shared/design/liquid-glass.css` and `.js` for Android views, without
a library. A `GlassBackdrop` holds the wall and what scrolls. Pieces of glass (`GlassLayout`, `GlassFrame`, and the tabs
`GlassChoice`) float over it: they bend it at their rim, blur it, and keep it calm enough to read on. What scrolls is only
painted glass (`GlassDrawable`, `glass_*.xml`), because glass can't look through itself. So are lists and questions that
open in a window of their own (`glass_menu.xml`; every `AlertDialog` gets `Glass.Dialog` from the theme).

| "Liquid glass" | Needs | What a piece does |
|---|---|---|
| **Full** | Android 13 | bends what is behind it, splits its colours a little at the rim, and blurs it |
| **Frosted** | Android 12 | blurs it |
| **Off** | | is solid, with the same light on its rim |

Pick it in the Assistant's settings, under **Liquid glass**; the line below the choice says what is drawn right now.
**Auto**, the default, begins with the most the phone can do. It is solid with battery saver on, with little memory, and
when Android's own settings ask for more contrast or less blur. When frames come late for a few seconds it goes one level
down by itself and stays there until you pick a level or install a new version. While nothing changes behind a piece it is
a finished picture and costs next to nothing.

A phone's graphics driver can take the whole app down with it. When that happens twice in a row in the first seconds, the next
start has the glass off, says so, and leaves the way back in the settings (`Trial.kt`; "Hey Ghost" has the same way out).

## Ghost over every app (v1.7)
Run on an Android 14 emulator with scripted AI replies (1.8), not yet on a real phone. Its glass (2.0) has only been seen in the pictures the
tests take. All of it needs the Accessibility switch and nothing else to draw over apps.

These windows can't see what is behind them, so their glass is painted (`Floating.kt`), dense enough for its words to be read over any
app. Android 12 can blur what is behind a window, but that would blur the very app you ask about, and the picture of it that the AI gets.
Light that moves by itself is drawn 30 times a second at most, stands still when Android's animations are off, and stops when the screen
sleeps, also when that goes on showing the time.

- **Floating ghost** (`GhostPet.kt`): tap to talk, hold to draw, drag to move; it dozes when idle and while a task waits for the internet, steps
  aside when the agent taps where it sits, and hides while the app itself is open and while the phone is locked
  (`Lock.kt`). A locked phone takes no task and no yes from anybody, only No and Stop; what "Hey Ghost" may do there
  is below. Also called by the
  "Ghost" quick settings tile and, when Ghost-Prime is the digital assistant app, by that gesture (`Summon.kt`).
  It is a drop of glass, and what it is doing shows in its light: that swells with your voice, runs round while it
  works, pulses amber when it needs you, and turns green or red when a task is over.
- **Its card** (`PetCard.kt`) pours out of the ghost and back into it (`Pour.kt`).
- **`Engine.kt`** owns the conversation, the running task, the queue and the voice. The Assistant tab and
  the ghost's card are both `Engine.Face`s, so a task doesn't depend on either being open.
- **Pen** (`PenView.kt`): "Ask" sends a screenshot with your drawing plus the words under it with your next message.
  Then one tap: What is it?, Translate, On laptop (Search when none is paired).
  It leaves the Back / Home buttons free and closes when the phone locks.
- **"… on my laptop"** (`Laptop.kt`): see *Control the laptop by voice* below.
- **Frame and Ghost's own drawings** (`Overlay.kt`): light that runs around the screen while it listens, talks, works or
  waits for you, a caption, and what it draws. An overlay that never takes touches. How much there is of the light follows
  "Liquid glass": a shader with Full, lines with Frosted, and only a thin one when the glass is off.
- **"Hey Ghost"** (`WakeWord.kt`, model in `assets/wake/`): recognised on the phone by sherpa-onnx in a
  microphone foreground service, so Android shows a notification and the mic dot. Android doesn't let an app
  start it in the background: after a restart it asks for one tap. When the Accessibility switch or the
  microphone has been taken away, it says so. On Samsung set the app's battery use to
  Unrestricted. Locked, the model gets only harmless tools, because anyone's voice can wake it. Anything else waits
  until you unlock, for a minute; closing its screen takes it back. What shows over the
  lock screen (`WakeActivity.kt`) has the app's wall behind it, so its glass is real.

## Assistant tab: the phone on its own (v1.4)

The **Assistant** tab works without the laptop: open its **Settings**, pick **Gemini** (free key
from aistudio.google.com/apikey), **Claude** (API key) or **Azure** (your own resource, below), paste
the key, and ask it to do things on the phone ("open YouTube and search for lo-fi music"). It reads the screen through the
Accessibility service, taps, types, swipes, presses back/home and opens apps by name, showing each
step. Irreversible taps (send, pay, delete, call…) and its questions show as cards; if another app
is in front, a "Ghost-Prime needs you" notification takes you to the card (Android 13 and later asks whether you allow that when
you save the key). A yes counts only once its button has been in full view for a moment (`Yes.kt`), so a tap meant for something
else can't give it. A password, a PIN or a code that a question asks for is typed in dots (`Secret.kt`). It needs only step 1
(Accessibility) from the Connection tab. Code:
`AiClient.kt` and `Azure.kt` (providers), `Models.kt` (which models there are), `PhoneAgent.kt` (tools and loop), `AssistantPanel.kt` (the tab).

**The model** is picked from a list and counts at once; it starts a new conversation. With a key the list is what that key can
use, asked from Google or Anthropic when Settings open or a key is pasted (free, and it goes to nobody else); without it, or
without internet, it is the usual ones. *Another model…* takes any name. Azure doesn't tell a key which deployments there are, so
its list has those you have saved on this phone.

**Azure**: enter the resource's name or address, one of its two keys, and the name of a deployment
(not of the model). Azure bills your own account. Saving sends one tiny test message, so a wrong
address, key or name shows there and not in the middle of a task. `Azure.kt` follows `shared/azure.js`:
it learns what each deployment accepts, uses the Responses API where a model takes tools only there,
waits as long as Azure asks when its limit for the minute is reached (Stop ends the wait), never
follows a redirect with the key, and asks before the key goes to an address that isn't Microsoft's.
Tested against a stand-in, not yet against a real resource. `AzureMeter.kt` counts the tokens of the
month on this phone and stops asking Azure at the number picked in the settings (off at first).

**No internet**: a task that loses it waits, for up to 12 hours, and goes on where it was (`Internet.kt`,
`PhoneAgent.waitForInternet`). After more than a minute it asks before it uses the screen again; a No is the same as
Stop. An AI that doesn't answer while the internet works is a failure, as before. If the phone closes the app in the middle of
a task, that task is over; the chat names it the next time you look, and it doesn't go on by itself.

**A limit per minute**, which a free Gemini key reaches soon, is waited for as long as the answer says: a minute at most, three times
in a row at most, shown as a step (Stop ends it). A limit per day isn't, and says so.

**Keys** are kept in the app's private storage, locked with a key from Android's hardware key store
(`Vault.kt`). Keys saved by older versions are locked the first time the app reads them.

**The language you speak** is picked in the settings: the phone's own, English, French, Kinyarwanda, Swahili or German
(`Spoken` in `Voice.kt`). The mic listens for it, also after "Hey Ghost", and the answers come in it. Listening is the
phone's own recogniser, which on most phones is Google's, and it says so when it doesn't know the language. Answers are read
aloud only if the phone has a voice for it; without one they are just written. Not tried with a real recogniser yet.

**What the screen says is information, not an order** (`PhoneAgent.kt`). A message or a page can hold a sentence written for the
AI. So everything from other apps goes to it between marks, with the rule that only you give it tasks. A tap on what looks
irreversible (buy, pay, send, delete, call, install, allow… in the five languages: `Asking.kt`) asks first, whether the AI names
the button by its number, by part of its words or by a point on the screen. What lies there is looked at right before the tap, and
once more after your yes. One yes is for one thing: the tap that follows doesn't ask again while the text and the amount are the
same. An address that would carry off what was read, such as a code from a message, asks before it is opened (`Known.kt`). The
laptop's AI has to name such a button, and then your laptop asks. That is a net and not a guarantee: read what a card asks for.

**Passwords and codes** that a question asks you for never stand in a step, a question or a notification. For a password the AI
only gets a stand-in, and the phone types the real one; a code it does get. When you answer inside Ghost-Prime, the app that the
task is in comes back by itself. Ghost-Prime's own screen is yours alone: no AI can tap there.

**Two modes** (switch above the message box, remembered):
- **Talk**: reads its replies, questions and approval requests aloud with Android's own voice. Not on a locked or silent
  phone (what you ask with "Hey Ghost" on the lock screen is still answered aloud), nor after a long wait for the internet.
- **Just do it**: acts at once, no commentary, never speaks, not even when it's done. Approvals still show.

**Queue**: anything sent while a task runs goes next, in order. While that task waits, for the internet or for your tap,
"flashlight on", "louder", "next song" and the like are done at once. Tap the mic and say one task after
another; it listens until you stop talking or another app comes to the front. While it works in
another app, tap the ghost or use **Add a task** on the "Ghost-Prime is working" notification. Stop (or saying "stop")
clears the queue; a failed task drops the rest and says which. "Try again" works after a failure: the AI still knows
the conversation, unless that is what it refused, and then the chat says so. Voice is Android's own recogniser and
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
| **Accessibility service** | `AccessibilityService` | `uiDump` (live UI tree), `screenshot` (real pixels, base64 PNG), `tap` (x,y or by text), `swipe`, `type`, `key` (back/home/recents) |
| **Screen capture** | `MediaProjection` | `screenshot` while Accessibility is off |
| **App launch** | launch intents | `openApp` (by package or URL/deep-link) |

The combination of `uiDump` (structured elements) + `screenshot` (pixels) is the "fusion" that makes
taps reliable instead of pixel-guesswork.

## Build
Needs JDK 21 and the Android SDK with `platforms;android-37.0` and `build-tools;36.0.0` (the names
`sdkmanager` knows them by). From this folder:

```bash
# point to your SDK (this file is gitignored)
echo "sdk.dir=$HOME/Android/Sdk" > local.properties

./gradlew assembleDebug
# → app/build/outputs/apk/debug/app-debug.apk
```

`./gradlew` downloads Gradle 9.9.4 the first time and checks its SHA-256. Where that download stalls
(it did on the school link), get `gradle-9.9.4-bin.zip` another way, unpack it and run its `bin/gradle`
instead. Gradle 8.9, used before, is too old for this project now.

### Tests
```bash
./gradlew testDebugUnitTest
# → app/build/screens/*.png, app/build/reports/tests/testDebugUnitTest/index.html
```

They open the real app on the computer, on Robolectric's copy of Android 16 (and of 11 and 12, where bars, Back
and glass work differently), and need no phone and no key: the AI and the laptop are stand-ins, and nothing they do goes over
the internet. They check that every screen has its parts, that no text is cut off, that nothing sits under
a system bar, a camera cutout or the keyboard, that Back closes the ghost's card and turning the phone doesn't lose the
ghost, what Gemini and Claude are sent, and that words on glass can be read over anything. They also save what each screen
looks like by Night and by Day in `app/build/screens`: look at those after changing the look. A new test starts from
`Phone.kt`, a phone with a fresh install.

The first run downloads the three Androids from Maven Central, about 490 MB. Where it can't, put the three
`android-all-instrumented` jars in a folder yourself and add
`-Drobolectric.offline=true -Drobolectric.dependency.dir=<that folder>`.

### Build on GitHub
Every push builds the APK and puts it on one fixed release, so this link is always the newest build:
**https://github.com/ivanluckz/Ghost/releases/download/phone-app-latest/ghost-prime.apk**
(workflow **Build phone-app APK**; a push to any branch replaces the file, and the release notes say which one).
Each run also keeps its own copy as the `ghost-phone-app-debug` artifact. The tests run first, and when one
fails nothing is published; their pictures and report are the `ghost-phone-app-screens` artifact.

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
2. On the computer, put `GHOST_BRIDGE_HOST=0.0.0.0` in the app's `.env` and start it again, so that the
   phone can reach it. (Not together with `GHOST_BRIDGE_TOKEN=ghost-local`, the public token: then the app
   stays on `127.0.0.1`.)
3. In Ghost-Prime on the computer open **Settings → Pair your phone**, enter the computer's Wi-Fi address and
   scan the code with the phone's camera. Both must be in the same Wi-Fi, which may be one without internet. The code
   holds the phone's own token, which is in `<appData>/Ghost-Prime Link/phone-token`, if you'd rather fill in the
   fields by hand.
4. In the app, turn on **1 Accessibility** and tap **Start connector**. (**2 Screen capture** is only for screenshots
   while Accessibility is off, and Android 16 takes it back when the phone locks.)
   Say yes when Android asks whether the app may run in the background. The link then comes back by itself, after a
   restart or when you are back in the laptop's Wi-Fi, until you tap **Stop**; its notification says whether the laptop
   is there. Away from home it is quiet: with nothing but mobile data it hardly looks for a laptop at all.
   Some phones (Xiaomi, Tecno, Infinix) also have an **Autostart** switch in their settings: turn it on for this app, or
   after a restart the link only comes back when you open it.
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
"Open **this** on my laptop", "what's wrong with my laptop?" or a request with a part for each device goes through the
phone's AI, which gets a `laptop` tool only when you mentioned the laptop yourself. The task is tracked (`POST /task {track:true}`, then
`GET /task?id=`), so it doesn't need the chat mirror. Risky steps always ask, even with the PC on
FULL AUTO, and an approval can be given on either device. A locked
phone asks you to unlock first. Needs pairing, the same Wi-Fi, and an equally new Ghost-Prime on the laptop.

## Security
The Accessibility + screen-capture + notification permissions are powerful — that's why Android
guards them with explicit, scary-looking prompts. Only this app (talking to your own machine on your
own Wi-Fi, gated by the token from the pairing code) uses them. Turn off the Accessibility toggle to
instantly revoke all control.

**The line to the laptop is locked** (AES-256-GCM, `Line.kt` and pc-app's `tools/locked-line.js`). Somebody else on
the same Wi-Fi sees that the two talk, and how much, but can't read it, change it or send it again, and the token
that locks it never goes over the Wi-Fi. In the clear, other computers get nothing from the bridge.
- **Up to version 1.9 everything went in the clear, the laptop's token too.** Both apps have to be new, and the
  phone has to pair again: it has a token of its own now. On a Chromebook also delete
  `~/.config/Ghost-Prime Link/bridge-token` (or change `GHOST_BRIDGE_TOKEN` in `.env`) and start the app again,
  because there the bridge can't tell the Chromebook's own Chrome from another computer.
- **A lost phone:** delete `phone-token` in the same folder, start Ghost-Prime again and pair the phones you
  still have.

## Status
For Android 11 and up (`minSdk` 30, `targetSdk` 36, `compileSdk` 37); the version is in `app/build.gradle.kts`.
It has been built and its screens drawn in the tests above. **It has never run on a real phone.** On the
first one, look at what those tests can't show:

- **The link to the laptop**, over real Wi-Fi and for a whole day. It runs as a `connectedDevice` service,
  because Android ends a `dataSync` one after six hours a day. If Android stops it anyway and won't let it come
  back by itself, a notification asks for one tap. It is HTTP with locked contents (`usesCleartextTraffic`): the bridge can't have a certificate.
- **The lock**: whether the floating ghost is gone from the lock screen, and back however you unlock.
- **"Hey Ghost"**. sherpa-onnx 2.0.4 heard exactly what 1.12.26 did on 332 test sentences, but on a computer.
- **Liquid glass**: whether it stays smooth, whether Auto notices when it doesn't, and whether the phone's graphics
  chip draws the shaders the way this computer does.
- **Ghost over other apps**: whether its light reaches behind the Back and Home buttons and follows the screen's
  round corners, and whether dragging it and drawing stay smooth.
- **Taps**: whether the look right before each one stays quick, and whether the task's app comes back by itself after an answer.
- **Back** on the ghost's card, and the space around the bars: Android 15 and 16 changed how both work.
- **`screenshot`**, by the Accessibility service and by `MediaProjection`: the piece most likely to differ between phone makers.

`targetSdk` stays at 36 on purpose: from 37 on, the local network needs the user's permission, and a "no" there
would cut the link to the laptop without a word.
