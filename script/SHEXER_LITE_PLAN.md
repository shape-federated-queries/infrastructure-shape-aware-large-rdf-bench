# Plan: shexer-lite, sheXer's exact shapes computed by SPARQL aggregates

For a Claude session working in auto mode in this repository. Read this whole file, then the files in
"Read first", before changing anything.

## Goal

sheXer cannot generate shapes for the large LargeRDFBench datasets on the 15.6 GB wall nodes: it keeps
per-instance statistics in Python memory. GeoNames (108 M triples, 7.5 M subjects) was still generating its
first shape after 15 hours with 32 GB of swap; Affymetrix, DBPedia-Subset and LinkedTCGA-A froze their nodes.

**shexer-lite** produces the shapes sheXer produces with our fixed parameters, but computes them with SPARQL
aggregates that QLever evaluates on its indexes, so memory does not grow with the dataset. It is a second
**generator**, chosen by a parameter; everything after generation (blank-node shapes, references, merging,
statistics, **verification**) stays the same.

## Soundness (the key requirement)

The soundness argument does not change, and must not:

- A generator only **proposes** a schema. The verifier (`src/verify.py`, unchanged) decides `exact` on the
  written schema and the merged targets: every focus node conforms to its CLOSED shape, every reference holds,
  every triple is covered. See README "Verification".
- So a bug in shexer-lite can only make a run **not exact**, never make a wrong index pass. Do not weaken,
  skip or special-case the verifier for shexer-lite.
- shexer-lite reads the same SPARQL JSON view as the verifier (`select_rows` / `select_column` in
  `src/sparql.py`), so datatypes agree by construction (QLever's JSON gives `xsd:int` for source
  `xsd:integer`; keep it, do not "fix" it).
- Never parse literal values (dates, numbers) in Python: work with datatype IRIs and lexical forms only.
  (rdflib inside sheXer fails on `"-0047-08-02"^^xsd:date`; shexer-lite must not depend on value parsing.)

## Read first

- `script/PLAN.md`: context, decisions, findings and working rules of the previous phase (all done).
- `README.md` section 5 "Shapes": targets, run, output layout, verification, demo.
- `script/src/cli.py` (`_run_family`: lines with `Shaper(...)` and `blank_shape(...)` are the two places
  sheXer is called), `src/shexer_params.py` (our fixed sheXer parameters and the 4 profiles),
  `src/targets.py`, `src/blank_shapes.py`, `src/merge.py`, `src/verify.py`, `src/sparql.py`, `src/config.py`.
- `script/demo/run_demo.py` and `script/demo/*/data.ttl`.
- The sheXer source (our fork, pinned in `script/pyproject.toml`), installed in
  `script/.venv/lib/python3.11/site-packages/shexer/`.

## Settled decisions (do not reopen)

- **Language: Python**, in this uv project (`script/`), same style and checks. The work is in SPARQL; the
  Python part formats rows.
- **Location:** a package `script/src/shexer_lite/` (imported as `shexer_lite`, like the flat modules in
  `src/`).
- **A parameter:** `shapes.json` gets `"generator": "shexer"` or `"shexer_lite"` (required key, validated in
  `src/config.py` like the others), and `src/cli.py` gets `--generator` to override it for one run. The
  manifest records the generator of each run. `"shexer"` keeps today's behaviour exactly.
- **Same shapes as sheXer:** shexer-lite reproduces sheXer's output for our parameters, up to the order of
  constraints and of `OR` members. Any case where this is impossible or very costly is a STOP point (see
  below), not a silent deviation.
- **Same targets, same pipeline:** shexer-lite takes the targets from `targets.py` (or `--targets`) and
  produces, per profile, the ShExC that `Shaper.shex_graph` returns today for the IRI targets, plus the blank
  shapes that `blank_shape` returns for blank targets. `with_blank_shapes`, `merged`, the statistics and the
  verifier are then applied unchanged.
- **Same output layout** (`<out>/<Dataset>/<family>/<profile>.shex` etc.).

## What sheXer produces with our parameters (observed on the 5 finished datasets)

Parameters (from `src/shexer_params.py`): no sampling (`instances_cap=-1`), `all_instances_are_compliant_mode`,
threshold 0, `allow_opt_cardinality=False`, `disable_exact_cardinality=True`, comments disabled. Profiles vary
`detect_minimal_iri` (IRI stem) and `disable_or_statements` (`OR` of references).

Per target T, per predicate p used by T's focus nodes, per **value kind** k of p's objects, one triple
constraint `p k card`:

| Objects of p | sheXer writes |
|---|---|
| literals of datatype D (no tag) | `<D>` (`xsd:string` for plain literals) |
| language-tagged literals | `rdf:langString` |
| `rdf:type` values | one constraint **per class C**: `rdf:type [ <C> ] card` |
| IRIs that are focus nodes of a target | `@:S`, or `@:S1 OR @:S2 …` in the `or_classes` profiles |
| other IRIs | `IRI` |
| blank nodes / blank nodes mixed with IRIs | `BNode` / `NONLITERAL` (then rewritten by `with_blank_shapes`) |

- Several kinds for one predicate give several constraints (e.g. `ical:dtstart` with a reference and an
  `xsd:dateTime` constraint in SWDFood).
- **Cardinality:** only none (exactly 1), `+` or `*`; never `?` or `{m,n}`. With `c(s)` = number of objects of
  kind k for focus node s (0 if none): `*` if some focus node has `c(s) = 0`; none if every `c(s) = 1`; `+`
  otherwise.
- **`iri_regex` profiles:** `:S [ <stem>~ ] AND { … }`; the stem is a prefix of every focus node, ending at
  `/` or `#` as observed. Hint: the longest common prefix of a set of strings is the longest common prefix of
  its lexicographic `MIN` and `MAX`, i.e. one aggregate.
- Reference outputs (sheXer, all 8 runs exact, with the targets used): `results/shapes-partial/<Dataset>/`
  for SWDFood, NYT, ChEBI, DrugBank, KEGG (`results/` is git-ignored; the files are on this machine). Each run
  folder has `targets.json` (reusable with `--targets`), `<profile>.shex`, `<profile>.targets.json`,
  `<profile>.verify.json`.

## sheXer rules (Task 0, confirmed 2026-11-20)

Read from the fork's source (`core/profiling/strategy/abstract_feature_direction_strategy.py`,
`core/shexing/strategy/abstract_shexing_strategy.py`, `core/shexing/strategy/minimal_iri_strategy/`) and
checked with an in-memory simulation of these rules against every IRI shape of the 5 reference datasets
(both families, all 4 profiles, 40 runs, after normalising the blank-node rewrites and merges): **0 differences**.

Notation: T a target with N focus nodes; for focus node s, predicate p and key k, c(s) = number of objects of p
with key k (0 if none).

1. **Keys.** `rdf:type` objects: key = the class IRI. Other literals: key = the JSON datatype (`xsd:string` without
   one, `rdf:langString` with a language tag). IRIs: `IRI`; blank nodes: `BNode`. An IRI or blank object also
   counts once under `NONLITERAL`, once under every target it is a focus node of (`@S`), and under `UNSHAPED` if
   it is in no target.
2. **Cardinality of a key** (literal keys, `rdf:type` classes, and the node-kind constraint below):
   `*` if some focus node has c(s) = 0; otherwise none if every c(s) = 1, else `+`. (`rdf:type` classes: `*` or
   none.) A node with p but no object of key k counts as c(s) = 0.
3. **Literals and `rdf:type`:** one constraint per (p, key), never merged with anything.
4. **IRI and blank objects of p** give a single constraint. The *general* kind is `IRI` if p has no blank object
   on T, `BNode` if it has no IRI object, else `NONLITERAL`; its cardinality is rule 2 over the IRI and blank
   objects together. Literals of the same p stay separate constraints (rule 3).
   - No object of p is in a target: the general kind.
   - `or_classes` profiles: if every IRI/blank object of p is in some target (no `UNSHAPED`): `@S1 OR … OR @Sn`
     over **all** targets containing at least one object, with the general cardinality. Otherwise the general kind.
   - `baseline` profiles: the shapes S are ranked by the number of focus nodes having at least one object in S.
     The first-ranked S is written iff it contains every IRI/blank object of p (sheXer compares the count
     histograms of S and of the general kind, which, since S's objects are a subset, means equal per node);
     otherwise the general kind. **Ties:** if all top-ranked shapes contain every object, sheXer takes the first
     in shape-map (target) order. This is deterministic, and it happened in SWDFood: `isSubEventOf` →
     `Class_data.semanticweb.org_ConferenceEvent`, not `Class_swrc.ontoware.org_ConferenceEvent`.
     If the top-ranked shapes tie but **only some** contain every object, the outcome depends on the order in
     which sheXer first meets objects of each shape (endpoint result order), so it **cannot be reproduced from
     aggregates**. It occurs in none of the 40 reference runs. shexer-lite writes the first, in target order, of
     the top-ranked shapes that contain every object (a choice sheXer can also make, see the decision below).
   - Blank objects are never in an IRI target, so with a blank object the result is always the general kind
     (`BNode` / `NONLITERAL`), later rewritten by `with_blank_shapes`.
5. **IRI stem (`detect_minimal_iri`):** L = longest common prefix of the IRIs of all focus nodes (a single node:
   the node itself). The stem is L cut after its last `:`, `/` or `#`. There is no stem if L has none of these, if
   the cut prefix is shorter than 3 characters, or if it starts with `http` and is shorter than 8 characters
   (`http://` gives none, `https://` gives `https://`).
6. **Empty shapes:** a shape with no constraint is removed, together with the constraints pointing at it. This
   cannot happen for an IRI target (its selector requires a triple), only for a blank target whose focus nodes
   have no triples (`blank_shape` then raises `KeyError`).
7. **Blank-target shapes (file mode, `blank_shape`):** the same rules with the blank target as the only target.
   Its focus nodes are skolemized IRIs, so an object that is a focus node of the same blank target counts as an
   `IRI` in `@Blank_…`, and other IRI objects are `IRI`. The `urn:skolem:` stem is stripped.
8. Not reproduced, since it only makes sheXer fail: rdflib parsing of literal values (`"-0047-08-02"^^xsd:date`,
   Jamendo's `^^`) and an `rdf:type` object that is a literal (sheXer reads `.iri` on it).

**Datatypes (decided by the user, 2026-11-20):** QLever's `DATATYPE()` differs from its JSON only for
floating-point numbers. Probed with `VALUES` constants and confirmed on NYT (3,574 literals): `xsd:double`,
`xsd:decimal` and `xsd:float` are all stored as one double, which JSON writes as `xsd:decimal` and `DATATYPE()`
gives as `xsd:double`. All integer types are `xsd:int` in both. Other datatypes are unchanged in both. Both come
from the same stored value, so shexer-lite maps `DATATYPE()` to the JSON datatype with a fixed table
(`xsd:double` → `xsd:decimal`, everything else unchanged). If QLever behaves differently, the verifier reports the
run as not exact.

**Mixed baseline tie (decided by the user, 2026-11-20):** write the first, in target order, of the tied shapes
that contain every object (rule 4), and record the case.

## Working rules (from the user, mandatory)

- Work autonomously through the tasks below; stop only at the STOP points and when a design choice is not
  settled here. When you stop, give options and a recommendation.
- Match the existing style: frozen dataclasses, docstrings on public functions, `Final` constants, type
  hints, `json_input` helpers. Comments must be accurate. No unrequested features, error handling or
  abstractions. Do not reformat or restructure code beyond the task.
- Checks for `script/`: `uv run --frozen mypy` (strict), `uv run --frozen ruff check`,
  `uv run --frozen ruff format`, and real runs (the demo). No pytest for `script/`.
- Every check in the demo asserts exact expected values, never only lengths or "contains".
- If something you implement is incomplete or wrong, say so explicitly.
- **Work on the branch `shexer-lite`**, never on `main`. Before anything else: check that `git status` is
  clean on `main` (the user commits the current state first); if it is not, STOP. Then
  `git switch -c shexer-lite`. **Do not commit, and do not push**, merge or rebase: leave every change
  uncommitted in the working tree; the user reviews `git diff` and commits.
- **Wall nodes:** read-only only. You may run read-only SPARQL queries against the endpoints (through
  `ansible <Dataset> -i inventory.yml -m script -a <script>` or an SSH tunnel with the inventory's SSH
  settings). Do not run `make shapes`, `make shapes-results`, `make serve`/`deploy`, do not stop runs, do not
  restart QLever, do not change any node. Deploying is the user's call.
- Never send the user's personal details to external services.

## Environment

- Local mini QLevers for the demo: ports 7021–7024 (SWDF, GeoNames, LinkedTCGA, DBpedia), served from
  `results/mini-qlever/<Dataset>/` with a restart policy. Run the demo with
  `cd script && uv run --frozen python demo/run_demo.py` (exit 0 = all checks pass).
- Wall endpoints: QLever on each node at `http://localhost:3002/sparql`, hosts in `inventory.yml` (host name
  = dataset). QLever's memory limit is 10 GB per query (`qlever_memory_max` in `group_vars/all.yml`).
- QLever facts that matter: GET URLs over ~8 KB fail (use POST, as `sparql.py` does); `ORDER BY` blocks
  streaming; an unordered join still returns each subject's triples contiguously; TSV and CONSTRUCT outputs
  abbreviate or change datatypes, so use SPARQL JSON only.

## Known problems to keep in mind

- **QLever memory:** a query computing `REPLACE(STR(?s), …)` over every triple before `DISTINCT` hits the
  10 GB limit on LinkedTCGA-E/M (345 M triples). Computing it over `SELECT DISTINCT ?s` first works (89 s on
  LinkedTCGA-E). The authority selectors in `targets.py` have the same per-triple form (Task 4).
- **LMDB:** QLever returned JSON that ijson rejects (`invalid character inside string`), probably an
  unescaped control character in a literal (Task 4).
- **Jamendo:** sheXer fails on a literal whose text contains `^^`. shexer-lite reads JSON terms, so it should
  not have this problem; check it (Task 6).

## Tasks

### Task 0. sheXer's rules (read-only) — DONE 2026-11-20, see "sheXer rules"

Read the sheXer source and confirm, on the reference outputs and the demo, the rules this plan does not
fix yet. Write the confirmed rules into a "sheXer rules" section of this file.

1. When an IRI object gets `@:S` and when `IRI`: objects that are focus nodes of one target, of several
   targets, of no target, and mixes of these within one predicate, in both the baseline and `or_classes`
   profiles. In the baseline profile, which shape is chosen for objects in several targets.
2. When IRIs and blank nodes share one constraint (`NONLITERAL`) and when literals are split from them.
3. The exact cardinality rule (confirm the one above, including a node that has p but no object of kind k).
4. The exact IRI-stem rule of `detect_minimal_iri` (which nodes, where the prefix is cut, what happens with a
   single focus node or no common prefix beyond the scheme).
5. How `rdf:type` is handled (per-class value sets, cardinality), and anything else special-cased for the
   instantiation property.
6. Anything else in the output not covered above (e.g. empty shapes, shapes for targets without triples).

STOP if a rule depends on iteration order or something not reproducible from aggregates.

### Task 1. Measure the aggregates on a large endpoint (read-only) — DONE 2026-11-20

GeoNames `authority` (7,479,714 focus nodes, old per-triple selector, cold-ish shapes-mode QLever): count + MIN/MAX
153 s; per-key aggregate 928 s; reference query 286 s (highest sampled QLever memory 6.8 GB); a stem check is one
more selector scan (~150 s). All within the 10 GB limit. But see "Findings during execution": the first CLI run
then failed on the key query (`Tried to allocate 1.1 GB, but only 850.1 MB were available`).


On GeoNames (its sheXer run was stopped by the user; its QLever is up, in shapes mode, with 15 GB free and
64 GB of swap), run by hand the queries Task 2 will need for its largest target (`authority`: one target,
7.5 M subjects, 108 M triples), e.g.:

```sparql
SELECT ?p ?kind (COUNT(*) AS ?nodes) (MIN(?n) AS ?min) (MAX(?n) AS ?max) WHERE {
  SELECT ?s ?p ?kind (COUNT(?o) AS ?n) WHERE { { <target selector> } ?s ?p ?o BIND(<kind of ?o> AS ?kind) }
  GROUP BY ?s ?p ?kind
} GROUP BY ?p ?kind
```

plus the reference query (which targets the IRI objects of each predicate belong to) and the stem query.
Record time and whether they fit QLever's 10 GB. If they do not: STOP with the measurements and a proposal
(e.g. one query per predicate).

### Task 2. `src/shexer_lite/` — DONE 2026-11-20

As implemented: `shexer_lite.facts` (queries: `target_facts(endpoint, targets)`, `blank_target_facts(endpoint,
target)` -> `TargetFacts`, profile-independent, so computed once per family) and `shexer_lite.schema` (rules:
`shexc(profile, facts, shapes_namespace)` and `blank_declaration(profile, facts)`). `sparql.select_values` was added
(several plain-valued columns). **Every query involves one target's selector, or two for the references (per pair
of targets), never a UNION of selectors** (see findings). Deviation: a blank object that is itself a focus node of
the same blank target is `BNode`, where sheXer (skolemized focus nodes) would write `@Blank_…`; not seen in any
dataset.


A function producing, for one profile, the ShExC of the IRI targets (what `Shaper(...).shex_graph(...)`
returns in `_run_family`), and one producing a blank target's shape (what `blank_shape` returns), with the
rules of Task 0, from aggregates over `select_rows` / `select_column`. Present the public functions' signatures
and the query design in your report.

### Task 3. Equivalence with sheXer on the 5 finished datasets — DONE 2026-11-20: 0 differences

All 40 runs (SWDFood, NYT, ChEBI, DrugBank, KEGG; both families; 4 profiles) on the reference `targets.json`: the
schema after `with_blank_shapes` and `merged` is canonically identical to sheXer's, and the merged targets are
identical; the demo's 32 runs too. Aggregate time once per family (via an SSH tunnel) vs sheXer's 4 profiles:
ChEBI 17 s vs 1,971 s, KEGG 8 s vs 1,022 s, NYT 3 s vs 558 s, DrugBank 16 s vs 588 s; but SWDFood 456 s vs 424 s
and 920 s vs 284 s (pairwise reference queries for 196 / 103 targets).


For SWDFood, NYT, ChEBI, DrugBank, KEGG and all 8 runs: run shexer-lite on the same targets (the reference
`targets.json`) against the wall endpoint (read-only), and compare its schema, after `with_blank_shapes` and
`merged`, with the reference `<profile>.shex`, canonically (parse both to ShExJ with rudof, strict, `base` =
shapes namespace; sort unordered lists like `merge._canonical`). Goal: **zero differences**. Report every
difference with its cause; each one is either a shexer-lite bug (fix it) or a STOP point.

### Task 4. Query fixes

4.1 DONE 2026-11-20: discovery and selectors compute the authority over `SELECT DISTINCT ?s` first; same labels and
nodes on the demo (and the reference datasets, see the report). 4.2 DONE 2026-11-20: **not a literal.** The rejected
bytes are QLever's `!!!!>># An error has occurred while exporting the query result … Operation timed out.`, appended
to a stream that outlives `-s 1800s`: the verifier reads its stream at rudof's pace. Confirmed by reading an LMDB
stream slowly (ended after 1,860 s with that message). Fix chosen by the user (option A): a per-mode timeout,
`shapes` mode 604800 s (`group_vars/all.yml`), not deployed.


1. `targets.py`: authority discovery and authority selectors compute the authority over distinct subjects,
   not over every triple. The selected nodes must be exactly the same; check on the demo and on the 5
   reference datasets (same `targets.json` content except selector text).
2. LMDB: find the literal QLever serializes as invalid JSON (read-only queries). STOP with the finding and
   options before changing how JSON is read (it affects the verifier's input, hence soundness).

### Task 5. The `generator` parameter and the demo — DONE 2026-11-20 (demo: 40 checks, exit 0)

1. `src/config.py`, `shapes.json`, `src/cli.py`: the `generator` parameter and `--generator` override, as
   settled above; the manifest records it.
2. Demo: run the CLI with both generators on the 4 mini datasets; check exact values: every run exact with
   both, and the same schemas (canonical) and targets with both. Keep all existing checks passing.
3. README section 5: the generator parameter and what shexer-lite is; `PLAN.md`/this file: mark tasks done
   with deviations.

### Task 6. Experiment on the datasets sheXer could not do — PARTIAL 2026-11-20, from this machine, timeout 1800 s

- GeoNames `authority`: discovery 13 s, aggregates 13.6 min (QLever ≤ 7.6 GB sampled, CLI 0.9 GB);
  `baseline.shex` written; verification cut by QLever's timeout after ~34 min (not exact, unknown).
- Jamendo `authority`: generation ~11 s (past sheXer's `^^` failure). Verification per target: artlibre.org 92
  nodes and www.jamendo.com 125,948 nodes conform, 0 broken references; dbtune.org's stream cut by the timeout
  after 2,261 s (jamendo.com's lasted 2,402 s and completed: the timeout cuts a result still being computed).
- LMDB, LinkedTCGA-M, LinkedTCGA-E: not run; verification needs the new timeout deployed.


Run the CLI with `--generator shexer_lite` from this machine against the wall endpoints (read-only, through an
SSH tunnel to the node's `localhost:3002`), output under `results/shexer-lite-experiment/`, **starting with
GeoNames** (`authority` family, `baseline` profile first). Record per run: generation and verification time,
peak memory of the CLI, exact or not (and why not). Then, as time allows and in this order: Jamendo (does it
get past sheXer's `^^` literal failure?), LMDB (after Task 4.2), LinkedTCGA-M, LinkedTCGA-E. Do not touch
Affymetrix, DBPedia-Subset and LinkedTCGA-A unless they answer again and the user says so (their sheXer runs
froze the nodes). If one run takes more than ~2 hours, stop it and report its progress instead.

### Task 7. Readiness report — DONE 2026-11-20 (in the session)

Do not deploy. Report to the user: what is done, the equivalence results, the Task 1 measurements, the Task 6
experiment results, any STOP points still open, and what deploying would take (rebuild the image,
`make shapes LIMIT=…` with `"generator": "shexer_lite"`).

## Findings during execution (2026-11-20)

- **QLever's memory explodes with UNION branches**, beyond `-m`: on the tiny SWDF demo, a query with 50 selector
  branches took 7.7 GB and was OOM-killed; with 205 targets in one query, the SWDFood node's QLever reached 15.9 GB
  and was OOM-killed by the kernel (restarted by its restart policy; node not rebooted). Decided by the user:
  one target per query, references per pair of targets. A chain of MINUS keeps memory flat but slows quadratically
  and got HTTP 429 at 205. "Unshaped" (an object in no target) is therefore computed from the counts, or, when
  several targets each hold part of a predicate's objects, by fetching the objects outside the largest one and
  dropping those found in the others (`VALUES` chunks of 1,000): the one step whose memory depends on the data.
- **QLever's `DATATYPE()`** differs from its JSON for floating-point literals (see "Datatypes").

## Out of scope (separate decisions for the user)

- **Verification speed:** verification streams every triple through rudof on one core (ChEBI ~17 min per
  profile); LinkedTCGA-E (345 M triples) could take days. Validating chunks in parallel is a separate task.
- Node changes (swap, memory, reboots) and deployment.
