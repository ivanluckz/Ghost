# Ghost — the collab phone app

One Android app with two identities: **Ghost** (the cloud ghost, the default) and **Ghost-Prime**
(this repo's ghost). Switch in the app: Phone tab, "Who answers".

This folder is a **mirror**. The source of truth is `Lionsbest9/spectre-studio` (this copy is from
commit `4feb52c`). Change it there and re-run `scripts/mirror-to-ghost.sh`; edits made here are
overwritten by the next mirror.
The names Mochi and Spectre were renamed to Ghost in this copy only (11 Nov 2026); the source repo still uses them,
so the next mirror brings them back unless the rename is made there too. Settings saved by an installed app
under the old names are copied across once at start (`LegacyPrefs` in `GhostApp.kt`).

Build: `./gradlew :app:assembleDebug` (needs the Android SDK; set `sdk.dir` in `local.properties`).
The earlier connector app in `phone-app/` is untouched and stays until its remaining pieces (the
Claude brain option) are folded into this one.
