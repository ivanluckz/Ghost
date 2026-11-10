# Mochi x Ghost-Prime — the collab phone app

One Android app with two identities: **Mochi** (Spectre's cloud, the default) and **Ghost-Prime**
(this repo's ghost). Switch in the app: Phone tab, "Who answers".

This folder is a **mirror**. The source of truth is `Lionsbest9/spectre-studio` (this copy is from
commit `4feb52c`). Change it there and re-run `scripts/mirror-to-ghost.sh`; edits made here are
overwritten by the next mirror.

Build: `./gradlew :app:assembleDebug` (needs the Android SDK; set `sdk.dir` in `local.properties`).
The earlier connector app in `phone-app/` is untouched and stays until its remaining pieces (the
Claude brain option) are folded into this one.
