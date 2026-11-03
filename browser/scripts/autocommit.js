// Runs after `npm run build` (npm's postbuild hook): commits everything that
// changed and pushes it to GitHub. Never fails the build; it only warns.
import { execFileSync } from "node:child_process";

// Opt-in: committing and pushing on every build surprised people. Set GP_AUTOPUSH=1 to enable.
if (process.env.GP_AUTOPUSH !== "1") {
  console.log("[autocommit] skipped (set GP_AUTOPUSH=1 to commit and push after a build)");
  process.exit(0);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

try {
  git("rev-parse", "--is-inside-work-tree");
} catch {
  console.warn("[autocommit] not a git repository; skipping");
  process.exit(0);
}

try {
  git("add", "-A");
  const changed = git("diff", "--cached", "--name-only").split("\n").filter(Boolean);
  if (changed.length === 0) {
    console.log("[autocommit] nothing changed since the last build");
  } else {
    const stamp = new Date().toISOString().replace("T", " ").slice(0, 16);
    // ":./" is relative to this folder: the repo root is the Ghost monorepo, one level up.
    const { version } = JSON.parse(git("show", ":./package.json"));
    git("commit", "-m", `build: v${version} at ${stamp} UTC`, "-m", `Changed:\n${changed.map((f) => `- ${f}`).join("\n")}`);
    console.log(`[autocommit] committed ${changed.length} file(s)`);
  }

  if (git("remote").split("\n").includes("origin")) {
    const branch = git("rev-parse", "--abbrev-ref", "HEAD");
    git("push", "-u", "origin", branch);
    console.log(`[autocommit] pushed ${branch} to origin`);
  } else {
    console.warn("[autocommit] no 'origin' remote; not pushing (see README: GitHub auto-commit)");
  }
} catch (err) {
  console.warn(`[autocommit] ${err.stderr?.toString().trim() || err.message}`);
}
