# Shape-aware source selection on LargeRDFBench

Runs the LargeRDFBench queries (simple and complex) over 13 QLever SPARQL endpoints, one per dataset, on a jFed
Virtual Wall experiment, with stock Comunica, FedUP and SASS, the shape-aware source selection, and reports whether
each engine returns the official answers, with its time and HTTP requests. Every step is a `make` target that runs
Ansible from the laptop; the long steps run detached on the wall.

## Prerequisites

- A jFed experiment with **14 nodes** on Ubuntu 20.04: 13 endpoints and a benchmark client. Its PEM key at
  `~/.ssh/ilabt.pem` (`chmod 600`); jFed dumps it under `~/.jFed/tmp/`:
  ```bash
  cp "$(ls -t ~/.jFed/tmp/sshKeyUsr*.pem | head -1)" ~/.ssh/ilabt.pem && chmod 600 ~/.ssh/ilabt.pem
  ```
- [uv](https://docs.astral.sh/uv/) on the laptop: every target runs a pinned Ansible through `uv run --frozen`.
  [Bun](https://bun.sh/) too, to rebuild the shape indexes (`make shape-index`).
- `cp inventory.yml.example inventory.yml`, then put the wall address of each node in place of its `nXXX-XXa`, and
  your wall user in place of `brtamuge` (`ansible_user` and the bastion). Check with `make ping`.

## Reproduce

The shapes, the shape indexes with their ASK reach, and the FedUP summary are committed, so a run needs only:

| Step | Command | Time |
|------|---------|------|
| Serve the 13 endpoints: download the data (Zenodo, md5-checked), index, serve | `make deploy` | hours, once |
| Provision the client: Comunica and fedbench, at their pinned commits | `make client` | 30 min, once |
| Restart the endpoints and check each answers from the client | `make endpoints-restart` | minutes |
| Dry run: 2 experiments, S1 and C4, one measured run | `make dry-run` | under an hour |
| The run: 4 experiments (the `authority` shapes), 24 queries, 8 engines, 10 measured runs | `make bench` | days |
| Follow it; fetch what it has produced so far | `make bench-progress`, `make bench-partial` | |
| Fetch the results into `results/bench/<stamp>/` | `make bench-results` | |

To also regenerate what is committed, before the run:

| Step | Command |
|------|---------|
| Generate and verify the shapes on every node (days), fetch them | `make shapes`, `make shapes-results` |
| Build the shape indexes | `make shape-index` |
| Compute the FedUP summaries, fetch and merge them | `make fedup-summary`, `make fedup-results` |
| Compute the ASK reach of every shape index, fetch it | `make ask-reach`, `make ask-reach-results` |

Each detached step has a `-progress` target. Every target is described in the [Makefile](Makefile); the settings,
with the pinned commits and versions, in [`group_vars/all.yml`](group_vars/all.yml).

## Results

| What | Where |
|------|-------|
| Official shapes, verified exact | `results/shapes-official/` |
| Shape indexes, with their ASK reach and its timings | `results/shape-index-official/` |
| FedUP summary | `results/summaries/` |
| A run: the report, every answer and time, provenance | `results/bench/<stamp>/` ([report schema](runner/schema/report.schema.json)) |

## More

- [Endpoints](docs/endpoints.md): cache modes, deployment, layout on the nodes.
- [Shapes](docs/shapes.md): generation and verification of the shapes.
- [Benchmark](docs/benchmark.md): the steps in detail, the client, the restart before each query, the timings.
- [fedbench](runner/README.md): the runner and the report.
