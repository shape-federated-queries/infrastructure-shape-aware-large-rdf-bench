#!/usr/bin/env bash
# Generate and verify the shapes of this node's dataset, detached from Ansible (started
# in screen by shapes.yml). Leaves DONE or FAILED (holding the exit code) in the marker
# directory, which `make shapes-progress` and shapes-results.yml read.
# Usage: run_shapes.sh <dataset> <endpoint> <image> <output dir> <marker dir> <per predicate: true|false>
#   [<folder to verify instead of generating, under the output dir>] [<families to run, space-separated>]
set -uo pipefail
dataset=$1 endpoint=$2 image=$3 out=$4 markers=$5 per_predicate=$6 verify_only=${7:-} families=${8:-}
options=()
if [ "$per_predicate" = true ]; then options+=(--per-predicate); fi
if [ -n "$verify_only" ]; then options+=(--verify-only "$verify_only"); fi
# shellcheck disable=SC2206  # split the space-separated families into one argument each
if [ -n "$families" ]; then options+=(--families $families); fi

mkdir -p "$markers" "$out"
rm -f "$markers/DONE" "$markers/FAILED"
# Keep an earlier run's output apart instead of mixing the two: <out>/<dataset>.<folder's last change>.
if [ -d "$out/$dataset" ]; then
  mv "$out/$dataset" "$out/$dataset.$(date -r "$out/$dataset" +%Y%m%dT%H%M%S)"
fi
echo "start $(date -Is) dataset=$dataset endpoint=$endpoint image=$image per_predicate=$per_predicate verify_only=$verify_only families=$families"

# Host network: the endpoint is QLever on this node's localhost. The output directory is
# mounted at the same path and written as the login user, so the files are not root's.
docker run --rm --network host -u "$(id -u):$(id -g)" -v "$out:$out" "$image" \
  --dataset "$dataset" --endpoint "$endpoint" --config shapes.json --out "$out" "${options[@]}"
status=$?

echo "end $(date -Is) exit=$status"
if [ "$status" -eq 0 ]; then touch "$markers/DONE"; else echo "$status" > "$markers/FAILED"; fi
