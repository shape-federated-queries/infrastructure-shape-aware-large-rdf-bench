#!/usr/bin/env bash
# Run the benchmark on the client, detached from Ansible (started in screen by bench.yml):
#   1. the engines that do not depend on the shapes (stock, FedUP), once: <out>/reference/
#   2. per experiment <family>/<profile>:
#      - the shape index of its official shapes, closed, with the endpoint placeholders: <out>/<e>/shape-index/
#      - the ASK reach of the regions against the endpoints: <out>/<e>/shape-index/shape-index-reach.ttl
#      - the SASS engines, given the shape index with and without the reach: <out>/<e>/
#   3. the report against the official results: <out>/report.json
# Every step is timed in <out>/timings.jsonl. A failed step is recorded and the run goes on; the run
# leaves DONE, or FAILED holding the number of failed steps, in the marker directory.
# Usage: run_bench.sh <bench.env>, which sets the variables below (written by bench.yml).
set -uo pipefail
# shellcheck source=/dev/null
source "$1"
: "${DIR:?}" "${RESULTS:?}" "${MARKERS:?}" "${STAMP:?}" "${EXPERIMENTS:?}" "${DATASETS:?}" "${PLACEHOLDER:?}"
: "${REPETITIONS:?}" "${TIMEOUT:?}" "${TRACE:?}" "${REFERENCE_ENGINES:?}" "${SHAPE_ENGINES:?}" "${REACH_TIMEOUT_MS:?}"

inputs=$DIR/inputs
tool=$DIR/comunica/external/shex-to-summary
out=$RESULTS/$STAMP
work=$DIR/work/$STAMP
mkdir -p "$MARKERS" "$out" "$work"
rm -f "$MARKERS/DONE" "$MARKERS/FAILED"
echo "$STAMP" > "$RESULTS/latest"
echo "start $(date -Is) stamp=$STAMP experiments=$EXPERIMENTS"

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
  printf '{"step": "%s", "start": %s, "milliseconds": %s, "exit": %s}\n' \
    "$name" "$((began / 1000000))" "$((($(date +%s%N) - began) / 1000000))" "$status" >> "$out/timings.jsonl"
  if [ "$status" -ne 0 ]; then
    echo "step $name failed: exit $status"
    failed=$((failed + 1))
  fi
  return "$status"
}
summary() { (cd "$tool" && SHEX_TO_SUMMARY_TIMEOUT=$REACH_TIMEOUT_MS bun lib/cli.ts "$@"); }
fedbench() { node "$DIR/runner/lib/cli.ts" "$@"; }
common=(--comunica "$DIR/comunica" --endpoints "$inputs/endpoints.json" --queries "$inputs/queries"
  --repetitions "$REPETITIONS" --timeout "$TIMEOUT")
if [ "$TRACE" = true ]; then common+=(--trace); fi

# 1. The reference engines, with the FedUP summary bound to the endpoints.
sed -f "$inputs/bind.sed" "$inputs/summaries/fedup-h0.nq" > "$work/fedup-h0.nq"
step reference fedbench run "${common[@]}" --engines "$REFERENCE_ENGINES" --fedup-summary "$work/fedup-h0.nq" \
  --out "$out/reference"

# 2. The experiments.
for experiment in $EXPERIMENTS; do
  family=${experiment%/*}
  profile=${experiment#*/}
  index=$out/$experiment/shape-index
  bound=$work/$experiment/shape-index
  mkdir -p "$work/$experiment"
  {
    echo '{"datasets": ['
    separator=''
    for dataset in $DATASETS; do
      shapes=$inputs/shapes-official/$dataset/$family
      printf '%s{"name": "%s", "endpoint": "%s%s", "shex": "%s/%s.shex", "targets": "%s/%s.targets.json"}\n' \
        "$separator" "$dataset" "$PLACEHOLDER" "$dataset" "$shapes" "$profile" "$shapes" "$profile"
      separator=','
    done
    echo ']}'
  } > "$work/$experiment/manifest.json"
  step "$experiment shape-index" summary shape-index --manifest "$work/$experiment/manifest.json" --out "$index" \
    --iri "urn:sass:shape-index:$experiment" || continue
  # The bound copy keeps the documents next to the index, which refers to them relatively.
  rm -rf "$bound"
  cp -r "$index" "$bound"
  sed -i -f "$inputs/bind.sed" "$bound/shape-index.ttl"
  cp "$bound/shape-index.ttl" "$bound/shape-index-reach.ttl"
  step "$experiment ask-reach" summary ask-reach --shape-index "$bound/shape-index-reach.ttl"
  sed -f "$inputs/unbind.sed" "$bound/shape-index-reach.ttl" > "$index/shape-index-reach.ttl"
  step "$experiment sass" fedbench run "${common[@]}" --engines "$SHAPE_ENGINES" \
    --shape-index "$bound/shape-index-reach.ttl" --shape-index-noask "$bound/shape-index.ttl" --out "$out/$experiment"
done

# 3. The report.
step report fedbench report --results "$out" --queries "$inputs/queries" --expected "$inputs/expected" \
  --out "$out/report.json"

echo "end $(date -Is) failed_steps=$failed"
if [ "$failed" -eq 0 ]; then touch "$MARKERS/DONE"; else echo "$failed" > "$MARKERS/FAILED"; fi
