# infrastructure-hosted-large-rdf-bench

Ansible that deploys the [**LargeRDFBench Interoperable Edition**](https://zenodo.org/records/22140177) as 13 **QLever SPARQL endpoints**,
one per node of a **jFed Virtual Wall** experiment.

Each node downloads `rdf_datasets.zip` (5.1 GB, md5-checked), extracts only the dataset it serves,
builds its QLever index, and serves it in a Docker container at

```
http://<wall address>:3002/sparql
```

## Files

- `inventory.yml` — the topology: one host per dataset, named after it, with its wall address and
  port (copy from `inventory.yml.example`, git-ignored).
- `group_vars/all.yml` — global settings: Virtual Wall connection and provisioning, Zenodo URL + md5,
  data directory, dataset → file mapping, QLever image, memory/timeout defaults and cache modes.
- `deploy.yml` — provision the nodes, download the data, index and serve.
- `serve.yml` — restart the endpoints in another cache mode, without provisioning.
- `shapes.yml`, `shapes-progress.yml`, `shapes-results.yml` — start, follow and collect the shape
  generation on the nodes (with `tasks/install_shape_gen.yml` and `files/run_shapes.sh`).
- `bench-check.yml`, `shape-index.yml`, `fedup-summary.yml`, `fedup-progress.yml`, `fedup-results.yml`, `client.yml`,
  `bench.yml`, `bench-progress.yml`, `bench-results.yml` — the benchmark (see [Benchmark](#6-benchmark)),
  with `tasks/install_js.yml`, `tasks/run_progress.yml`, `files/run_fedup.sh` and `files/run_bench.sh`.
- `runner/` — fedbench, the runner and report of the benchmark (TypeScript, Node.js 24).
- `requirements.yml` — Ansible collections needed (`community.docker`, `ansible.posix`).
- `pyproject.toml`, `uv.lock` — the Ansible tooling, pinned with uv (see Prerequisites).
- `script/` — shape generation and verification, a separate uv project run on the nodes (see
  [Shapes](#5-shapes)).

## 1. Prerequisites

- A jFed experiment swapped in with 13 nodes on Ubuntu 20.04, and its **PEM key** at
  `~/.ssh/ilabt.pem` (`chmod 600`). jFed dumps the key under `~/.jFed/tmp/`; copy it once:
  ```bash
  cp "$(ls -t ~/.jFed/tmp/sshKeyUsr*.pem | head -1)" ~/.ssh/ilabt.pem && chmod 600 ~/.ssh/ilabt.pem
  ```
- [uv](https://docs.astral.sh/uv/) on your laptop. Every `make` target runs Ansible through
  `uv run --frozen`, pinned to ansible-core 2.17: the nodes' Ubuntu 20.04 ships Python 3.8, which
  ansible-core 2.20 no longer manages. The system Ansible, if any, is not used.

The playbook expands each node's root disk (one reboot), enables outbound IPv4 (NAT) and installs
Docker.

## 2. Configure

`cp inventory.yml.example inventory.yml` and replace every `nXXX-XXa` placeholder with the wall
address of the node serving that dataset:

```yaml
qlever:
  hosts:
    Affymetrix: { ansible_host: n061-20a.wall2.ilabt.iminds.be, endpoint_port: 3002 }
```

The SSH user, PEM key and bastion are set in the inventory's `vars` (keep them in sync with
`group_vars/all.yml`). QLever settings default to `group_vars/all.yml` and can be overridden per host:

- `qlever_memory_max` → `qlever-server -m`
- `qlever_index_memory` → `qlever-index -m`

## 3. Cache modes

The QLever query-result cache and query timeout depend on `MODE`:

| Mode | Cache | Timeout | Use |
|------|-------|---------|-----|
| `experiment` (default) | off (`-c 0B -k 0`): every run and every query is evaluated cold | 30 min (`-s 1800s`) | federated query experiments |
| `shapes` | on (`-c 4G -k 1000`) | 7 days (`-s 604800s`) | shape extraction |

The `shapes` timeout is long because verification reads each target's triples as one streamed
query, at validation speed; QLever aborts a stream that outlives its timeout, writing an error
message into the JSON (`!!!!>># An error has occurred…`), which fails the run (LMDB, at 30 min).

Each container carries its mode as the label `qlever.mode`, shown by `make health`. Only the
query-result cache and the timeout are controlled; the OS page cache is not dropped.

## 4. Run

```bash
make ping                # all nodes reachable
make deploy              # provision, download, index and serve in MODE (re-runnable)
make serve MODE=shapes   # restart the endpoints in another mode (index reused)
make health              # per container: status, mode, restart count, OOM-killed
make stop                # remove every QLever container (data and indexes are kept)
```

Use another inventory with `make deploy INVENTORY=...`.

`make deploy` is idempotent: the disk is expanded once, the download and extraction are skipped
once the RDF file exists, an index is built only if missing, and a running container is only
recreated when its settings (mode included) or the pulled image change. Indexing the large
datasets takes a while.

## Layout on each node

```
~/data/
├── rdf_datasets.zip
└── <Dataset>/
    ├── <Dataset>.nt | .ttl     # extracted RDF
    └── <Dataset>.index.*       # QLever index
```

The container is named `qlever-<Dataset>`.

## 5. Shapes

`script/` generates [sheXer](https://github.com/weso/shexer) shapes for one dataset from its
endpoint, and verifies that they are **exact**. It is a separate uv project (Python 3.11, sheXer
pinned to a fork with the fixes of weso/shexer#213 and #214, [rudof](https://github.com/rudof-project/rudof)
for validation). Closing the shapes, splitting them into alternatives and building the shape index
happen in another project, from these outputs.

### Targets

A shape generator needs targets: the groups of entities to describe. Every target is a SPARQL
query selecting its focus nodes (`?s`), and gets one shape. The **target family** decides the
groups of IRI subjects:

| Family | Targets |
|--------|---------|
| `authority` | one per IRI authority (`scheme://host`) of the subjects |
| `class_authority` | one per `rdf:type` class, plus one per authority of the subjects without a class |

`class_path` and `path` exist as names but are not implemented yet. Class targets are named
`Class_<local name>`, or `Class_<authority>_<local name>` when two classes share a local name.

Blank-node subjects get their own targets in every family, grouped by incoming predicate: one per
(target, predicate) whose objects include blank nodes, named `Blank_<target>_<predicate>`, found
up to `blank_depth` levels deep (blank nodes of blank nodes). Their shapes are built by sheXer in
file mode on a local extract of their triples, since sheXer cannot select blank nodes on an
endpoint. The referring shape then points at them: `BNode` becomes `@Blank_…`, and `NONLITERAL`
(blank nodes mixed with IRIs) becomes `@Blank_… OR IRI`.

Shapes that are identical up to their label are then merged: the first target in target order
keeps its label, its selector becomes the union of the merged selectors, and references to a
merged label point at it. This repeats until no two shapes are identical. IRI and blank-node
targets are only merged among their own kind.

### Generators

Two generators produce the same shapes for our parameters; `"generator"` in `shapes.json` picks one:

- `shexer`: sheXer itself. It keeps per-instance statistics in Python memory, which does not fit the
  wall nodes for the largest datasets (GeoNames, Affymetrix, DBPedia-Subset, LinkedTCGA-A).
- `shexer_lite` (`script/src/shexer_lite/`): sheXer's rules for our fixed parameters, computed with
  SPARQL aggregates that QLever evaluates on its indexes: per target, predicate and kind of object
  (datatype, class of `rdf:type`, IRI, blank node), how many focus nodes have one and the fewest and
  most a node has; which targets the IRI objects belong to; and the IRI stem. Memory does not grow
  with the dataset in Python. The aggregates are computed once per family and serve every profile.
  The rules, confirmed on sheXer's source and on its outputs, are in
  `script/SHEXER_LITE_PLAN.md`, "sheXer rules". In one case sheXer depends on the endpoint's result
  order (a `baseline` reference where tied shapes only partly cover the objects); shexer-lite then
  writes the first covering shape in target order and says so on stderr.

Everything after generation (blank-node references, merging, statistics, verification) is the same
for both, so a mistake of either generator can only make a run not exact.

### Run

```bash
cd script
uv run --frozen python src/cli.py --dataset SWDFood --endpoint http://localhost:3002/sparql \
  --config shapes.json --out <out> [--targets <targets.json> ...] [--generator shexer|shexer_lite] \
  [--per-predicate] [--verify-only <dir>] [--families <family> ...]
```

`shapes.json` is the same for every node: the shapes namespace (`{dataset}` is substituted), the
target families, the sheXer profiles to run, `blank_depth` and the generator (`--generator`
overrides it for one run). The profiles vary
`detect_minimal_iri` (an IRI stem per shape) and `disable_or_statements` (`OR` between shape
references); the parameters that make the shapes exact (no sampling, every instance compliant,
threshold 0) are fixed. `--targets` reuses a `targets.json` from an earlier run instead of
discovering the targets, once per family. `--per-predicate` makes shexer-lite run its grouped
queries once per predicate of the dataset (`?s <p> ?o` instead of `?s ?p ?o`): QLever ran out of
memory on the latter for LinkedTCGA-E's 57 M focus nodes, even with `VALUES ?p`. The shapes are
the same; on smaller datasets it is 7–45× slower. `--verify-only <dir>` verifies the schemas and
targets an earlier run wrote in `<dir>/<family>/` (an `<out>/<Dataset>` folder) instead of
generating them, recording `verified_from` in the manifest; the merge groups, which those files do
not list, are recovered from the merged targets' `UNION` selectors. `--families` runs only some
families of `shapes.json`; the manifest then lists only their runs.

Output:

```
<out>/<Dataset>/
├── manifest.json                 # source_sha256 (the code version: SHA-256 of src/'s .py files), and per family and
│                                 # profile: generator, exact, targets, timings (rewritten after each
│                                 # verified profile; with shexer_lite the shared aggregates count in the first profile's generation),
│                                 # per_predicate
└── <family>/
    ├── targets.json              # the targets found: label, selector, and origin for blank-node targets
    ├── <profile>.targets.json    # the targets after merging identical shapes
    ├── <profile>.shex            # the shapes (open, one per target after merging)
    └── <profile>.verify.json     # the verification report and statistics
```

### Verification

Generation (sheXer, blank-node shapes, references, merging) only proposes a schema; the written
schema and the merged targets are what get verified. A profile is **exact** iff, against the
endpoint:

- every focus node of every target conforms to its shape made `CLOSED`. Each target's triples are
  streamed from the endpoint (`SELECT ?s ?p ?o`, SPARQL JSON, so literals keep the datatypes
  sheXer saw; first downloaded to a temporary file, since QLever streams left waiting for minutes
  during validation ended cut off) and validated by rudof locally, three chunks at a time in worker
  processes, in chunks of at most 200 subjects (rudof's time per subject grows with the chunk; 200 was
  the fastest on every shape measured), at most 500,000 subjects × triple constraints of the shape
  and at most 100,000 triples per chunk, and at most 600,000 triples validated at once (rudof needs
  about 8 KB per triple), in strict mode, with
  shape references replaced by "any object". With all of a node's triples at hand, `CLOSED` means
  every one of them is matched by the shape. A subject with more triples than a chunk is split over
  several chunks only when its shape holds triple by triple: a `Shape` (possibly `AND` node
  constraints) whose triple constraints are all outgoing and `*`, where each triple either matches
  a constraint or the node fails, in any part as in the whole (LinkedTCGA-M's TCGA-FG-5965, 1,183,349
  triples, would need ~9.5 GB at once); it still counts as one focus node, and as one nonconformant
  node however many parts fail. Any other shape keeps a subject whole, validated alone. A subject
  whose triples are not contiguous in the
  stream fails the run, since it would be validated in parts (detected by comparing the runs of one
  subject in the stream with the target's `COUNT(DISTINCT ?s)`, in constant memory);
- every shape reference holds: for each `p @S1 OR … OR <node kinds>` of a shape, no object of `p`
  is outside the focus nodes of every `Si` and of none of the node kinds (one SPARQL count per
  reference). Since every focus node of `Si` is verified against `Si`, this implies ShEx
  conformance; it is stricter only for objects that conform to `Si` without being selected by it;
- every triple has a subject selected by some target: IRI subjects by an IRI target, blank-node
  subjects by a blank-node target. Blank nodes deeper than `blank_depth` stay uncovered.

QLever writes xsd:double values as `xsd:decimal` in its JSON results, in exponent form when small
(`"-2.5354e-05"`), which is no valid xsd:decimal; the verifier rewrites those to the plain form of
the same value before validation (11 literals of LinkedTCGA-A). rudof also rejects a valid
`xsd:decimal` beyond 2^96 − 1 (`"1234567890098763328205013702550061318144.0"` on one DBPedia-Subset
node); the verifier gives rudof `"0"` instead, since the shapes constrain only the datatype of a
literal, never its value.

`verify.json` also reports, without affecting exactness: the merge groups, the number of IRI
entities selected by two or more targets, the IRI stems of `detect_minimal_iri` (marked `broad`
when only a scheme or a scheme and an authority), and the (shape, predicate) pairs that admit an
IRI without a shape reference, i.e. joins the index does not type.

The CLI first generates and writes the schemas of every family and profile, then verifies them, so
every `.shex` is available long before verification ends (a profile is verified once its
`verify.json` exists). The local validation of a target, the costly step, depends only on its
selector and its shape without references, which profiles often share (`baseline` and
`or_classes` differ only in references); it is computed once and reused, as are the coverage and
overlap counts for the same set of targets. The reference checks always run per profile. Each
target's report says whether its validation was reused (`reused_validation`), and
`endpoint_requests` counts the requests actually made.

rudof does not query the endpoint itself: over an endpoint it sends one GET request per focus node,
which exceeds QLever's ~8 KB URL limit for shapes with many predicates, would take weeks on the
largest datasets, and does not enforce `CLOSED`. QLever's TSV and `CONSTRUCT` outputs are not used
either: they abbreviate typed literals and disagree with its JSON output (e.g. `xsd:int` in JSON
is a bare integer, i.e. `xsd:integer`, in `CONSTRUCT`).

### Demo

`script/demo/` holds four small KGs modelled on SWDF, GeoNames, LinkedTCGA and DBpedia.
`demo/run_demo.py` runs the CLI on each with both generators, and shexer-lite also with
`--per-predicate`, served by a local QLever on ports 7021–7024, and checks against exact expected
results: every run exact in all three, the targets per run, identical schemas (up to constraint and
`OR` order) and targets in all three, the blank-node targets, shape and
`@Blank_… OR IRI` reference of GeoNames, the DBpedia merge, the statistics, and negative controls
(a missing predicate, a wrong datatype, a broken shape reference, a blank target that selects
nothing, dropped targets). It exits non-zero on any mismatch. `demo/out/` (sheXer),
`demo/out-lite/` (shexer-lite) and `demo/out-lite-per-predicate/` are the CLI's output, rewritten
by every run.

Checks: `uv run --frozen mypy` and `uv run --frozen ruff check` in `script/`.

### On the wall

Each node generates the shapes of its own dataset from its local endpoint, detached in `screen`
so the run survives your laptop disconnecting:

```bash
make shapes              # build script/'s Docker image, serve QLever in shapes mode, start the run
make shapes-progress     # per node: DONE, FAILED (exit code), running or not started + last log lines
make shapes-results      # fetch every DONE node into results/shapes/<Dataset>/, serve it in experiment mode
```

`LIMIT=<Dataset>[,<Dataset>...]` restricts any of the three to some nodes, e.g.
`make shapes LIMIT=SWDFood`. `make shapes-results` collects only the nodes whose run is `DONE`;
the others stay in shapes mode and are collected by a later call. Running `make shapes` again on
a finished node starts a new run that overwrites its output, so fetch first.
`shexer_lite_per_predicate: true` on a host in `inventory.yml` (default `false` in
`group_vars/all.yml`) runs it with `--per-predicate`; it is set on LinkedTCGA-E and LinkedTCGA-M.
`shapes_verify_only: <folder on the node>` and `shapes_families: "<family> ..."` pass
`--verify-only` and `--families` (both empty by default). `run_shapes.sh` moves the previous output
aside to `~/shapes/<Dataset>.<timestamp>`, so `shapes_verify_only` names such a folder.

The run happens in a Docker image built on each node from `script/Dockerfile` (uv, Python 3.11
and the dependencies locked in `script/uv.lock`): pyrudof's Linux wheels need glibc 2.34, newer
than the nodes' Ubuntu 20.04 has. The container uses the host network to reach the local
endpoint and writes its output as your user.

On each node: the copy of `script/` the image is built from in `~/shape-gen/`, the output in `~/shapes/<Dataset>/`, the log in
`~/shapes.log` and the `DONE` / `FAILED` marker in `~/shapes-status/`. `results/shapes/<Dataset>/`
holds the output tree above plus `run.log`.

## 6. Benchmark

Runs the simple and complex LargeRDFBench queries (S1–S14, C1–C10, `bench_query_prefixes`), unchanged, with
stock Comunica, FedUP and SASS (with its stages) over the 13 endpoints, and checks the answers against the official
results. The large data queries (B1–B8) are left out. Every heavy step runs on
the wall, detached in `screen` with `DONE` / `FAILED` markers, so the laptop can be closed between
starting a run and fetching it.

The experiments are every shape family × profile of `results/shapes-official` (`bench_families`,
`bench_profiles` in `group_vars/all.yml`): 2 × 4 = 8. `EXPERIMENTS=<family>/<profile>[,...]`
restricts `bench-check` and `bench`. The engines that do not depend on the shapes (stock, FedUP) run
once; the SASS engines (`sass-s1`, `sass-s12`, `sass`, `sass-noask`) run per experiment.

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
| Run: the engines, with the committed shape indexes and their ASK reach, and the report | the client, detached | `make bench` |
| Follow it: the pairs done, the timeouts, the errors and a rough end time; fetch what it has produced so far, with a report of it | laptop | `make bench-progress`, `make bench-partial` |
| Fetch the report, the `run.json` files, the timings, the log and the ASK reach | laptop | `make bench-results` |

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

The client is the 14th node of the slice (`n084-11`), the `client` group of `inventory.yml`. `make
ping LIMIT=bench-client` checks it is reachable. `make bench` and `make dry-run` first check that
every endpoint serves in experiment mode (`make serve MODE=experiment`) and answers from the client
(`make endpoints-check`), then restart every endpoint before the run starts.

A query that exceeds its timeout is killed, and QLever may go on evaluating the requests of the killed
process, slowing down the next queries. After every timed-out query, the run therefore restarts every
endpoint and waits until each answers (`files/restart_endpoints.sh`, fedbench `--after-timeout`), and
stops if it cannot. The client restarts them with its own key (`~/.ssh/bench_restart`, made by `make
client`), which every endpoint node authorizes for one forced command only, the restart of its QLever
container.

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
  - `timings.jsonl`: one JSON line per step, with its time and exit code (each set of runs, the
    report);
- `~/bench.log` and the `DONE` / `FAILED` marker (the number of failed steps) in `~/bench-status/`.

`make bench-partial` fetches what the running run has produced so far into
`results/bench/<stamp>-partial/`, replaced at every call, with a report of the pairs done. `make
bench-results` fetches the latest run into `results/bench/<stamp>/`, without the raw outputs
(every answer of every run), which stay on the client unless `bench_fetch_raw: true`.

`results/shapes-official/`, `results/shape-index-official/` and `results/summaries/` can be
versioned; the other results, the logs and the archives are git-ignored.

### Timings

| What | Where |
|------|-------|
| Shape generation and verification | `results/shapes-official/<Dataset>/manifest.json` (`generation_seconds`, `verification_seconds`; generation is null for the runs that were only verified) |
| FedUP summary, per dataset | `results/summaries/fedup-h0.timings.json` |
| ASK reach (and its failed queries, `si:errors`), runs, report | `results/bench/<stamp>/timings.jsonl` |
| Engine creation, planning, execution, per query | `results/bench/<stamp>/report.json` |

### Runner

[`runner/`](runner/README.md) is fedbench, the runner and report, a TypeScript project run by
Node.js 24: one Node process per (engine, query), its answers checked against the official results
the way `result_analysis_large_rdf_bench` does, and a JSON report. The official results of C1, C4,
C5 and C9 do not exist, and these queries have a LIMIT, so they are checked against the number of
stock answers.
