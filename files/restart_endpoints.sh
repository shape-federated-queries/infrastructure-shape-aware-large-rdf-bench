#!/usr/bin/env bash
# Restart every endpoint of the benchmark, then wait until each answers ASK again. fedbench runs it before every
# (engine, query) (--before-each), since the previous query may have left the endpoints evaluating its requests, or
# overloaded; bench.yml runs it before the run starts. Each endpoint node authorizes the key for the restart of its QLever container only
# (client.yml), so the connection runs that restart whatever it asks.
#   restart_endpoints.sh <endpoints.json> <key>
set -uo pipefail
endpoints=$1
key=$2
max_wait=600

mapfile -t urls < <(node -e 'for (const url of require(process.argv[1])) console.log(url)' "$(realpath "$endpoints")")
start=$(date +%s)

# 1. Restart them all at once; the endpoints are wall IPv4 addresses (bench.yml).
pids=()
for url in "${urls[@]}"; do
  host=${url#http://}
  host=${host%%:*}
  ssh -i "$key" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=30 \
    "$host" > /dev/null &
  pids+=("$!")
done
failed=0
for pid in "${pids[@]}"; do
  wait "$pid" || failed=$((failed + 1))
done
if [ "$failed" -ne 0 ]; then
  echo "restart_endpoints: $failed of ${#urls[@]} restarts failed"
  exit 1
fi

# 2. Wait until each answers.
for url in "${urls[@]}"; do
  until curl -s -m 10 -H 'Accept: application/sparql-results+json' "$url?query=ASK%7B%3Fs%20%3Fp%20%3Fo%7D" |
    grep -q true; do
    if [ $(($(date +%s) - start)) -gt "$max_wait" ]; then
      echo "restart_endpoints: $url does not answer after $max_wait s"
      exit 1
    fi
    sleep 5
  done
done
echo "restart_endpoints: ${#urls[@]} endpoints restarted and answering after $(($(date +%s) - start)) s"
