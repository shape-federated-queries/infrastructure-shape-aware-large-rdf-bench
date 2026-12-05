#!/usr/bin/env bash
# The counts of the running or last benchmark run (make bench-progress): the (engine, query) pairs done out of all,
# the timeouts and the errors among them, and a rough end time, extrapolated from the pairs done (it ignores that the
# ASK reach of every experiment also takes time).
#   bench_counts.sh <bench.env>
set -uo pipefail
# shellcheck disable=SC1090
source "$1"
out=$RESULTS/$STAMP
count() { tr ',' '\n' <<< "$1" | grep -c .; }

if [ -n "$ONLY" ]; then
  queries=$(count "$ONLY")
else
  queries=$(find "$DIR/inputs/queries" -name '*.sparql' | wc -l)
fi
experiments=$(wc -w <<< "$EXPERIMENTS")
total=$((queries * ($(count "$REFERENCE_ENGINES") + experiments * $(count "$SHAPE_ENGINES"))))

# The output of a pair is <out>/<experiment>/<engine>/<query>.json.
engines=$(tr ',' '|' <<< "$REFERENCE_ENGINES,$SHAPE_ENGINES")
mapfile -t files < <(find "$out" -name '*.json' 2>/dev/null | grep -E "/($engines)/[^/]+\.json$")
done=${#files[@]}
timeouts=0
errors=0
if [ "$done" -gt 0 ]; then
  timeouts=$(grep -l '"timedOutExecution"' "${files[@]}" | wc -l)
  errors=$(($(grep -l '"error"' "${files[@]}" | wc -l) - timeouts))
fi

started=$(date -d "${STAMP:0:8} ${STAMP:9:2}:${STAMP:11:2}:${STAMP:13:2}" +%s)
now=$(date +%s)
elapsed=$((now - started))
line="pairs: $done / $total done, $timeouts timeouts, $errors errors; started $(date -d "@$started" '+%F %H:%M')"
line+=", elapsed $((elapsed / 3600)) h $((elapsed % 3600 / 60)) min"
if [ "$done" -gt 0 ] && [ "$done" -lt "$total" ]; then
  line+=", rough end $(date -d "@$((now + elapsed * (total - done) / done))" '+%F %H:%M')"
fi
echo "$line"
