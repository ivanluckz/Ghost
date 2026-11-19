#!/usr/bin/env bash
# Runs browser e2e suites one after another under a virtual display, each with a throwaway profile,
# offline and without the intro (the rules in the repo's CLAUDE.md). Prints one line per suite.
#   scripts/run-e2e.sh e2e-palette e2e-boosts      (names are files in test/, without .js)
#   OUT=/tmp/e2e.txt scripts/run-e2e.sh ...        also write the lines (and DONE at the end) to a file
# A suite that hangs is stopped after 170 s (GP_E2E_TIMEOUT to change it). It runs on a virtual X11 display,
# never the real screen (GP_E2E_VISIBLE=1 shows it), with software WebGL (GP_SOFTWARE_GL). Logs: $OUT.<suite>.log when OUT is set, else /tmp/gp-e2e-<suite>.log.
cd "$(dirname "$0")/.." || exit 1
out="${OUT:-}"
failed=0
[ -n "$out" ] && : > "$out"
for s in "$@"; do
  d=$(mktemp -d); start=$(date +%s)
  log="${out:+$out.$s.log}"; log="${log:-/tmp/gp-e2e-$s.log}"
  # On the virtual display only: in a Wayland session Electron would otherwise open on the real screen
  # (where clicks land on the test and covered windows count as hidden). GP_E2E_VISIBLE=1 to watch it.
  if [ -n "${GP_E2E_VISIBLE:-}" ]; then
    GP_USER_DATA=$d GP_OFFLINE=1 GP_NO_INTRO=1 timeout "${GP_E2E_TIMEOUT:-170}" xvfb-run -a node "test/$s.js" > "$log" 2>&1
  else
    env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 ELECTRON_OZONE_PLATFORM_HINT=x11 GP_SOFTWARE_GL=1 \
      GP_USER_DATA=$d GP_OFFLINE=1 GP_NO_INTRO=1 timeout "${GP_E2E_TIMEOUT:-170}" xvfb-run -a node "test/$s.js" > "$log" 2>&1
  fi
  rc=$?
  [ "$rc" -ne 0 ] && failed=1
  line="$s rc=$rc $(( $(date +%s)-start ))s $(grep -cE '^(PASS|✓)' "$log") pass $(grep -cE '^(FAIL|✗)' "$log") fail"
  echo "$line"; [ -n "$out" ] && echo "$line" >> "$out"
  rm -rf "$d"
done
[ -n "$out" ] && echo DONE >> "$out"
exit "$failed" # 1 when any suite failed or timed out (every line is printed first)
