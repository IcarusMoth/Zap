#!/usr/bin/env bash
# Run from the checkout root after browser/build.py. Keep individual failures
# visible while the remaining suites continue, including on a manual run.
set -euo pipefail
passed=0
failed=0
summary=${GITHUB_STEP_SUMMARY:-/dev/stdout}
printf '## Offline checks\n\n| Suite | Result |\n|---|---|\n' >> "$summary"
run_suite() {
  local name=$1 result
  shift
  if "$@"; then
    result=Passed
    passed=$((passed+1))
  else
    result=Failed
    failed=$((failed+1))
  fi
  printf '| %s | %s |\n' "$name" "$result" >> "$summary"
}
run_suite 'Filter updates and rollback' node browser/tests/filter-updates.mjs
run_suite 'Network repair, preferences and backup' node browser/tests/network.cjs
run_suite 'Site rules and exceptions' node browser/tests/policy.mjs
run_suite 'Picker and reader startup' node browser/tests/picker.mjs
run_suite 'YouTube response filtering' node browser/tests/youtube-response.mjs
run_suite 'YouTube ad playback' node browser/tests/youtube-player.mjs
run_suite 'Sponsor permissions and timestamps' node browser/tests/sponsors.mjs
run_suite 'Media chapter and recovery guards' node browser/tests/media.mjs
run_suite 'Streaming session renewal' node browser/tests/playback-session.mjs
run_suite 'Streaming rule scope' python3 -B browser/tests/streaming-rules.py
run_suite 'Chromium media controls' node browser/tests/media-chromium.cjs
run_suite 'Chromium web protections' node browser/tests/web-protection.cjs
run_suite 'Late ad notices and inline ad placements' node browser/tests/placements.cjs
run_suite 'Chromium toolbar, diagnostics and picker' node browser/tests/settings-chromium.cjs
run_suite 'Chromium player integration' node browser/tests/youtube-chromium.cjs
run_suite 'Chromium reader layouts' node browser/tests/articles-chromium.cjs
run_suite 'Homepage baseline and failure detection' node browser/tests/compatibility/public-smoke.cjs
printf '\n%d passed, %d failed.\n' "$passed" "$failed" >> "$summary"
test "$failed" -eq 0
