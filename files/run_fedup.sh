#!/usr/bin/env bash
# Compute the FedUP summary of this node's dataset, detached from Ansible (started in screen by
# fedup-summary.yml). The data is streamed, so only the summary is held in memory. Writes
# <out>/<dataset>.nq, whose graph is the endpoint placeholder, and <out>/<dataset>.timing.json, and
# leaves DONE or FAILED (holding the exit code) in the marker directory.
# Usage: run_fedup.sh <dataset> <data file> <shex-to-summary folder> <output dir> <marker dir> <endpoint placeholder>
set -uo pipefail
dataset=$1 data=$2 tool=$3 out=$4 markers=$5 placeholder=$6

mkdir -p "$markers" "$out"
rm -f "$markers/DONE" "$markers/FAILED"
# shex-to-summary reads a manifest; the FedUP summary only reads the data and the endpoint, but the
# manifest format requires a shape file, which is never opened.
cat > "$out/manifest.json" <<EOF
{"datasets": [{"name": "$dataset", "endpoint": "$placeholder$dataset", "shex": "unused.shex", "data": "$data"}]}
EOF
start=$(date -Is)
echo "start $start dataset=$dataset data=$data tool=$tool commit=$(git -C "$tool" rev-parse HEAD)"
began=$(date +%s%N)
(cd "$tool" && bun lib/cli.ts fedup --manifest "$out/manifest.json" --out "$out/$dataset.nq" --dataset "$dataset")
status=$?
milliseconds=$(( ($(date +%s%N) - began) / 1000000 ))
end=$(date -Is)
echo "end $end exit=$status milliseconds=$milliseconds"
cat > "$out/$dataset.timing.json" <<EOF
{"dataset": "$dataset", "start": "$start", "end": "$end", "milliseconds": $milliseconds, "exit": $status,
 "data_bytes": $(stat -c %s "$data"), "quads": $(wc -l < "$out/$dataset.nq" 2>/dev/null || echo null),
 "shex_to_summary": "$(git -C "$tool" rev-parse HEAD)"}
EOF
if [ "$status" -eq 0 ]; then touch "$markers/DONE"; else echo "$status" > "$markers/FAILED"; fi
