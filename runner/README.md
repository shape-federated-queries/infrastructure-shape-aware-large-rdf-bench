# fedbench

Runs SPARQL queries with Comunica configurations over a federation of endpoints, and reports, in JSON, whether
every engine returns the expected answers, with its time, its HTTP requests and its source selection. It is
used by the LargeRDFBench runs on the Virtual Wall (`make bench` in the parent folder) and by the mini benchmark.

It is TypeScript run directly by Node.js 24 (type stripping, no build step), and has one runtime dependency,
[result-interface](https://github.com/constraintAutomaton/result-interface-ts).

```sh
bun install --frozen-lockfile   # or npm install
npm run test:coverage           # 100% of lib/ is required
npm run lint && npm run typecheck
node lib/cli.ts                 # the usage
```

## Run

```sh
node lib/cli.ts run --comunica <comunica> --endpoints endpoints.json --queries <folder> --out <experiment> \
  [--engines stock,fedup,fedup-fedx,sass-s1,sass-s12,sass,sass-noask,sass-fedx] \
  [--fedup-summary fedup-h0.nq] [--shape-index lcg/] [--shape-index-noask lcg-noask/] \
  [--only S1,C2] [--repetitions 5] [--timeout 1200] [--trace] [--before-each <command>]
```

`endpoints.json` is the list of the endpoint URLs. Every (engine, query) runs in its own Node process
(`lib/run-query.cjs`), which loads Comunica from `<comunica>/engines/query-sparql`. The process:
- builds the engine;
- runs the query once to warm up, which loads the summary, and keeps the answers of that run; with `--trace`,
  only this run records what each stage of the source selection pruned, so that tracing never slows down a
  measured run;
- runs it `--repetitions` more times, measuring the execution time, the time of every answer (`answerTimes`,
  from the start of the run), the time to the first answer and the HTTP requests per endpoint, after clearing the
  HTTP cache; every execution records the digest of its answers (`answersDigest`), so that the answers of the runs,
  which are not kept, are compared with those of the warmup, which are;
- prints the statistics of its first source selection as soon as it ends, so that a run killed by its timeout,
  or that crashes, still reports its source selection;
- reports its peak memory (`peakMemory`, the resident set size in bytes).

Every time is in milliseconds.
- fails when the source selection fell back to the exhaustive assignment while a summary was given, since such a
  run would measure the stock engine.

Every execution (the warmup, which also creates the engine, and each measured run) has its own timeout of
`--timeout` seconds. The first execution that exceeds it is killed with its process, and the remaining
executions are skipped: the query is a timeout (`timedOutExecution` says which execution), and keeps what ended
before as raw data.

A query may leave the endpoints evaluating its requests, or overloaded, which would slow down or break the next
queries, whatever their engine. With `--before-each <command>`, fedbench runs the command in a shell before every
(engine, query), and waits for it; the benchmark on the Virtual Wall restarts the endpoints with it and waits until
each answers an ASK query, so that every (engine, query) starts on the same idle endpoints. Its exit code and time are
recorded in the output of the query (`beforeEach`), and in `run.json` the command. When it fails, the query is not
run and is recorded as failed (`before each failed: exit <code>`), and the run goes on with the next one.

| Engine | Config of the actor | Summary |
|--------|---------------------|---------|
| `stock` | Comunica's default | none |
| `fedup` | `config-fedup.json` | `--fedup-summary` |
| `fedup-fedx` | `config-fedup-fedx.json`, FedUP with the plan of FedX | `--fedup-summary` |
| `sass-s1`, `sass-s12`, `sass` | `config-sass-s1.json`, `config-sass-s12.json`, `config-sass.json` | `--shape-index`, the shape index with its ASK reach |
| `sass-noask` | `config-sass.json` | `--shape-index-noask`, the shape index without ASK reach |
| `sass-fedx` | `config-sass-fedx.json`, SASS with the plan of FedX | `--shape-index` |

A shape index is given either as its `.ttl` file, whose LCGs the actor then builds when it loads it, or as the
folder of LCGs that `shex-to-summary lcg` writes from it, which it only reads. The benchmark gives the folders, built
before the queries as the FedUP summary is.

Two different ASKs are involved. The ASK reach (`sass` against `sass-noask`) is part of the shape index, computed
once against the endpoints before any query. The query-time ASK is FedUP's, which every engine but stock sends: before
the selection, every pattern with one IRI and one variable as subject and object is sent as an ASK query to every
endpoint, which checks the constants of the query against the data.

The plan is a dimension of the comparison too. FedUP's plan (`plan: assignments` in the actor) is the union over the
source assignments of their plans, which evaluates only the combinations of sources that the selection allows. FedX's
plan (`plan: sources`, the `-fedx` engines) sends every pattern to the union of its sources and lets Comunica plan
the query as a whole, as stock does: it evaluates every combination of these sources, but adapts the join order and
stops at a LIMIT. `fedup`, `fedup-fedx`, `sass` and `sass-fedx` form a 2 x 2: the summary of FedUP against the shape
index, each with both plans.

`--trace` records what each stage of the source selection pruned (the `pruning` of the statistics, described in the
README of the actor).

The output folder is an experiment:
- `run.json`:
  - the commits of Comunica, its shex-to-summary submodule and fedbench (`+uncommitted changes` when dirty);
  - the Node version, the endpoints and the settings;
  - the engines with their config, summary and SHA-256 digests (for a shape index, also of its `shapes/` and
    `targets/` documents);
- `<engine>/<query>.json`: the output of the process, or `{ "error": … }`.

## Report

```sh
node lib/cli.ts report --results <folder> --queries <folder> --expected <folder> --out report.json
```

Every folder under `--results` holding a `run.json` is an experiment, named by its relative path
(`authority/iri_regex`). The engines that do not depend on the shapes run once, in the experiment `reference`. For
every experiment, the stock answers come from its own `stock` engine, or else from `reference`.

The answers of a query are checked against the first available of these:

| Reference | When | Comparison |
|-----------|------|------------|
| `official` | `<expected>/<query>_complete.srj`, or else `<expected>/<query>.srj` | as `result_analysis_large_rdf_bench`: multisets of rows over the variables bound in some row, whitespace flattened in literals, numeric literals by value at 6 significant digits whatever their numeric datatype |
| `ground-truth` | `<expected>/<query>.json` (mini benchmark) | sets of answers, numeric literals by value whatever their numeric datatype; with a LIMIT, a subset of the complete answers of the expected size; the selection is also checked against the sources contributing to the answers |
| `stock` | no expected answers, no LIMIT | the same multiset as the stock answers |
| `stock-count` | no expected answers, a LIMIT | the same number of answers as stock, since a LIMIT may keep other answers |

At the scale of LargeRDFBench there is no ground truth of the contributing sources, so a missing source shows as
missing answers against the official result. The official results of C1, C4, C5 and C9 do not exist, and these
queries have a LIMIT, so they are only checked by count. The official results of S7 and C8 are incomplete, and
their `_complete.srj` files replace them: S7's counts once an answer that a federation finds twice, because a triple
it uses is held by two sources (NYT holds copies of GeoNames triples), and C8's lacks 6 of its 3,073 answers.

`report.json` (schema in [`schema/report.schema.json`](schema/report.schema.json), validated by the tests) holds:
- `meta`: the time, the folders, and the `run.json` of every experiment;
- `experiments`: one entry per (experiment, engine), with one row per query:
  - the status and the check;
  - the medians of the execution time, of the time to the first answer, of the planning time and of the requests,
    the requests per endpoint, and every measured run (`runs`, with the time of every answer, and whether it gave the
    same answers as the warmup);
  - the time of the warmup, the peak memory of the process;
  - the assignments, the (pattern, source) pairs, the ASK queries and the stage counters, also for a run that
    failed after its source selection;
  - the time of loading the summary in the warmup (`summaryLoadTime`; for a shape index, building the LCGs),
    which every query process does once;
  - the pruning trace;
- `summary`: per (experiment, engine), the counts of each outcome, the totals and geometric means over the
  queries every engine of the experiment completed, the median summary load time, and the pairs each stage
  pruned, by cause;
- `askReach`: per experiment, the first-stage pairs that SASS without the ASK reach keeps and SASS with it does not.

## Tests

The tests run the real `run-query.cjs` against a stand-in for Comunica (`test/fixtures/comunica`) that answers by
the text of the query: answers of every term kind, a fallback, an engine error, no answers. A second stand-in
process sleeps, crashes or prints garbage. The end-to-end test runs a matrix of a `reference` experiment and a SASS
experiment, reports it, and validates the report against the schema.
