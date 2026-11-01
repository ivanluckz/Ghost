// Starter-feed items for a gamer: deal and patch-notes companions (read-only, never buy or post),
// research skills, tracker apps and declutter boosts for Twitch, YouTube, Steam and Reddit.
import { appHtml } from "./build-app.js";

export const GAMES = [
  // ---------- Companions ----------
  { type: "companion", id: "free-games-finn", version: "1.0.0", tags: ["gaming", "deals", "free-games", "steam", "epic"],
    description: "Freebie Finn checks the public Steam, Epic Games Store and GOG pages for this week's free games and big sales on your wishlist, and tells you what's worth claiming. He never buys or claims anything for you. Give him a weekly schedule on ghost://companions.",
    item: { name: "Freebie Finn", emoji: "🎁", color: "#46a758", role: "Free games and sales on Steam, Epic and GOG (never buys)", sites: ["store.steampowered.com", "store.epicgames.com", "gog.com"], skills: [],
      instructions: `Check the public store pages for free games and deals: the Epic Games Store free games section (store.epicgames.com, "Free Games"), Steam's specials and free-to-keep promotions (store.steampowered.com/specials), and GOG's giveaways and sales (gog.com). If I've told you my wishlist or favourite genres (see your notes), check those games' store pages for discounts.
Report: free-to-keep games right now and until when; upcoming free games if shown; my wishlist games on sale with the price, discount, historical context if the page shows it, and when the sale ends; and up to three other notable deals in genres I like. Say if a "free" offer is only a free weekend or needs a subscription. Keep it short. Only look: I do any claiming or buying myself, so stop at the store page and hand me the link.`,
      task: "What games are free or on a big sale this week on Steam, Epic and GOG?" } },
  { type: "companion", id: "creator-schedule-tracker", version: "1.0.0", tags: ["gaming", "twitch", "youtube", "streams", "schedule"],
    description: "Stream Sky keeps track of your favourite Twitch streamers and YouTube creators: who's live now, upcoming scheduled streams and premieres, and new uploads since you last checked.",
    item: { name: "Stream Sky", emoji: "📺", color: "#8e4ec6", role: "Twitch / YouTube creator schedule tracker", sites: ["twitch.tv", "youtube.com"], skills: [],
      instructions: `Keep track of the creators I follow (the list is in your notes; if empty, ask me who and keep it with REMEMBER lines). For Twitch, open each channel's page and its Schedule tab; for YouTube, open the channel's Videos and Live tabs (and upcoming premieres).
Tell me: who is live right now (with the game or title), scheduled streams and premieres in the next 7 days with day and time in my local time zone, and new videos since the last check (title, length, one-line summary from the title and description). Keep it to a short list, most relevant first. Only read pages: follows, subscriptions, chat and notification settings stay untouched.`,
      task: "Who's live now, and what streams and videos are coming up from my creators?" } },
  { type: "companion", id: "discord-digest", version: "1.0.0", tags: ["gaming", "discord", "digest", "messages"],
    description: "Digest Dot catches you up on your Discord servers in the browser: mentions first, then the busiest channels and any events, game nights or announcements. Pairs with message capture. Read-only: it suggests replies, you send them.",
    item: { name: "Digest Dot", emoji: "💬", color: "#12a594", role: "Discord server digest (read-only, suggests replies)", sites: ["discord.com"], skills: [],
      instructions: `Open Discord in the browser and catch me up since I was last there: my mentions and replies to me first, then announcements and events (game nights, tournaments, giveaways with their dates and times), then a short summary of the busiest channels in the servers I care about (from your notes, or ask me). Use messages I've captured too if they're available.
For each item: server and channel, who, what happened in a line, and whether I need to do anything. If something needs a reply, write a suggested reply in the chat for me to send myself. Leave Discord as it is: you only read, so reactions, messages and joins are up to me.`,
      task: "Catch me up on my Discord servers: mentions, events and what I missed." } },
  { type: "companion", id: "esports-reminder", version: "1.0.0", tags: ["gaming", "esports", "schedule", "reminders"],
    description: "Esports Ezio checks the public schedules for the teams and leagues you follow (e.g. LoL, Valorant, CS2, Rocket League) and lists upcoming matches in your time zone, results since last time, and where to watch.",
    item: { name: "Esports Ezio", emoji: "🏆", color: "#f76b15", role: "Esports match schedule and reminders", sites: ["lolesports.com", "valorantesports.com", "liquipedia.net", "hltv.org", "twitch.tv", "youtube.com"], skills: [],
      instructions: `Track the esports teams, players and leagues I follow (in your notes; if empty, ask me and keep the list with REMEMBER lines). Check official league schedule pages and Liquipedia (or HLTV for CS2) for upcoming matches.
Give me: matches in the next 7 days (teams, event, stage, format like Bo3, day and time in my local time zone, and the official stream link), results since the last check (score, one line on what happened, no spoilers if I've asked you to hide them), and anything big coming up (playoffs, roster changes). If I want reminders, offer to set a page watcher or a reminder before each match. Read schedules only; tickets and purchases are my call.`,
      task: "When do my teams play next, and how did their last matches go?" } },

  // ---------- Skills ----------
  { type: "skill", id: "patch-notes-summary", version: "1.0.0", tags: ["gaming", "patch-notes", "summary"],
    description: "Summarises the patch notes in your tab into what matters for how you play: buffs, nerfs, new content, bug fixes and meta changes, with a 'what this means for me' section.",
    item: { name: "Summarise these patch notes", description: "The patch notes in your tab, boiled down to what matters.", params: [],
      steps: [
        "Read the patch notes page in the current tab with get_text (all sections, including collapsed ones if you can expand them).",
        "Summarise in this order: the headline changes in three bullets; new content (maps, characters, modes, items); buffs; nerfs; system or balance changes; notable bug fixes; anything removed.",
        "Use short bullets with the actual numbers where given (e.g. 'damage 40 → 35').",
        "Add 'What this means': which characters, weapons or strategies probably got stronger or weaker, clearly marked as your read of the changes.",
        "If the user has told you their main character, class or loadout, call out every change that affects it first.",
      ] } },
  { type: "skill", id: "build-loadout-research", version: "1.0.0", tags: ["gaming", "builds", "loadout", "guides"],
    description: "Researches the current best builds or loadouts for a game and character/weapon from several recent sources (guides, patch-aware tier lists, community posts), compares them and explains the why.",
    item: { name: "Research a build or loadout", description: "Current builds or loadouts from several recent sources, compared.",
      params: [{ name: "game", question: "Which game?", example: "Elden Ring" }, { name: "target", question: "Which character, class, weapon or playstyle?", example: "Strength build with a greatsword, around level 100" }],
      steps: [
        "Find out the current patch or season of {{game}} from its official site or patch notes.",
        "Search for builds or loadouts for {{target}} in {{game}}. Prefer guides updated for the current patch: reputable guide sites, wikis, and highly upvoted community posts. Check the date on each.",
        "Read at least three sources and compare: core items, stats, skills or attachments; how they play; strengths and weaknesses; and how hard they are to put together.",
        "Give one recommended build with the reasons, one alternative, and what to change for beginners. List the sources with their dates.",
        "Point out anything that a recent patch changed and the sources may not include yet.",
      ] } },
  { type: "skill", id: "is-this-game-worth-it", version: "1.0.0", tags: ["gaming", "reviews", "steam", "buying-advice"],
    description: "A review digest for the game in your tab: critic and player scores, recent vs all-time Steam reviews, what people love and hate, performance on your platform, length, price history if shown, and a clear verdict. Never buys.",
    item: { name: "Is this game worth it?", description: "A digest of reviews and a verdict on the game in your tab.", params: [],
      steps: [
        "Read the store page in the current tab (Steam, Epic, GOG, PlayStation or Xbox store): title, price, release date, tags, and on Steam the recent and all-time review summaries.",
        "Search for the game's critic reviews (aggregate score and two or three reputable reviews) and player opinions (Steam reviews, Reddit threads), including any big recent update.",
        "Summarise: what players love, what they complain about (bugs, performance, monetisation, length), how long it takes to finish (main story and completionist if available), and whether it runs well on PC or the user's platform.",
        "Give a verdict: buy now, wait for a sale, or skip, with one sentence of reasons, and say who it's for.",
        "Leave buying to the user: never add to cart, wishlist or purchase.",
      ] } },
  { type: "skill", id: "weekly-free-games", version: "1.0.0", tags: ["gaming", "free-games", "deals", "epic", "steam"],
    description: "Checks the Epic Games Store, Steam and GOG for games that are free to keep right now (and until when), plus free weekends, in one short list.",
    item: { name: "Find this week's free games", description: "Free-to-keep games on Epic, Steam and GOG right now.", params: [],
      steps: [
        "Open the Epic Games Store free games page (store.epicgames.com/free-games) and note the free-to-keep games now and the upcoming ones, with the end dates.",
        "Open Steam's specials page (store.steampowered.com/specials) and look for free-to-keep promotions and free weekends.",
        "Open GOG (gog.com) and look for any giveaway or free-to-keep promotion on the home page.",
        "Make one list: game, store, free until, free-to-keep or free weekend only, and a one-line description with its review score if shown.",
        "Just give the links: claiming is up to the user.",
      ] } },

  // ---------- Apps ----------
  { type: "app", id: "game-backlog", version: "1.0.0", tags: ["gaming", "backlog", "tracker"],
    description: "Track your games as Playing, Backlog, Wishlist, Finished or Dropped with platform, hours, rating and notes; sort and search, stats at the top, and a 🎲 button that picks what to play tonight.",
    item: { name: "Game Backlog", description: "Track playing, backlog, finished and wishlist games.", html: appHtml("game-backlog.html") } },
  { type: "app", id: "kd-tracker", version: "1.0.0", tags: ["gaming", "stats", "fps", "tracker"],
    description: "Log matches per game (kills, deaths, assists, result, mode) and see K/D overall and last 10, KDA, win rate, kills per match and a trend chart of your last 30 matches.",
    item: { name: "K/D Tracker", description: "Match stats, K/D, KDA, win rate and trend.", html: appHtml("kd-tracker.html") } },
  { type: "app", id: "gaming-session-timer", version: "1.0.0", tags: ["gaming", "timer", "breaks", "wellbeing"],
    description: "Time your gaming sessions with a break reminder every N minutes, an optional 20-20-20 eye-rest reminder, a daily limit you choose, today's total and the last 7 days.",
    item: { name: "Gaming Session Timer", description: "Session timer with break reminders and a daily limit.", html: appHtml("session-timer.html") } },
  { type: "app", id: "crosshair-settings-notes", version: "1.0.0", tags: ["gaming", "settings", "crosshair", "fps"],
    description: "A profile per game for DPI, sensitivity and eDPI, FOV, resolution, refresh rate, keybinds, graphics notes and your crosshair code, with a live crosshair preview (length, gap, thickness, dot, outline, colour).",
    item: { name: "Crosshair & Settings", description: "Per-game settings, keybinds and crosshair preview.", html: appHtml("crosshair-notes.html") } },
  { type: "app", id: "bracket-maker", version: "1.0.0", tags: ["gaming", "tournament", "bracket", "esports"],
    description: "Single-elimination brackets for 2-64 players with proper seeding and automatic byes; click names to advance winners, results downstream fix themselves if you change a pick, and copy the results as text.",
    item: { name: "Bracket Maker", description: "Single-elimination tournament brackets.", html: appHtml("bracket-maker.html") } },

  // ---------- Boosts ----------
  { type: "boost", id: "twitch-clean-theater", version: "1.0.0", tags: ["gaming", "twitch", "streams", "focus"],
    description: "A cleaner Twitch: hides the recommended channels sidebar, the 'stories' and promo rows, Bits and gift-sub prompts, chat badges clutter and the leaderboard above chat, so it's the stream and the messages. CSS only.",
    item: { name: "Twitch clean view", host: "twitch.tv", js: "",
      css: `.side-nav, [data-a-target="side-nav-bar"], [data-a-target="side-nav-bar-collapsed"],
.channel-leaderboard, [data-test-selector="channel-leaderboard-container"], .community-highlight-stack__card--wide, [data-test-selector="community-highlight-stack"],
[data-a-target="bits-button"], [data-a-target="top-nav-get-bits-button"], [data-a-target="gift-button"], .stories-shelf, [data-a-target="stories-shelf"],
.chat-line__message img.chat-badge:not([alt*="Moderator"]):not([alt*="Broadcaster"]):not([alt*="VIP"]) { display: none !important; }
.chat-line__message { font-size: 14px !important; line-height: 1.5 !important; padding-block: 3px !important; }` } },
  { type: "boost", id: "youtube-gaming-clean", version: "1.0.0", tags: ["gaming", "youtube", "focus", "video"],
    description: "YouTube for gaming videos without the noise: hides Shorts, merch, ticket and donation shelves, product cards, 'breaking news' and Premium promos; keeps recommendations so you can binge guides. CSS only.",
    item: { name: "YouTube gaming clean", host: "youtube.com", js: "",
      css: `ytd-reel-shelf-renderer, ytd-rich-shelf-renderer[is-shorts], ytd-merch-shelf-renderer, ytd-ticket-shelf-renderer,
ytd-statement-banner-renderer, ytd-mealbar-promo-renderer, ytd-banner-promo-renderer, ytd-primetime-promo-renderer,
ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts]), ytd-guide-entry-renderer:has(a[title="Shorts"]),
ytd-mini-guide-entry-renderer[aria-label="Shorts"], ytd-video-renderer:has(a[href^="/shorts/"]),
ytd-product-details-renderer, ytd-donation-shelf-renderer { display: none !important; }` } },
  { type: "boost", id: "steam-store-declutter", version: "1.0.0", tags: ["gaming", "steam", "store", "layout"],
    description: "A calmer Steam store: hides the takeover banner, 'Recommended by curators', 'Browse by category' carousels and the discovery queue banner on the home page, and widens game pages a little. CSS only.",
    item: { name: "Steam store declutter", host: "store.steampowered.com", js: "",
      css: `.home_page_takeover_ctn, .home_ctn.curators_ctn, .home_ctn.recommended_creators_ctn, .home_ctn.home_category_ctn, .home_ctn.marketingmessage_area, .home_page_body_ctn .discovery_queue_ctn, .home_ctn.tab_container ~ .home_ctn.live_streams_ctn, .home_ctn.under10_ctn, #home_maincap_v7 .home_maincap_marketing { display: none !important; }
.page_content, .game_page_background .page_content { max-width: 1100px !important; }
.highlight_player_item video { filter: saturate(.9); }` } },
  { type: "boost", id: "reddit-clean-reading", version: "1.0.0", tags: ["gaming", "reddit", "reading", "focus"],
    description: "Reddit reading mode: hides the left navigation, the right sidebar of trending communities and ads, promoted posts and the 'get the app' prompts, and centres posts and comments at a readable width. CSS only.",
    item: { name: "Reddit clean reading", host: "reddit.com", js: "",
      css: `#left-sidebar-container, reddit-sidebar-nav, #right-sidebar-container, [slot="right-sidebar"], shreddit-ad-post, shreddit-comments-page-ad, [data-testid="xpromo-nsfw-blocking-modal"], xpromo-app-selector, .promotedlink, faceplate-tracker[noun="app_selector"] { display: none !important; }
.main-container, main.main { max-width: 820px !important; margin: 0 auto !important; }
shreddit-post [slot="text-body"], shreddit-comment p { font-size: 16px !important; line-height: 1.65 !important; }` } },
];
