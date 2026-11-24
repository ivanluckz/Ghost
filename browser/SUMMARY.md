# Ghost-Prime: what it can do now

Ghost-Prime is a real web browser with an AI agent built in. The agent can click, type, read and plan for you. This page lists everything it does, grouped by area, and says how to open each part.

**Three things to remember:**
- **Ctrl+K** opens the command palette. Type a few letters of anything below and press Enter.
- **Ctrl+E** opens the Ghost-Prime sidebar, where you chat with the agent. It starts closed.
- **ghost://settings** is the settings hub. Every page and switch is there, with search (press `/`).

## Browsing & tabs
| Feature | What it does | How to use it |
|---|---|---|
| Browser basics | Tabs, history, bookmarks, downloads, find, zoom, print | `Ctrl+T`, `Ctrl+H`, `Ctrl+D`, `Ctrl+J`, `Ctrl+F`, as in Chrome |
| Command palette | Finds tabs, history, bookmarks and every command, grouped | `Ctrl+K` |
| New-tab page | A calm landing page: a big clock in 2 styles (Minimal, Analog; 12/24 h, seconds), the date, a greeting with your lock-screen words, one bar to search or ask Ghost-Prime, glowing shortcut tiles (add your own with +), and optional cards (a glance row with your timer and music; weather, bookmarks, notes). It keeps text readable over any wallpaper, image or video | `Ctrl+T`; **Customize** at the bottom right |
| Vertical tabs / split view | Tabs on the left, or two tabs side by side | `Ctrl+Shift+,` / `Ctrl+Shift+\` |
| Spaces | Separate sets of tabs (School, Gaming…), each with its own colour | Ctrl+K → **New space**, `Ctrl+Alt+1…9` |
| Link peek | Preview a link in a floating card | `Shift`+click, or hold the click |
| Mini windows | Links from other apps open in a small window | Ctrl+K → **New mini window** |
| Web panels | Discord, WhatsApp, music in a side strip | Round icons at the right edge, `Ctrl+Shift+P` |
| Boosts | Your own look for a site ("hide YouTube Shorts") | Ctrl+K → **Boost this site…** |
| Extensions | Chrome Web Store extensions | Ctrl+K → **Manage extensions** |
| Dark mode | Dark sites | Ctrl+K → "dark mode" |

## Agent & automation
| Feature | What it does | How to use it |
|---|---|---|
| The agent | Does real tasks in your tabs | `Ctrl+E`, then type |
| Background tasks, schedules, watchers | Run several tasks at once; "every Monday…"; "tell me when the price drops" | Ctrl+K → **Run a task in the background…** / **Schedule a task…** / **Watch this page for changes…** |
| Teach a skill | Do a task once and it learns to repeat it | Ctrl+K → **Teach Ghost-Prime a skill** |
| Ghost tricks | Say a phrase and a routine runs: *grind mode* opens your study tabs, starts a 50-minute focus session and mutes Discord. Comes with grind mode, game time, wind down and code mode | Type the phrase in the sidebar; *teach a trick: when I say … : …*; Ctrl+K → **Run trick…** (`ghost://tricks`) |
| The ghost connects apps | Ask it to connect an app and it finds the connector and shows the exact command; you finish it on `ghost://connectors` and type any secrets yourself | Type *connect my Notion*; **/connect**; Ctrl+K → **Ask the ghost to connect an app…** |
| Deep research | Reads many sources and writes a report with citations | Type **Research …** or **Deep research …** |
| Library | Everything the agent made | Ctrl+K → **Open library** |
| Mini apps, connectors, other AIs | Build small apps, also smart ones that use the AI or run the agent on a schedule (each asks you first; per-app limits, log and revoke on `ghost://apps`); GitHub or Notion for the agent; OpenAI, Gemini, OpenRouter and more | Ctrl+K → **Make an app…** / **Manage connectors** / **Open AI providers, memory & account** |

## Study, coding & gaming
| Feature | What it does | How to use it |
|---|---|---|
| Show me | Ask about the page out loud; it answers by voice and draws on the page, including 3D models | Hold **Alt+S** and talk (tap to type) |
| Ghost Render | Show me's visuals start in about a second: the AI describes the visual in a short scene language and Ghost-Prime draws it with 36 built-in components (diagrams, charts, function plots, circuits, molecules, cells, code, 3D parts…), step by step as it talks. Also used by Watch-along, the game sidekick and the agent | On by default; Settings → AI → **Show me visuals** / **Visual model** |
| Show me on the whole screen | The same, over any app | **Ctrl+Shift+Space** |
| Watch-along | Notes beside a lecture video, "Wait, what?" explanations, flashcards | **Alt+W**, then **Alt+Q** |
| Exam simulator | A timed MYP-style practice exam from your own notes. You pick the subject, criteria A–D, length and difficulty. It runs full window with a countdown, autosaves your answers, can lock distractions, and the ghost invigilates. Marking gives an indicative practice band (0–8) per criterion, feedback quoting your words, what a higher band would include, and a visual. It never writes your coursework, and the questions are original (not past papers). Results go to the Library | Ctrl+K → **Start a practice exam…** (`ghost://exam`), `/exam`, island → **Practice exam** |
| Ask across tabs | Compare or summarise everything you have open | Ctrl+K → **Ask Ghost-Prime about all open tabs** |
| DevTools | For coding | `F12`, `Ctrl+U` |
| Gaming mode | Freezes background tabs and pauses tasks | **Ctrl+Alt+G** |
| Game sidekick | Ask about what's on screen in your game | **Ctrl+Alt+H** |
| Clip the last 30 s | Saves a game replay to Downloads/Ghost-Prime clips | **Ctrl+Alt+C** (turn on the replay buffer first), `ghost://clips` |

## Media & island
| Feature | What it does | How to use it |
|---|---|---|
| The island | What's playing, the agent's progress, timers | Click it, or **Alt+I** |
| Focus timer, lyrics, picture-in-picture, per-tab volume | Focus sessions, synced lyrics, pop-out videos, a volume for each tab | Ctrl+K → **Start a 25-minute focus session**; **Alt+P**; the speaker on a tab |
| Meeting notes | Meet, Zoom or Teams: transcript, summary, action items. Only starts when you click | Island → **Take notes** |
| Natural voice | Kokoro, an offline voice on your PC; everything that speaks uses it | Ctrl+K → **Change voice…** |
| Push-to-talk anywhere | Hold Right Ctrl (or a mouse side button) in any app, talk, let go: the agent does it and answers out loud. Speech-to-text runs offline (Whisper) | Hold **Right Ctrl**; settings at `ghost://voice-input` |
| Talk with Ghost-Prime | A voice call with the agent: talk over it to interrupt; chat, quiz-me and rubber-duck modes | Ctrl+K → **Talk with Ghost-Prime**, **Ctrl+Alt+T**, island → **Talk** |
| Ghost buddy | A little 3D ghost that reacts to what's happening, with add-on animations (dance, salute, yours). On by default | Right-click it for its menu; Ctrl+K → **Play buddy animation…** / **Turn off the ghost buddy** |
| Desktop pet | The ghost leaves the browser. It wanders the taskbar, sits on window title bars, dances to music, waits in the corner while you game, sleeps when you're idle, and hides for fullscreen apps. Off by default | Ctrl+K → **Let the ghost out on the desktop**; buddy menu → **Live on the desktop** |
| Talk to the ghost | A small chat beside the ghost, the same conversation as the sidebar: spoken replies, approval cards, and the ghost acts it out (thinks, nods, waves, points). "Show me…" questions are presented by the ghost: it flies to the thing and the card sits beside it | Click the ghost, or talk with push-to-talk ("hey ghost…"); Ctrl+K → **Talk to the ghost** |
| / commands | Shortcuts in the ghost chat and the sidebar: /flash, /explain, /summarise, /quiz, /show, /boost, /watch, /research, /trick, plus your skills and tricks | Type **/** |
| Drag to the ghost | Drop a link, image, text, file or tab on the ghost: a ring of actions (summarise, explain, flashcards, save to Library, ask, peek, watch along, Show me) | Drag it onto the ghost |

## Privacy & safety
| Feature | What it does | How to use it |
|---|---|---|
| Permission rules | Allow, Ask or Block for each action and site; sending, buying, deleting and signing in ask by default | Ctrl+K → **Set agent permissions** |
| Prompt-injection guard | Web pages can't give the agent orders; risky steps ask you first. After reading a page the agent can't propose a connector, secrets never pass through it, and it can never confirm a command or turn off approvals | Always on |
| Lock Ghost-Prime | A password lock screen at startup, after idle, or with **Ctrl+Alt+L**. While it's locked, tabs are muted and links and hotkeys wait. Off by default. (Windows Hello is switched off for now: this PC doesn't have it) | `ghost://lock`, Ctrl+K → **Lock settings** |
| Vault | Saves passwords | Ctrl+K → **Open password vault** |

## Settings
- `ghost://settings` (Ctrl+K → **Open settings**) has six sections. The left sidebar reaches every `ghost://` page, and `/` searches everything.
- Appearance: Night or Day theme, accent colours (including "Match wallpaper"), gradient wallpapers, video wallpapers. Your system's reduced-motion setting calms every animation.
- Video wallpapers: a video or GIF from your PC behind the browser, the new-tab page, the lock screen and `ghost://` pages, with 12 effects (Crimson glow, Duotone, Neon, Aurora, Blur glass, your own gradient…). With "Match wallpaper", the accent follows the colours of the video as it plays. It pauses when the window is hidden, on battery and in gaming mode. Ctrl+K → **Choose a video wallpaper…** / **Video wallpaper effect…**, or `ghost://video-wallpaper`.
- The sidebar starts closed (`Ctrl+E` opens it). **Esc** stops a task only when you press it inside the open sidebar.

## Under the hood
- Electron 44 (the castlabs build, so Netflix and Spotify work), with Playwright driving the tabs for the agent.
- Runs on Claude, or on OpenAI, Gemini, OpenRouter and other providers. Each feature is its own file in `electron/`, and shared logic is in `src/`.
- The voice is Kokoro-82M. It downloads about 92 MB the first time something speaks, then works offline. You can switch to the Windows voice instead.
- Over 50 automated test suites, most with a scripted fake AI, so they cost nothing to run.
- The Windows build leaves out the voice engine's files for other systems.

## Known limits
- Google sign-in works by making tabs look like Firefox; rarely, Google may still refuse.
- Meeting notes need an OpenAI or Gemini key for transcription. Watch-along without captions, Show me and push-to-talk use the offline Whisper model (a one-time ≈140 MB download) or such a key.
- Push-to-talk can't hear keys pressed in apps running as administrator, and while Ghost-Prime is speaking the call's voice detection is less sensitive (no echo cancellation for the Windows voice).
- The natural voice needs a one-time download; until then, or on slow PCs, the Windows voice speaks.
- The lock is an app lock, not encryption. A forgotten password can't be recovered: delete the lock file it names.
- Some tests are flaky on a busy PC (`e2e`, `e2e:extras`), and tests that need a real AI account weren't run.

## What to try first
1. Ctrl+K → `settings`. Look through the six sections and pick an accent colour.
2. Ctrl+E → *"Find three free Python courses and put them in a table."* Then Ctrl+K → **Open library**.
3. On a Wikipedia page, hold **Alt+S**: *"show me the most important part"*.
4. On a YouTube lecture, press **Alt+W**, and **Alt+Q** when something is confusing.
5. On YouTube: Ctrl+K → **Boost this site…** → *"hide Shorts"*.
6. In a game tab, press **Ctrl+Alt+G**, then **Ctrl+Alt+H** to ask the sidekick.
7. Open `ghost://permissions` to see what the agent may do by itself, then set a password at `ghost://lock`.
8. In the sidebar, type **grind mode**. Then try *teach a trick: when I say lock in: open Docs, start a 25-minute focus timer, mute YouTube*.

## Test status (2026-10-31, run one at a time on this PC)
| Suites | Result |
|---|---|
| 55 suites: smoke, unit tests, and the e2e tests for features, settings, sidebar, frame, island, habits, market, shadow, rewind, duels, watch-along, ghost buddy, sidekick, lock (with and without Hello), voice… | pass (spaces, boosts, sidekick and lock needed a re-run or a test fix) |
| test:tricks, e2e:everyday (tricks); island, lock, settings, palette, sidebar and smoke re-run after them | pass |
| e2e:ghost-drop (2026-11-01: drops of text, a link, a tab and a file onto the ghost; Shadow's offers on the ghost), e2e:shadow re-run after it | pass |
| e2e:ghost-chat (2026-11-01: the chat beside the ghost, reply + voice + think→nod, the sidebar mirror, Allow in the chat, / commands and /research, Esc, "show me" presented by the ghost); e2e:showme, e2e:features, e2e:voice-input re-run after it | pass (e2e:showme needed a re-run) |
| e2e:ghost-buddy (after the ghost chat) | pass, except the menu check while other work was adding menu rows (Live on the desktop) |
| test:ghost-render, e2e:ghost-render (2026-11-01: schema, streaming parser, layouts, safe expressions, all 36 components headless; a slowly streamed answer shows its first element before the stream ends, a diagram, a chart, 3D parts and a page mark, invalid lines dropped, the legacy fallback, the agent's GRS); e2e:showme, e2e:watchalong, test:screen-overlay, e2e:sidekick, e2e:settings, test:three-vendor and smoke re-run after it | pass |
| e2e:companion-ghosts, e2e:desktop-pet (2026-11-01: looks edited and persisted, @Sam → its ghost beside the buddy thinks, celebrates with a bubble and leaves, 4 at once → 3 shown + 1 dot, one window/one canvas; pet window = display bounds and click-through, wanders, sits on a title bar, dances to music, hides for a fullscreen app, back into the browser); e2e:ghost-buddy and e2e:companions re-run after them | pass (e2e:companions needed a re-run) |
| e2e:ghost-builds (2026-11-01: a designed companion's preview card → Create → look, voice, schedule and trigger saved, its ghost says hi; Cancel makes nothing; Edit → the draft on ghost://companions; the offer after 3 alike requests in a week, once (test clock); find + propose the fixture connector → exact command → page prefilled → confirm → Test lists tools; a token in a call refused; a tainted run refused; list_connectors without secrets); e2e:companions, e2e:connectors, test:connectors, e2e:ghost-chat, test:injection re-run after it | pass |
| test:tutor, e2e:tutor (2026-11-01: a Sciences A+B 15-minute exam from a Library note, with bold command terms and marks, the countdown, autosave, invigilator warnings (bubble, voice), indicative bands with real quotes, the Ghost Render visual, the Library item, history and focus-on-weakest; the no-rewrite rule in the prompts; the disclaimer on the page); e2e:ghost-chat re-run after it | pass |
| e2e:newtab-design (2026-11-02: clock and minute rollover via a test clock, both styles, 12/24 h, options persist, scrim over a bright image, reduce motion, add a shortcut, no console errors); smoke, e2e:island, e2e:video-wallpaper, e2e:features re-run after it | pass |
| e2e, e2e:extras | flaky: intermittent failures from Playwright's URL tracking on Windows |
| e2e:agent, e2e:isolation*, e2e:teach-agent | not run (need a real account) |
