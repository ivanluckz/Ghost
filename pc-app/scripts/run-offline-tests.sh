#!/usr/bin/env bash
# Run every OFFLINE test: no internet, no API keys, no Claude login, no microphone. Browser tests use
# Playwright's bundled Chromium, headless, with throwaway profiles. Takes a few minutes.
#
#   scripts/run-offline-tests.sh            all suites
#   scripts/run-offline-tests.sh browser    only suites whose name contains "browser"
#
# Not included (they need something this script must not assume):
#   - the database suites under Electron: npm run smoke:db / smoke:summary / smoke:persistence
#     (or all three with scripts/electron-db-smokes.sh, which also works without a screen)
#   - the live AI checks: smoke-claude-agent*, smoke-gemini-agent, smoke-gemini-browser-vision,
#     smoke-gemini-agent (they spend a little Claude allowance / Gemini quota), and smoke-tools
#     (opens example.com).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1
ONLY="${1:-}"
# GHOST_TEST_SKIP="a b c": suite names to skip (CI skips the three that need a real Chrome).
SKIP=" ${GHOST_TEST_SKIP:-} "
LOGS="$(mktemp -d "${TMPDIR:-/tmp}/ghost-tests-XXXXXX")"
export GHOST_BROWSER_HEADLESS=1 GHOST_BROWSER_CHANNEL= GHOST_BROWSER_BACKEND=playwright DISCORD_BOT_TOKEN=
# Auto-launch tests use a fake Chrome: never let them open the real Ghost-Prime Browser instead.
export GHOST_PRIME_BROWSER_BIN=
E="--import ./scripts/lib/register-electron-stub.mjs"
S="--import ./scripts/lib/register-sdk-stub.mjs"
O="--import ./scripts/lib/register-offline-stubs.mjs"

# name | node flags | script
SUITES=(
  "test-runners||smoke-test-runners.mjs"
  "markdown||smoke-markdown.mjs"
  "window-ui||smoke-window-ui.mjs"
  "friendly-errors||smoke-friendly-errors.mjs"
  "run-cap||smoke-run-cap.mjs"
  "claude-prompt|$E|smoke-claude-prompt.mjs"
  "plan-mode|$S|smoke-plan-mode.mjs"
  "confirm-gate|$O|smoke-confirm-gate.mjs"
  "outside|$O|smoke-outside.mjs"
  "watched||smoke-watched.mjs"
  "mcp-public|$O|smoke-mcp-public.mjs"
  "claude-retry|$S|smoke-claude-retry.mjs"
  "claude-stop|$S|smoke-claude-stop.mjs"
  "internet|$E|smoke-internet.mjs"
  "gemini-loop|$O|smoke-gemini-loop.mjs"
  "brain-router|$E|smoke-brain-router.mjs"
  "azure|$O|smoke-azure.mjs"
  "run-slot|$E|smoke-run-slot.mjs"
  "env-bool|$E|smoke-env-bool.mjs"
  "attachment-cap||smoke-attachment-cap.mjs"
  "proactive||smoke-proactive.mjs"
  "reminders|$O|smoke-reminders.mjs"
  "timed-actions|$O|smoke-timed-actions.mjs"
  "voice|$E|smoke-voice.mjs"
  "live-voice|$E|smoke-live-voice.mjs"
  "gemini-ladder|$O|smoke-gemini-ladder.mjs"
  "voice-gemini|$O|smoke-voice-gemini.mjs"
  "voice-azure|$O|smoke-voice-azure.mjs"
  "provider-models|$O|smoke-provider-models.mjs"
  "browser-native-open|$O|smoke-browser-native-open.mjs"
  "web-search||smoke-web-search.mjs"
  "terminal|$E|smoke-terminal.mjs"
  "terminal-output|$E|smoke-terminal-output.mjs"
  "terminal-win|$E|smoke-terminal-win.mjs"
  "file-search|$E|smoke-file-search.mjs"
  "windows-tools|$O|smoke-windows-tools.mjs"
  "win32-paths|$O|smoke-win32-paths.mjs"
  "ozone||smoke-ozone.mjs"
  "clipboard|$O|smoke-clipboard.mjs"
  "shell-rc||smoke-shell-rc.mjs"
  "file-undo|$E|smoke-file-undo.mjs"
  "site-policy|$E|smoke-site-policy.mjs"
  "site-gaps|$O|smoke-site-gaps.mjs"
  "browser-control||smoke-browser-control.mjs"
  "browser-click||smoke-browser-click.mjs"
  "browser-backend|$E|smoke-browser-backend.mjs"
  "browser-fallback|$E|smoke-browser-fallback.mjs"
  "browser-refs|$E|smoke-browser-refs.mjs"
  "browser-crash|$E|smoke-browser-crash.mjs"
  "browser-download|$E|smoke-browser-download.mjs"
  "browser-launch-error|$E|smoke-browser-launch-error.mjs"
  "phone-tools|$E|smoke-phone-tools.mjs"
  "extension-e2e|$E|smoke-extension-e2e.mjs"
  "bridge||smoke-bridge.mjs"
  "bridge-health|$E|smoke-bridge-health.mjs"
  "bridge-token|$E|smoke-bridge-token.mjs"
  "epipe-guard||smoke-epipe-guard.mjs"
  "phone-control||smoke-phone-control.mjs"
  "locked-line||smoke-locked-line.mjs"
  "bridge-e2e||bridge-smoke.mjs"
  "browser-link|$E|smoke-browser-link.mjs"
  "default-browser|$E|smoke-default-browser.mjs"
  "claude-models|$S|smoke-claude-models.mjs"
)

suites=0
bad=0
checks=0
skipped=0
skip() {
  skipped=$((skipped + 1))
  printf '  [SKIP] %-18s %s\n' "$name" "$1"
}
for row in "${SUITES[@]}"; do
  IFS='|' read -r name flags file <<<"$row"
  [ -n "$ONLY" ] && [[ "$name" != *"$ONLY"* ]] && continue
  [[ "$SKIP" == *" $name "* ]] && skip 'named in GHOST_TEST_SKIP' && continue
  profile="$(mktemp -d "$LOGS/profile-XXXX")"
  # shellcheck disable=SC2086
  GHOST_BROWSER_PROFILE="$profile" timeout 600 node $flags "scripts/$file" >"$LOGS/$name.log" 2>&1
  code=$?
  # A suite that can't run here prints "SKIP: why" and ends with 0. It checked nothing, so it isn't counted as OK.
  why="$(grep -am1 '^SKIP: ' "$LOGS/$name.log" | tr -d '\r')"
  [ "$code" -eq 0 ] && [ -n "$why" ] && skip "${why#SKIP: }" && continue
  # Suites report "N passed", "…: N checks passed", or one "✓ / ok / PASS" line per check.
  n="$(grep -aoE '(^|: )[0-9]+ (checks )?passed' "$LOGS/$name.log" | tail -1 | grep -oE '[0-9]+')"
  [ -z "$n" ] && n="$(grep -acE '^(✓|ok |PASS )' "$LOGS/$name.log")"
  suites=$((suites + 1))
  checks=$((checks + ${n:-0}))
  if [ "$code" -eq 0 ]; then
    printf '  [ OK ] %-18s %s checks\n' "$name" "${n:-?}"
  else
    bad=$((bad + 1))
    printf '  [FAIL] %-18s exit %s — last lines:\n' "$name" "$code"
    grep -avE 'ExperimentalWarning|MODULE_TYPELESS|Reparsing|type": "module|trace-warnings|punycode|trace-deprecation' "$LOGS/$name.log" | tail -8 | sed 's/^/           /'
  fi
done
echo
echo "$suites suites, $checks checks, $bad failed, $skipped skipped. Logs: $LOGS"
[ "$bad" -eq 0 ]
