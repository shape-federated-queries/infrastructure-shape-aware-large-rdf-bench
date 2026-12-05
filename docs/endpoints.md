# Endpoints

QLever settings default to `group_vars/all.yml` and can be overridden per host in `inventory.yml`:
`qlever_memory_max` (`qlever-server -m`) and `qlever_index_memory` (`qlever-index -m`).

## Cache modes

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

## Deploy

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

