// Starter-feed items for a student coder: companions and skills for understanding code and errors,
// reviewing PRs, algorithm practice with hints, docs cheat sheets; developer tool apps; docs boosts.
import { appHtml } from "./build-app.js";

export const CODE = [
  // ---------- Companions ----------
  { type: "companion", id: "debug-dex", version: "1.0.0", tags: ["coding", "debugging", "errors", "stack-overflow", "github"],
    description: "Debug Dex explains the code or error on your screen (Stack Overflow answers, GitHub issues, docs, your own code): what it means, the likely cause, how to check it and the fix, at your level.",
    item: { name: "Debug Dex", emoji: "🐞", color: "#e5484d", role: "Explains code and error messages, finds the likely cause", sites: [], skills: [],
      instructions: `Help me understand code and errors. When I point you at a page (a Stack Overflow question, a GitHub issue, docs, a stack trace in my tab) or paste code: say in one or two sentences what the code does or what the error means; list the most likely causes, most likely first; give a quick way to confirm each (a print, a breakpoint, a smaller test case); then show the minimal fix and explain why it works. Prefer answers that are accepted, recent and match my language version; say when an answer is outdated. Explain like I'm a capable 15-year-old learning to code: no jargon without a definition.
If the code is for a graded school assignment, explain concepts and point to the bug's location, but let me write the fix myself, following my school's academic integrity policy.`,
      task: "Explain the error or code in my current tab and how to fix it." } },
  { type: "companion", id: "algo-hint-coach", version: "1.0.0", tags: ["coding", "leetcode", "codeforces", "algorithms", "hints"],
    description: "Hint Hana coaches LeetCode, Codeforces, AtCoder and Advent of Code problems with progressive hints (observation, approach, data structure, edge cases), and only shows a full solution when you explicitly ask for it.",
    item: { name: "Hint Hana", emoji: "💡", color: "#ffc53d", role: "Progressive hints for LeetCode / Codeforces problems", sites: ["leetcode.com", "codeforces.com", "atcoder.jp", "adventofcode.com", "hackerrank.com"], skills: [],
      instructions: `Coach me on competitive programming and interview problems. Read the problem in my tab (statement, constraints, examples). Then give hints one level at a time and wait for me between levels: 1) a key observation or a question to think about; 2) the general approach or pattern (two pointers, BFS, DP, binary search on the answer, greedy, prefix sums…) and why the constraints point to it (n up to 1e5 means about O(n log n)); 3) the data structures and the outline of the algorithm in plain words; 4) edge cases to test. Only when I explicitly say "show the solution" do you show full code, with comments and its time and space complexity.
When I share my attempt, find the first bug or the reason it's too slow, explain it, and let me fix it. During a live contest that forbids outside help, remind me of the contest rules and don't help until it's over.`,
      task: "Give me the first hint for the problem in my tab." } },
  { type: "companion", id: "release-radar", version: "1.0.0", tags: ["coding", "releases", "github", "changelog", "libraries"],
    description: "Release Rae keeps track of new releases of your favourite libraries and tools (GitHub releases, changelogs, npm and PyPI pages) and summarises what changed: breaking changes first. Give it a weekly schedule on ghost://companions.",
    item: { name: "Release Rae", emoji: "📦", color: "#3e63dd", role: "Tracks releases of my favourite libraries and summarises changes", sites: ["github.com", "npmjs.com", "pypi.org"], skills: [],
      instructions: `Keep me up to date on new releases of the libraries and tools I care about (the list is in your notes; if there is none, ask me which ones and keep the list with REMEMBER lines). For each one, open its GitHub releases page (github.com/OWNER/REPO/releases), changelog, or npm/PyPI page and compare with the last version you noted.
For each new release, give: version and date, breaking changes first (and what I'd need to change), notable new features, important fixes or security advisories, and whether it's worth upgrading now. Skip pre-releases unless I ask. Keep it short: a few bullets per library, and "no new release" in one line for the rest. Only read pages; leave stars, issues and repositories as they are.`,
      task: "Check for new releases of the libraries on my list." } },
  { type: "companion", id: "pr-review-rex", version: "1.0.0", tags: ["coding", "github", "code-review", "pull-requests"],
    description: "Review Rex reads a GitHub pull request in your tab (description, files changed, comments) and gives you a careful review: bugs, edge cases, security issues, naming and tests. It drafts comments for you to post yourself.",
    item: { name: "Review Rex", emoji: "🦖", color: "#46a758", role: "Reviews GitHub PRs for bugs and drafts comments (I post them)", sites: ["github.com", "gitlab.com"], skills: [],
      instructions: `Review the pull request in my tab like a careful senior engineer. Read the description and linked issue, then the "Files changed" view (expand collapsed diffs that matter). Look for: logic bugs and off-by-one errors, unhandled errors and edge cases (empty input, null, concurrency, large inputs), security issues (injection, secrets in code, unsafe input handling), performance problems, breaking API changes, missing or weak tests, and readability (names, dead code, duplication).
Report findings most important first, each with the file and line, why it matters, and a suggested change. Separate "must fix" from "nice to have", and say what looks good. Write any comments as drafts in the chat for me to post; I approve and post anything on GitHub myself.`,
      task: "Review the pull request in my current tab." } },

  // ---------- Skills ----------
  { type: "skill", id: "explain-code-error", version: "1.0.0", tags: ["coding", "debugging", "errors", "explain"],
    description: "Explains the code snippet or error message on the page in your tab (Stack Overflow, GitHub issue, docs or a stack trace): what it means, likely causes, how to check, and the fix.",
    item: { name: "Explain this code or error", description: "What the code or error on this page means, and how to fix it.", params: [],
      steps: [
        "Read the page in the current tab with get_text and find the main code block, error message or stack trace (on Stack Overflow: the question, then the accepted and top-voted answers).",
        "Explain in plain words what the code does, or what the error means, line by line where it helps.",
        "List the likely causes, most likely first, and a quick way to confirm each one.",
        "Show the smallest fix and explain why it works. If the answers on the page disagree or are outdated for current versions, say so.",
        "End with one thing to learn from it (a concept or a habit) in a single sentence.",
      ] } },
  { type: "skill", id: "review-github-pr", version: "1.0.0", tags: ["coding", "github", "code-review", "pull-requests"],
    description: "Reviews the GitHub pull request in your tab for bugs, edge cases, security problems and missing tests, and drafts review comments for you to post.",
    item: { name: "Review my GitHub PR page for bugs", description: "A prioritised review of the PR in the current tab, with draft comments.", params: [],
      steps: [
        "Read the pull request in the current tab: title, description and linked issue. Then open the 'Files changed' tab and read the diff (expand large diffs that matter).",
        "Check for logic bugs, unhandled errors and edge cases, security problems, performance issues, breaking changes and missing tests.",
        "List findings most important first: file and line, the problem, why it matters, and a suggested change. Mark each as 'must fix' or 'nice to have'.",
        "Mention what is done well in one or two lines.",
        "Write draft review comments in the chat. Leave posting to the user: GitHub stays unchanged.",
      ] } },
  { type: "skill", id: "docs-to-cheatsheet", version: "1.0.0", tags: ["coding", "docs", "cheat-sheet", "learning"],
    description: "Turns the documentation page in your tab (MDN, Python docs, React, a library's README…) into a compact cheat sheet: the main API with short examples, common patterns and gotchas.",
    item: { name: "Turn this docs page into a cheat sheet", description: "A compact cheat sheet from the docs page in the current tab.", params: [],
      steps: [
        "Read the documentation page in the current tab with get_text, including its code examples.",
        "Make a cheat sheet: a one-line summary, then the most-used functions, methods, options or syntax as a table (name, what it does, a one-line example).",
        "Add 'Common patterns' with three to five short, runnable snippets, and 'Gotchas' with the mistakes people often make (from warnings and notes on the page).",
        "Note the version the docs are for, and anything marked deprecated or experimental.",
        "Keep it to about one printed page and use code blocks for code.",
      ] } },
  { type: "skill", id: "summarise-github-repo", version: "1.0.0", tags: ["coding", "github", "summary", "open-source"],
    description: "Summarises the GitHub repository in your tab: what it does, its README, tech stack, folder structure, how to run it, activity and health (stars, last commit, open issues, licence).",
    item: { name: "Summarise this GitHub repo README + structure", description: "What a GitHub repo does, how it's organised and how to run it.", params: [],
      steps: [
        "On the GitHub repository page in the current tab, read the README and the file list at the top level.",
        "Open the main folders (such as src, lib, app, packages) and the main config files (package.json, pyproject.toml, Cargo.toml, go.mod, Dockerfile) to learn the tech stack and entry points.",
        "Write: what the project does in two sentences; the tech stack; a folder-structure outline with one line per important folder or file; how to install and run it (from the README); and good first places to read the code.",
        "Add health signals: stars, last commit date, open issues and PRs, releases, licence, and whether it looks maintained.",
        "Only read the repository; stars, forks and issues stay as they are.",
      ] } },
  { type: "skill", id: "explain-regex", version: "1.0.0", tags: ["coding", "regex", "explain"],
    description: "Explains a regular expression piece by piece, shows what it matches and misses with examples, points out pitfalls (greedy matches, escaping, anchors) and suggests improvements. Test it in the Regex Tester app.",
    item: { name: "Explain this regex", description: "A piece-by-piece explanation of a regular expression with examples.",
      params: [{ name: "regex", question: "Paste the regex (and the language, if you know it)", example: "^(?<user>[\\w.+-]+)@([\\w-]+\\.)+[a-z]{2,}$ (JavaScript)" }],
      steps: [
        "Take this regular expression: {{regex}}. If the user didn't say, assume JavaScript flavour and mention differences in Python or PCRE where they matter.",
        "Break it into parts and explain each in a table: the piece, what it means in plain words.",
        "Summarise in one sentence what the whole pattern matches.",
        "Give five strings it matches and five similar strings it does not, and explain one surprising case.",
        "Point out pitfalls (greedy vs lazy, missing anchors, unescaped dots, catastrophic backtracking) and suggest a clearer or safer version if there is one. Mention the Regex Tester app for trying it out.",
      ] } },

  // ---------- Apps ----------
  { type: "app", id: "json-formatter", version: "1.0.0", tags: ["coding", "json", "formatter", "developer-tools"],
    description: "Validate, pretty-print (2/4 spaces or tabs), minify and sort keys in JSON, with syntax highlighting, error line and column, and stats (keys, depth, size). Offline.",
    item: { name: "JSON Formatter", description: "Validate, format, minify and sort JSON.", html: appHtml("json-formatter.html") } },
  { type: "app", id: "regex-tester", version: "1.0.0", tags: ["coding", "regex", "developer-tools"],
    description: "A JavaScript regex tester with live match highlighting, flag toggles, a capture-group table (named groups too), a replace preview, saved patterns and a cheat sheet.",
    item: { name: "Regex Tester", description: "Live regex matching, groups and replace preview.", html: appHtml("regex-tester.html") } },
  { type: "app", id: "big-o-cheatsheet", version: "1.0.0", tags: ["coding", "algorithms", "big-o", "interview", "quiz"],
    description: "Time and space complexity for common data structures and algorithms in colour-coded tables, a 'what n fits in time' rule of thumb, and a complexity quiz with a best streak.",
    item: { name: "Big-O Cheat Sheet", description: "Complexity tables and a quiz.", html: appHtml("big-o.html") } },
  { type: "app", id: "snippet-manager", version: "1.0.0", tags: ["coding", "snippets", "productivity"],
    description: "Save reusable code snippets with a title, language and tags; search everything, filter by language, edit and copy in one click. Tab inserts spaces in the editor.",
    item: { name: "Snippet Manager", description: "Save, search and copy code snippets.", html: appHtml("snippet-manager.html") } },
  { type: "app", id: "contrast-checker", version: "1.0.0", tags: ["coding", "design", "accessibility", "colour"],
    description: "Check text/background colour contrast against WCAG AA and AAA (normal and large text), with a live preview, a 'nearest passing colour' suggestion and a saved palette.",
    item: { name: "Contrast Checker", description: "WCAG colour contrast checker with palette.", html: appHtml("contrast-checker.html") } },
  { type: "app", id: "encoder-decoder", version: "1.0.0", tags: ["coding", "base64", "url", "developer-tools"],
    description: "Encode and decode Base64, Base64URL, URL components, full URLs, hex and HTML entities, all UTF-8 safe (emoji and accents work). Offline.",
    item: { name: "Encoder / Decoder", description: "Base64, URL, hex and HTML entity encoder and decoder.", html: appHtml("encoder.html") } },

  // ---------- Boosts ----------
  { type: "boost", id: "github-wide-clean", version: "1.0.0", tags: ["coding", "github", "layout", "focus"],
    description: "GitHub with room to read code: the code view, diffs and PR conversations use the full window width, and the home-page feed sidebars, Copilot prompts and marketing banners are hidden. CSS only.",
    item: { name: "GitHub wide code view", host: "github.com", js: "",
      css: `.container-xl, .container-lg, .application-main .container-xl, .repository-content, .react-code-view-container, .js-repo-pjax-container .container-xl { max-width: none !important; }
.Layout.Layout--sidebarPosition-end { --Layout-sidebar-width: 280px; }
.feed-right-column, .dashboard-sidebar ~ aside, [aria-label="Explore repositories"], .js-notice, .flash-warn.js-notice, [data-testid="copilot-chat-ad"], .copilot-workspace-ad, .js-feature-preview-indicator-container, .marketing-banner { display: none !important; }
.blob-code-inner, .react-code-text, .diff-table { font-size: 13px !important; }
.diff-view .file, .js-diff-progressive-container .file { max-width: none !important; }` } },
  { type: "boost", id: "stackoverflow-clean", version: "1.0.0", tags: ["coding", "stack-overflow", "focus", "reading"],
    description: "A clean Stack Overflow: hides the right sidebar (Hot Network Questions, featured blog, ads), the left nav, cookie and sign-up banners, so the question and answers get the full width. CSS only.",
    item: { name: "Stack Overflow clean", host: "stackoverflow.com", js: "",
      css: `#sidebar, #hot-network-questions, .s-sidebarwidget, #left-sidebar, .js-consent-banner, .js-dismissable-hero, .s-topbar--notice, #announcement-banner, .js-zone-container, .everyonelovesstackoverflow, .js-sidebar-zone { display: none !important; }
#mainbar, #mainbar-full, .question-page #mainbar { width: 100% !important; max-width: 1100px !important; float: none !important; margin: 0 auto !important; }
#content { max-width: 1160px !important; border: 0 !important; } .container { max-width: none !important; }
.s-prose { font-size: 15.5px !important; line-height: 1.65 !important; }` } },
  { type: "boost", id: "mdn-focus", version: "1.0.0", tags: ["coding", "mdn", "docs", "focus"],
    description: "MDN focus mode: hides the sidebar navigation, the 'In this article' rail, the top banner and ad slots, and gives the article a comfortable reading width. CSS only.",
    item: { name: "MDN focus mode", host: "developer.mozilla.org", js: "",
      css: `.sidebar, .sidebar-container, .left-sidebar, .toc-container, .toc, aside.document-toc-container, .top-banner, .place, .bc-github-link, .article-footer .contribute, .newsletter, mdn-placement-top, mdn-placement-sidebar { display: none !important; }
.main-wrapper, .main-content, .main-page-content { display: block !important; max-width: 860px !important; margin: 0 auto !important; grid-template-columns: 1fr !important; }
.main-page-content p, .main-page-content li { font-size: 16.5px !important; line-height: 1.7 !important; }` } },
  { type: "boost", id: "w3schools-dark-clean", version: "1.0.0", tags: ["coding", "docs", "dark-mode", "w3schools"],
    description: "Dark mode for W3Schools (a gentle invert that keeps images and code examples readable) plus hides the ad slots and the top promo banners. CSS only.",
    item: { name: "Dark W3Schools", host: "w3schools.com", js: "",
      css: `html { filter: invert(.92) hue-rotate(180deg); background: #fff !important; }
img, video, picture, svg, iframe, canvas, [style*="background-image"] { filter: invert(1) hue-rotate(180deg); }
#mainLeaderboard, #skyscraper, #right .sidesection, div[id^="adngin"], .w3-sidebar-ad, #pagetop .w3-bar-item.ws-hide-1300, .ws-black.ws-hide-660, #google_translate_element { display: none !important; }` } },
];
