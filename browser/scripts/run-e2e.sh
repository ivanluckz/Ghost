#!/usr/bin/env bash
# Runs browser e2e suites one after another under a virtual display, each with a throwaway profile,
# offline and without the intro (the rules in the repo's CLAUDE.md). Prints one line per suite.
#   scripts/run-e2e.sh e2e-palette e2e-boosts      (names are files in test/, without .js)
#   OUT=/tmp/e2e.txt scripts/run-e2e.sh ...        also write the lines (and DONE at the end) to a file
# A suite that hangs is stopped after 170 s. Logs: $OUT.<suite>.log when OUT is set, else /tmp/gp-e2e-<suite>.log.
cd "$(dirname "$0")/.." || exit 1
out="${OUT:-}"
[ -n "$out" ] && : > "$out"
for s in "$@"; do
  d=$(mktemp -d); start=$(date +%s)
  log="${out:+$out.$s.log}"; log="${log:-/tmp/gp-e2e-$s.log}"
  GP_USER_DATA=$d GP_OFFLINE=1 GP_NO_INTRO=1 timeout 170 xvfb-run -a node "test/$s.js" > "$log" 2>&1
  rc=$?
  line="$s rc=$rc $(( $(date +%s)-start ))s $(grep -cE '^(PASS|✓)' "$log") pass $(grep -cE '^(FAIL|✗)' "$log") fail"
  echo "$line"; [ -n "$out" ] && echo "$line" >> "$out"
  rm -rf "$d"
done
[ -n "$out" ] && echo DONE >> "$out"
exit 0
