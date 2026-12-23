#!/usr/bin/env bash
# The three database suites (smoke-db, smoke-summary, smoke-persistence) in one go, under the real
# Electron with the real better-sqlite3. Also works where there is no screen (a cloud container, CI):
# it then makes one with xvfb-run. Everything happens on copies in a scratch folder, so the tracked
# scripts/_db_bundle.cjs stays as it is.
# One at a time, on a machine with a screen: npm run smoke:db / smoke:summary / smoke:persistence
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ELECTRON="$ROOT/node_modules/electron/dist/electron"
W=$(mktemp -d "${TMPDIR:-/tmp}/ghost-edb-XXXXXX")
trap 'rm -rf "$W"' EXIT
(cd "$ROOT" && npx esbuild src/main/memory/db.js --bundle --platform=node --format=cjs --external:better-sqlite3 --external:electron --outfile="$W/_db_bundle.cjs" --log-level=warning)
cp "$ROOT"/scripts/smoke-{db,summary,persistence}.cjs "$W/"
ln -s "$ROOT/node_modules" "$ROOT/migrations" "$W/"
RUN=()
[ -z "${DISPLAY:-}" ] && command -v xvfb-run >/dev/null && RUN=(xvfb-run -a)
fail=0
for t in smoke-db smoke-summary smoke-persistence; do
  out=$(cd "$W" && "${RUN[@]}" "$ELECTRON" --no-sandbox --ozone-platform=x11 "$t.cjs" 2>&1 | grep -vE 'bus\.cc|dbus|Fontconfig|GLib|libva|viz_main|gpu_' || true)
  if grep -q SMOKE_OK <<<"$out"; then echo "✓ $t ($(grep -c '^ok ' <<<"$out" || true) ok lines)"; else echo "✗ $t"; echo "$out" | tail -20; fail=1; fi
done
exit $fail
