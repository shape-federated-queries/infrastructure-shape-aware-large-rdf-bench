#!/usr/bin/env bash
# Run the benchmark on the client, detached from Ansible (started in screen by bench.yml):
#   1. per experiment <family>/<profile>, the LCGs of its committed shape index (inputs/shape-index-official/<e>/, made
#      by make shape-index and make ask-reach), with and without the ASK reach, built before the queries as the FedUP
#      summary is: <work>/<e>/lcg*
#   2. query by query, every engine: the engines that do not depend on the shapes (stock, FedUP) into
#      <out>/reference/, then the SASS engines of each experiment, given its LCGs, into <out>/<e>/. A query is thus
#      done for every engine before the next starts, and the partial results compare the engines from the start.
#   3. the report against the official results: <out>/report.json
# Every step is timed in <out>/timings.jsonl (start and time in milliseconds). A failed step is recorded and the
# run goes on; the run leaves DONE, or FAILED holding the number of failed steps, in the marker directory.
# Usage: run_bench.sh <bench.env>, which sets the variables below (written by bench.yml).
set -uo pipefail
# shellcheck source=/dev/null
source "$1"
: "${DIR:?}" "${RESULTS:?}" "${MARKERS:?}" "${STAMP:?}" "${EXPERIMENTS:?}"
: "${REPETITIONS:?}" "${TIMEOUT:?}" "${TRACE:?}" "${REFERENCE_ENGINES:?}" "${SHAPE_ENGINES:?}"
: "${NODE_HEAP_MB:?}" "${ONLY?}" "${RESTART_KEY:?}"
# Inherited by every Node.js process: the query processes of fedbench run with this heap limit.
export NODE_OPTIONS="--max-old-space-size=$NODE_HEAP_MB"

inputs=$DIR/inputs
out=$RESULTS/$STAMP
work=$DIR/work/$STAMP
mkdir -p "$MARKERS" "$out" "$work"
rm -f "$MARKERS/DONE" "$MARKERS/FAILED"
echo "$STAMP" > "$RESULTS/latest"
echo "start $(date -Is) stamp=$STAMP experiments=$EXPERIMENTS node_options=$NODE_OPTIONS"

failed=0
# Runs a step, appending its time and exit code to timings.jsonl.
step() {
  local name=$1
  shift
  local began
  began=$(date +%s%N)
  echo "step $name: $(date -Is)"
  "$@"
  local status=$?
  printf '{"step": "%s", "start": %s, "time": %s, "exit": %s}\n' \
    "$name" "$((began / 1000000))" "$((($(date +%s%N) - began) / 1000000))" "$status" >> "$out/timings.jsonl"
  if [ "$status" -ne 0 ]; then
    echo "step $name failed: exit $status"
    failed=$((failed + 1))
  fi
  return "$status"
}
fedbench() { node "$DIR/runner/lib/cli.ts" "$@"; }
# The LCGs of a shape index, written into a folder by shex-to-summary, at the commit the actor uses.
lcgs() { (cd "$DIR/comunica/external/shex-to-summary" && bun lib/cli.ts lcg --shape-index "$1" --out "$2"); }
# Before every (engine, query), the endpoints are restarted and checked to answer: the previous query may have left
# them evaluating its requests, or overloaded.
common=(--comunica "$DIR/comunica" --endpoints "$inputs/endpoints.json" --queries "$inputs/queries"
  --repetitions "$REPETITIONS" --timeout "$TIMEOUT"
  --before-each "$DIR/restart_endpoints.sh $inputs/endpoints.json $RESTART_KEY")
if [ "$TRACE" = true ]; then common+=(--trace); fi
# The queries in the order of fedbench (simple, then complex, by number), then any other name in natural order
# (FedShop's q01-0 ... q12-9); a dry run restricts them, and the report then
# lists the others as not run.
mapfile -t queries < <(for file in "$inputs"/queries/*.sparql; do basename "$file" .sparql; done |
  sed -E 's/^S([0-9]+)$/0 \1 &/; s/^C([0-9]+)$/1 \1 &/; s/^B([0-9]+)$/2 \1 &/; t; s/^/3 0 /' |
  sort -k1,1n -k2,2n -k3,3V | cut -d' ' -f3)
if [ -n "$ONLY" ]; then
  mapfile -t queries < <(printf '%s\n' "${queries[@]}" | grep -xF -f <(tr ',' '\n' <<< "$ONLY"))
fi
echo "queries: ${queries[*]}"

# The FedUP summary of the reference engines, bound to the endpoints.
sed -f "$inputs/bind.sed" "$inputs/summaries/fedup-h0.nq" > "$work/fedup-h0.nq"

# 1. The LCGs of every experiment; an experiment whose LCGs fail is left out of the queries.
ready=()
for experiment in $EXPERIMENTS; do
  bound=$work/$experiment/shape-index
  mkdir -p "$work/$experiment"
  # The committed shape index of the experiment, with and without its ASK reach (results/shape-index-official, made
  # by make shape-index and make ask-reach). The bound copy keeps the documents next to the index, which refers to
  # them relatively.
  rm -rf "$bound"
  if ! cp -r "$inputs/shape-index-official/$experiment" "$bound"; then
    echo "no shape index for $experiment"
    failed=$((failed + 1))
    continue
  fi
  sed -i -f "$inputs/bind.sed" "$bound/shape-index.ttl" "$bound/shape-index-reach.ttl"
  # The LCGs are built before the queries, as the FedUP summary is, and the build is timed as a step of its own: the
  # preparation cost of SASS, besides the shape index and its ASK reach.
  rm -rf "$work/$experiment/lcg" "$work/$experiment/lcg-noask"
  step "$experiment lcg" lcgs "$bound/shape-index-reach.ttl" "$work/$experiment/lcg" || continue
  step "$experiment lcg-noask" lcgs "$bound/shape-index.ttl" "$work/$experiment/lcg-noask" || continue
  ready+=("$experiment")
done

# 2. Query by query, the reference engines, then the SASS engines of each experiment.
for query in "${queries[@]}"; do
  step "reference $query" fedbench run "${common[@]}" --only "$query" --engines "$REFERENCE_ENGINES" \
    --fedup-summary "$work/fedup-h0.nq" --out "$out/reference"
  for experiment in "${ready[@]}"; do
    step "$experiment sass $query" fedbench run "${common[@]}" --only "$query" --engines "$SHAPE_ENGINES" \
      --shape-index "$work/$experiment/lcg" --shape-index-noask "$work/$experiment/lcg-noask" --out "$out/$experiment"
  done
done

# 3. The report.
step report fedbench report --results "$out" --queries "$inputs/queries" --expected "$inputs/expected" \
  --out "$out/report.json"

echo "end $(date -Is) failed_steps=$failed"
if [ "$failed" -eq 0 ]; then touch "$MARKERS/DONE"; else echo "$failed" > "$MARKERS/FAILED"; fi
