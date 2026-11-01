// Agentic starter apps (electron/app-agent.js): mini apps that use ghostApp.ai, ghostApp.agent and
// app schedules. Each declares its capabilities in a <meta name="ghost-capabilities"> manifest and
// asks the user on first run; the ones that run the agent are rated Caution by the market check.
import { appHtml } from "./build-app.js";

export const AGENTIC_APPS = [
  { type: "app", id: "quiz-me", version: "1.0.0", tags: ["ib-myp", "study", "quiz", "ai", "feedback"],
    description: "Paste your notes or name a topic and the AI quizzes you, then marks your answers with MYP criteria-style feedback: what you showed, the band it looks like, what's missing and one next step. It coaches; it never writes your assessed work. Uses: AI.",
    item: { name: "Quiz Me", description: "AI practice quizzes marked with MYP-style feedback.", html: appHtml("quiz-me.html") } },
  { type: "app", id: "flashcard-factory", version: "1.0.0", tags: ["ib-myp", "study", "flashcards", "ai"],
    description: "Turns pasted notes into question-and-answer flashcards with the AI. Edit them, study them in the app, copy them for Anki or Quizlet, or save a deck to your Library. Uses: AI, Library.",
    item: { name: "Flashcard Factory", description: "AI turns your notes into flashcards.", html: appHtml("flashcard-factory.html") } },
  { type: "app", id: "morning-brief", version: "1.0.0", tags: ["agent", "schedule", "weather", "news", "school"],
    description: "Every school morning the agent reads BBC Weather for your town, the top BBC headlines and (optionally) your ManageBac, Toddle or Google Calendar page, and the app shows one tidy brief. Reads only. Uses: agent (BBC, ManageBac, Toddle, Google Calendar), schedules, notifications, Library.",
    item: { name: "Morning Brief", description: "Weather, headlines and your school calendar, every morning.", html: appHtml("morning-brief.html") } },
  { type: "app", id: "price-watch", version: "1.0.0", tags: ["agent", "schedule", "shopping", "prices"],
    description: "Watch product pages on Amazon, eBay, Argos, Currys, Steam and more with a target price. The agent checks them daily in the background, the app keeps the price history, and you get a pop-up on a drop. It never adds to a basket or buys. Uses: agent (listed shops only), schedules, notifications.",
    item: { name: "Price Watch", description: "Daily price checks with drop alerts; never buys.", html: appHtml("price-watch.html") } },
  { type: "app", id: "free-games-radar", version: "1.0.0", tags: ["gaming", "agent", "schedule", "free-games", "deals"],
    description: "Finds games that are free to keep right now on the Epic Games Store, Steam (100% off) and GOG, checks once a day and tells you about new ones. Claiming stays your click. Uses: agent (Epic, Steam, GOG), schedules, notifications.",
    item: { name: "Free Games Radar", description: "Daily check for free-to-keep games on Epic, Steam and GOG.", html: appHtml("free-games-radar.html") } },
  { type: "app", id: "repo-pulse", version: "1.0.0", tags: ["coding", "github", "agent", "ai"],
    description: "Add GitHub repositories and the agent reads their newest open issues and pull requests; new ones are marked, and the AI writes a short 'look at these first'. Read-only: it never comments, reviews or merges. Uses: agent (github.com), AI, Library.",
    item: { name: "Repo Pulse", description: "New issues and PRs of a GitHub repo, summarised.", html: appHtml("repo-pulse.html") } },
];
