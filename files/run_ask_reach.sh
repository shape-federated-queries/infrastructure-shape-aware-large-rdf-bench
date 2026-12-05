#!/usr/bin/env bash
# Compute the ASK reach of the shape index of every experiment, on the client (make ask-reach), one experiment after
# the other. Like the shapes, it depends on the data the endpoints serve and not on a run, so it is computed once,
# fetched (make ask-reach-results) and committed next to the shape index:
#   <OUT>/<family>/<profile>/shape-index-reach.ttl  the shape index with its reach, with the endpoint placeholders
#   <OUT>/ask-reach/timings.jsonl                   per experiment: its time, exit code and failed queries
#   <OUT>/ask-reach/run.json                        the commit of shex-to-summary, the endpoints and the settings
#   reach.env holds DIR, OUT, MARKERS, EXPERIMENTS, REACH_TIMEOUT_MS, REACH_CONCURRENCY.
set -uo pipefail
# shellcheck disable=SC1090
source "$1"
: "${DIR:?}" "${OUT:?}" "${MARKERS:?}" "${EXPERIMENTS:?}" "${REACH_TIMEOUT_MS:?}" "${REACH_CONCURRENCY:?}"

inputs=$DIR/inputs
tool=$DIR/comunica/external/shex-to-summary
work=$OUT/work
mkdir -p "$MARKERS"
rm -f "$MARKERS/DONE" "$MARKERS/FAILED"
rm -rf "$OUT"
mkdir -p "$OUT/ask-reach" "$work"
echo "start $(date -Is) experiments=$EXPERIMENTS concurrency=$REACH_CONCURRENCY"

commit=$(git -C "$tool" rev-parse HEAD)
if [ -n "$(git -C "$tool" status --porcelain)" ]; then commit+="+uncommitted changes"; fi
node -e '
  const [ commit, started, endpoints, timeout, concurrency ] = process.argv.slice(1);
  console.log(JSON.stringify({ started, "shex-to-summary": commit, endpoints: require(endpoints),
    timeoutMs: Number(timeout), concurrency: Number(concurrency) }, null, 2));
' "$commit" "$(date -Is)" "$inputs/endpoints.json" "$REACH_TIMEOUT_MS" "$REACH_CONCURRENCY" > "$OUT/ask-reach/run.json"

failed=0
for experiment in $EXPERIMENTS; do
  bound=$work/$experiment
  mkdir -p "$(dirname "$bound")" "$OUT/$experiment"
  # The committed shape index, bound to the endpoints; the copy keeps the documents next to the index, which refers to
  # them relatively.
  if ! cp -r "$inputs/shape-index-official/$experiment" "$bound"; then
    echo "no shape index for $experiment"
    failed=$((failed + 1))
    continue
  fi
  sed -i -f "$inputs/bind.sed" "$bound/shape-index.ttl"
  cp "$bound/shape-index.ttl" "$bound/shape-index-reach.ttl"
  echo "$experiment: $(date -Is)"
  began=$(date +%s%N)
  (cd "$tool" && SHEX_TO_SUMMARY_TIMEOUT=$REACH_TIMEOUT_MS SHEX_TO_SUMMARY_CONCURRENCY=$REACH_CONCURRENCY \
    bun lib/cli.ts ask-reach --shape-index "$bound/shape-index-reach.ttl")
  status=$?
  time=$((($(date +%s%N) - began) / 1000000))
  sed -f "$inputs/unbind.sed" "$bound/shape-index-reach.ttl" > "$OUT/$experiment/shape-index-reach.ttl"
  errors=$(grep -oE 'si:errors[^;.]*' "$OUT/$experiment/shape-index-reach.ttl" | grep -oE '[0-9]+' | head -1)
  printf '{"experiment": "%s", "start": %s, "time": %s, "exit": %s, "errors": %s}\n' \
    "$experiment" "$((began / 1000000))" "$time" "$status" "${errors:-null}" >> "$OUT/ask-reach/timings.jsonl"
  echo "$experiment: exit $status in $((time / 1000)) s, ${errors:-no} failed queries"
  if [ "$status" -ne 0 ]; then failed=$((failed + 1)); fi
done
rm -rf "$work"

echo "end $(date -Is) failed=$failed"
if [ "$failed" -eq 0 ]; then touch "$MARKERS/DONE"; else echo "$failed" > "$MARKERS/FAILED"; fi
