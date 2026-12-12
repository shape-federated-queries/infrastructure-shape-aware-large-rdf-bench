# Benchmark

Runs the simple and complex LargeRDFBench queries (S1–S14, C1–C10, `bench_query_prefixes`), unchanged, with
stock Comunica, FedUP and SASS (with its stages) over the 13 endpoints, and checks the answers against the official
results. The large data queries (B1–B8) are left out. Every heavy step runs on
the wall, detached in `screen` with `DONE` / `FAILED` markers, so the laptop can be closed between
starting a run and fetching it.

The experiments are every shape family × profile of `results/shapes-official` (`bench_families`,
`bench_profiles` in `group_vars/all.yml`): 1 × 4 = 4. `EXPERIMENTS=<family>/<profile>[,...]`
restricts `bench-check` and `bench`. The engines that do not depend on the shapes (stock, FedUP) run
once (`stock`, `fedup`, `fedup-fedx`); the SASS engines (`sass-s1`, `sass-s12`, `sass`, `sass-noask`,
`sass-fedx`) run per experiment. The engines are described in the [README of fedbench](../runner/README.md).

The run goes query by query: every engine of every experiment answers a query before the next query starts (the
reference engines, then the SASS engines of each experiment, one fedbench call each, with `--only <query>`), in the
order S1–S14, C1–C10 (other query names, such as FedShop's `q01-0`, come after, in natural order). The partial results thus compare the engines from the first query on, instead of holding one
engine for a day. The order does not change the measurements, since the endpoints are restarted before every
(engine, query).

| Step | Where | Command |
|------|-------|---------|
| Preflight: every experiment has the official shapes and targets of every dataset, none NOT exact (a run *not verified yet* is reported, not blocking) | laptop, seconds | `make bench-check` |
| Shape index of every experiment: the official shapes closed and written as ShExJ, the targets, and `shape-index.ttl`, in `results/shape-index-official/<family>/<profile>/`. Committed; rerun only when the shapes change | laptop, once (minutes) | `make shape-index` |
| FedUP summary of the data each node serves, in parallel | the 13 endpoint nodes, detached | `make fedup-summary`, `make fedup-progress` |
| Fetch and merge it into `results/summaries/fedup-h0.nq` (+ `.sha256`, `fedup-h0.timings.json`) | laptop | `make fedup-results` |
| Provision the client: Node.js, Bun, Comunica at `comunica_commit` with its shex-to-summary submodule (checked against `shex_to_summary_commit`), built, fedbench, and the key that restarts the endpoints | the client node | `make client` |
| Restart every endpoint and check each answers from the client | the endpoint nodes | `make endpoints-restart` (`make endpoints-check` only checks) |
| ASK reach of every experiment's shape index against the endpoints, then fetch it into `results/shape-index-official/`. Committed; rerun only when the shapes or the data change | the client, detached (once) | `make ask-reach`, `make ask-reach-progress`, `make ask-reach-results` |
| Dry run: 2 experiments, S1 and C4, 1 measured run | the client, detached | `make dry-run` |
| Run: the LCGs of the committed shape indexes, the engines, and the report | the client, detached | `make bench` |
| Follow it: the pairs done, the timeouts, the errors and a rough end time; fetch what it has produced so far, with a report of it | laptop | `make bench-progress`, `make bench-partial` |
| Fetch the report, the `run.json` files, the timings and the log | laptop | `make bench-results` |

The shape index is built once and committed because reading the ShExC is slow: the parser of
@shexjs is quadratic in the size of the file (its lexer copies the rest of the input after every
token), and DBPedia-Subset's `class_authority` shapes are 1 MB. The engines read the ShExJ, which
is fast.

The ASK reach is computed once and committed in the same way, like the shapes: it depends on the data the endpoints
serve, not on a run, and the endpoints are named by placeholders. `make ask-reach` computes it for every experiment
on the client, one experiment after the other, with at most `reach_concurrency` queries at once, and `make
ask-reach-results` fetches `<family>/<profile>/shape-index-reach.ttl` next to each `shape-index.ttl`, with
`ask-reach/timings.jsonl` (the time, exit code and failed queries of each experiment, a cost of building the summary
to report next to the shape generation and the FedUP summary), `ask-reach/run.json` (the shex-to-summary commit, the
endpoints and the settings) and `ask-reach/run.log`. The run refuses to start without the reach of every experiment.

The run builds the LCGs of each shape index, with and without its reach, before the queries (`shex-to-summary lcg`,
at the commit the actor uses), as the FedUP summary is computed before them: the engines read the LCGs instead of
building them when they load the shape index, which would add their build to the first execution of every query
process. The build of each experiment is a step of `timings.jsonl` (`<experiment> lcg`, `<experiment> lcg-noask`),
the last cost of preparing SASS, next to the shapes, the shape index and its ASK reach.

The client is the 14th node of the slice (`n084-11`), the `client` group of `inventory.yml`. `make
ping LIMIT=bench-client` checks it is reachable. `make bench` and `make dry-run` first check that
every endpoint serves in experiment mode (`make serve MODE=experiment`) and answers from the client
(`make endpoints-check`), then restart every endpoint before the run starts.

A query may leave the endpoints evaluating its requests, or overloaded: QLever goes on evaluating the
requests of a killed process, and a query such as C4 sends GeoNames tens of thousands of requests. The
next query would then be slowed down or fail, whatever its engine. Before every (engine, query), the run
therefore restarts every endpoint and waits until each answers an ASK query (`files/restart_endpoints.sh`,
fedbench `--before-each`, about 13 s), so that every (engine, query) starts on the same idle endpoints; a
query whose restart fails is recorded as failed and not run. The client restarts them with its own key
(`~/.ssh/bench_restart`, made by `make client`), which every endpoint node authorizes for one forced
command only, the restart of its QLever container.

The endpoints are queried by their IPv4 address: the wall names also resolve to IPv6 addresses the
client cannot reach, and Node.js tries IPv6 first, waiting 250 ms before each fallback to IPv4.

The summaries name each endpoint by the placeholder `urn:dataset:<Dataset>`, so the versioned files
do not depend on a swap-in. On the client, `bench.yml` writes `bind.sed` and `unbind.sed` from the
inventory, which rewrite the placeholders to `http://<IPv4 address>:<endpoint_port>/sparql` and back.

On the client:
- `~/bench/comunica/`, `~/bench/runner/` (fedbench), `~/bench/inputs/` (the committed shape
  indexes, queries, official results, the FedUP summary, the endpoints and the bindings),
  `~/bench/bench.env` (the settings of the run);
- `~/bench-results/<stamp>/`:
  - `reference/` (stock, FedUP);
  - `<family>/<profile>/` (the SASS engines);
  - `report.json`;
  - `timings.jsonl`: one JSON line per step, with its time and exit code (the LCGs of each experiment,
    `reference <query>` and `<experiment> sass <query>` for each query, the report);
  - `run.json` in `reference/` and in each experiment's folder: the provenance (commits, settings,
    summary digests), rewritten by each fedbench call with the same content but its `started` time;
- `~/bench.log` and the `DONE` / `FAILED` marker (the number of failed steps) in `~/bench-status/`.

`make bench-partial` fetches what the running run has produced so far into
`results/bench/<stamp>-partial/`, replaced at every call, with a report of the pairs done. `make
bench-results` fetches the latest run into `results/bench/<stamp>/`, without the raw outputs
(every answer of every run), which stay on the client unless `bench_fetch_raw: true`.

`results/shapes-official/`, `results/shape-index-official/` and `results/summaries/` can be
versioned; the other results, the logs and the archives are git-ignored.

## Timings

| What | Where |
|------|-------|
| Shape generation and verification | `results/shapes-official/<Dataset>/manifest.json` (`generation_seconds`, `verification_seconds`; generation is null for the runs that were only verified) |
| FedUP summary, per dataset | `results/summaries/fedup-h0.timings.json` |
| ASK reach, per experiment (and its failed queries) | `results/shape-index-official/ask-reach/timings.jsonl` |
| Each set of runs, the report | `results/bench/<stamp>/timings.jsonl` |
| Planning, execution, the time of every answer, per query and run | `results/bench/<stamp>/report.json` |

## Runner

[`runner/`](../runner/README.md) is fedbench, the runner and report, a TypeScript project run by
Node.js 24: one Node process per (engine, query), its answers checked against the official results
the way `result_analysis_large_rdf_bench` does, and a JSON report. The official results of C1, C4,
C5 and C9 do not exist, and these queries have a LIMIT, so they are checked against the number of
stock answers.
