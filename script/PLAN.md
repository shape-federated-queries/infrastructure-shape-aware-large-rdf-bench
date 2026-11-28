# Plan: blank-node shapes, merging identical shapes, class labels

Implementation plan for `script/` (shape generation and verification). It is written for an
implementer who has not seen the discussion that led to it.

## Context

`src/cli.py` generates, for each dataset endpoint (QLever), one ShEx shape per *target* with sheXer,
then verifies that the shapes are *exact* (`src/verify.py`):

- `verify_target` streams the triples of the target's focus nodes from the endpoint
  (`sparql.select_rows`: `SELECT ?s ?p ?o`, SPARQL JSON parsed with `ijson`, terms rewritten as
  Turtle), cuts them into chunks of `CHUNK_SUBJECTS` subjects (`_subject_chunks`, which fails if a
  subject's triples are not contiguous), and validates each chunk with rudof **locally**, in strict
  mode, against the shapes made `CLOSED` with every shape reference replaced by "any object"
  (`without_references`). rudof never queries the endpoint.
- `broken_references` checks each reference `p @S` of a shape over SPARQL: no object of `p` lies
  outside the focus nodes of `S`. Together with every focus node of `S` conforming to `S`, this
  implies ShEx conformance. `_referenced_shapes` accepts a reference or a `ShapeOr` of references
  only; any other non-`NodeConstraint` value expression raises `NotImplementedError`.
- `coverage` counts the triples whose IRI subject no target selects (`uncovered_triples`) and the
  blank-subject triples (`blank_subject_triples`, reported only).
- A profile is exact iff every target has `nonconformant == 0` and all `broken_references` are 0, and
  `uncovered_triples == 0`.

Why: rudof over an endpoint sends one GET per focus node (QLever's ~8 KB URL limit, weeks on the
largest datasets, and no `CLOSED`). QLever's TSV and `CONSTRUCT` outputs abbreviate typed literals
and do not agree with its JSON output (`xsd:int` in JSON is a bare integer, i.e. `xsd:integer`, in
`CONSTRUCT`); the shapes are built by sheXer from the JSON view, so **every extract of data must come
from `select_rows`**, never from TSV or `CONSTRUCT`.

The shapes form a *shape index* used for federated source selection, which is only sound if the
index describes **every** triple and links every join.

`demo/run_demo.py` runs the CLI on four mini datasets (`demo/<Dataset>/data.ttl`, served by local
QLevers on ports 7021–7024) and checks exact expected values. It is the test suite: run it after
every task (`cd script && uv run python demo/run_demo.py`).

Three problems were found in the demo output (`demo/out/`):

1. **Blank-node subjects are not described.** GeoNames has `_:map gn:url "…"`. No shape describes it,
   `Class_Feature` only says `gn:locationMap BNode *`, so a join `?f gn:locationMap ?m . ?m gn:url ?u`
   is lost. `coverage` counts these triples as `blank_subject_triples` but `exact` ignores them.
2. **Identical shapes.** DBpedia `Class_Person` (`dbo:Person`) and `Class_Person_2` (`foaf:Person`)
   select the same entity and have identical bodies. They inflate the index.
3. **Unreadable labels.** `Class_Person_2` comes from the `_2` collision counter in `_labelled`.

Real data (the 13 LargeRDFBench endpoints, measured 2026-11-19): **only SWDFood has blank-node
subjects**, 7,028 triples of 103,595, none of them orphaned. They are `rdf:Seq` author and editor
lists (`swrc_ext:authorList` / `editorList` from `InProceedings`, `Paper`, `Poster`, `Proceedings`;
`rdf:_1` … `rdf:_n` and `rdf:type`), roles (`swc:holdsRole` from `foaf:Person`; typed, with
`swc:isRoleAt`), event times (`ical:dtstart` / `dtend`; `ical:date`, `ical:tzid`) and locations
(`foaf:based_near` from `Organization`; `geo:lat`, `geo:long`). One blank node has a blank object.
The other 12 datasets have none, so Tasks 0–3 matter for SWDFood only; Tasks 4–5 affect all.

Out of scope: datatype differences (QLever returns `xsd:int` for `xsd:integer`; handled elsewhere),
links across datasets, merging shapes that are not identical, a disjoint "type set" target family.

## Decisions already made

- Blank nodes get their own shapes, **grouped by incoming predicate**: one blank target per
  (referring target, predicate) whose objects are blank nodes.
- Blank shapes are generated with **sheXer in file mode on a local extract** (sheXer's endpoint mode
  cannot do it, see "Findings"). The extract is built from `select_rows`, not `CONSTRUCT`. Only the
  focus blank nodes are skolemized (`urn:skolem:<label>`) and selected by an explicit node list
  (Task 0a, method (b)); the `[<urn:skolem:>~] AND` regex that `detect_minimal_iri` adds to a blank
  shape is **stripped**, and `detect_minimal_iri` stays on for the profile's other shapes.
- Blank targets are **verified like any other target** (`verify_target`, streamed and chunked,
  unchanged: rudof takes blank focus nodes by their labels in the chunk, Task 0b), and the referrer's
  `@Blank_…` reference is checked by `broken_references`.
- **Referrer rewrite (decision B):** sheXer writes `BNode` when a predicate's objects are all blank,
  and `NONLITERAL` when they mix blank nodes and IRIs (always the case on real SWDFood, Task 0c). The
  rewrite is `BNode` → `@Blank_…` and `NONLITERAL` → `@Blank_… OR IRI`. The reference check is
  extended to OR-ed **node kinds** (`IRI`, `BNode`, `NONLITERAL`, `LITERAL`): an object is broken iff
  it is a focus node of none of the referenced shapes and matches none of the node kinds. Any other
  member of an OR (datatype, value set, …) still raises `NotImplementedError`.
- Identical shapes are **merged after generation** (union of selectors, references rewritten),
  and the merged index is what gets verified.

Defaults proposed by the planner, **not yet confirmed by the user**. Implement them, but say so when
presenting the first piece of code that depends on them:

- D1. `Target` gets an optional `origin: BlankOrigin | None` (`referrer` label, `predicate` IRI).
- D2. Blank selectors nest the referrer selector as a subquery (see Task 1).
- D3. Nested blank nodes are discovered up to a depth cap `blank_depth` in `shapes.json`
  (default 3). Blank triples beyond the cap stay uncovered and make the run not exact.
- D4. Class labels stay `Class_<local name>` when unique, and become `Class_<authority>_<local name>`
  for every class whose local name collides (`Class_dbpedia.org_Person`, `Class_xmlns.com_Person`).
- D5. Merging is per profile, since bodies can differ between profiles, so merged targets are
  written per profile as `<profile>.targets.json`, next to the family's `targets.json`.

## Findings from the spike (already verified, do not redo)

- **sheXer cannot extract blank-node shapes from an endpoint.** With a SPARQL shape-map selector
  returning a blank node, sheXer emits no shape and no error. Cause: `shexer/io/sparql/query.py`
  `query_endpoint_single_variable` returns the bare value (`bn0`) without its type, so it is treated
  as an IRI, and `core/instances/endpoint_instance_tracker.py` `_subject_is_not_bnode` drops blank
  subjects. Blank-node labels are also only stable within one result set in general.
- ~~rudof follows references into blank nodes over the endpoint~~ — **obsolete**: rudof no longer
  reads from the endpoint, so references are never followed. Blank shapes cannot be validated
  through their referrers; they are validated as focus nodes (see Task 3).
- **Task 0 (done 2026-11-19).** Spike script: `/tmp/claude-1000/…/scratchpad/spike0/spike_0a.py` (may
  be gone); SWDFood extract of 11,595 triples (all 7,028 blank-subject triples, the triples pointing
  at them and the referrers' types) taken with SPARQL JSON.
  - 0a. (a) A SPARQL shape-map selector in file mode returns an **empty schema, no error**. (b) works:
    GeoNames `_:map` → `{ gn:url xsd:string }`; SWDFood `InProceedings authorList` (1,430 nodes) →
    `rdf:_1 IRI ; rdf:_2 … rdf:_13 IRI * ; rdf:type [rdf:Seq] *`; SWDFood `Person holdsRole` (219
    nodes) → `swc:isRoleAt IRI ;` plus `rdf:type [swc:<Role>] *` for 16 role classes. `iri_regex`
    prefixes `[<urn:skolem:>~] AND`.
  - 0b. rudof validates blank focus nodes by label: shape map `_:good@<B>,_:bad@<B>` over a chunk
    gives 2 focus nodes and exactly `_:bad` nonconformant. Skolemizing works too but is not needed.
  - 0c. The blank shapes have no `OR` in `or_classes` (same output as `baseline`). On real SWDFood,
    every predicate pointing at blank nodes also points at IRIs (`holdsRole` 219 blank / 1,856 IRI,
    `swrc_ext:authorList` 1,473 / 107, `based_near` 156 / 2,157, `hasRole` 20 / 449,
    `bibo:authorList` 10 / 195, `editorList` 30 / 2) and `ical:dtstart` / `dtend` at literals too;
    sheXer's `baseline` writes `NONLITERAL *` for them, never `BNode`. The `or_classes` IRI shapes
    of real SWDFood are not known yet (only `baseline` was produced on the wall).

## Working rules (from the user, mandatory)

- The user owns design decisions. Any choice not settled above: stop and ask, with options and a
  recommendation.
- **One modification per message**, then wait for review. One new file counts as one modification.
  Present each function on its own, not a whole file.
- Do not change formatting, naming conventions or structure beyond the task. No unrequested
  features, error handling or abstractions.
- Match the existing style: frozen dataclasses, docstrings on public functions, `Final` constants,
  type hints, `json_input` helpers for reading JSON.
- Tests assert exact expected values, never only lengths or "contains".
- Never credit an AI in commits (no `Co-Authored-By`, no "Generated with").
- If something you implement is incomplete or wrong, say so explicitly.

## Tasks

### Task 0. Spikes (read-only, no change to `src/`) — DONE, results in "Findings"

Report each result with the exact output before Task 1. Use the GeoNames demo (`_:map`) and an
extract of SWDFood's real blank nodes (the `authorList` sequences and the `holdsRole` roles), built
with `select_rows`.

- 0a. **sheXer file mode for a chosen set of blank nodes.** How can sheXer in file mode
  (`graph_file_input`, `input_format`) produce one shape for them:
  - (a) a SPARQL shape-map selector evaluated on the local graph, if file mode supports it;
  - (b) otherwise, skolemize **only the focus blank nodes** of the extract into `urn:skolem:<n>` IRIs
    with rdflib, keep nested blank objects as blank nodes, and select the focus nodes with an
    explicit node list in the shape map. With (b), the generated shape must not keep an IRI regex
    (`[<urn:skolem:>~]`) from `detect_minimal_iri`: strip it, or disable `detect_minimal_iri` for
    blank shapes.
- 0b. **rudof with blank focus nodes.** Can `verify_target`'s chunk validation take blank subjects:
  a shape map `_:b0@<S>` over a chunk loaded with `read_data` (labels as in the chunk's Turtle), or
  must the stream skolemize blank subjects (`_:b0` → `<urn:skolem:b0>`) before chunking? Check that a
  conforming and a non-conforming blank node give 0 and 1 violations.
- 0c. **Mixed `ShapeOr` with the `or_classes` profiles.** On the SWDFood extract and the GeoNames
  demo, does any `or_classes` / `iri_regex_or_classes` shape have a value expression mixing `BNode`
  (or `IRI`, or a datatype) with shape references? If yes, Task 2's reference rewrite produces
  `@Blank_… OR <node constraint>`, which `_referenced_shapes` rejects: stop and ask the user how to
  verify it before Task 2.

### Task 1. Blank targets (`src/targets.py`) — DONE 2026-11-19

- D1 data model:
  ```python
  @dataclass(frozen=True)
  class BlankOrigin:
      """Where the focus nodes of a blank-node target come from: the objects of `predicate` for the focus nodes of the target `referrer`."""

      referrer: str
      predicate: str
  ```
  and `origin: BlankOrigin | None = None` on `Target`. `write_targets` / `read_targets` serialize
  `origin` when present (keys `referrer`, `predicate`), so `targets.json` still round-trips.
- D2 selector, for referrer selector `R` and predicate `p`:
  ```sparql
  SELECT DISTINCT ?s WHERE {
    { SELECT ?r WHERE { { R } BIND(?s AS ?r) } }
    ?r <p> ?s FILTER(isBlank(?s))
  }
  ```
- Discovery: for each target `t` (IRI targets first, then the blank targets found, up to
  `blank_depth` levels), `SELECT DISTINCT ?p WHERE { { t.selector } ?s ?p ?b FILTER(isBlank(?b)) }`
  gives one blank target per `?p`. Label `Blank_<referrer local label>_<predicate local name>`,
  through `_labelled`.
- `targets()` returns IRI targets followed by blank targets, for every family.
- Config: add `blank_depth` to `shapes.json` and `RunConfig` (`src/config.py`).
- Demo expectation: GeoNames `class_authority` gets one blank target,
  `Blank_Class_Feature_locationMap`, origin (`…/Class_Feature`, `http://www.geonames.org/ontology#locationMap`).
  `authority` gets `Blank_Authority_sws.geonames.org_locationMap`. The other datasets get none.

### Task 2. Blank shapes and references (`src/blank_shapes.py`) — DONE 2026-11-19

As implemented, with these differences from the text below: the extract is renamed term by term (no
rdflib: `select_rows` already yields Turtle terms); sheXer takes it as `raw_graph` (no temporary file),
through `shexer_params.file_shaper_params`, which shares `_profile_params` with `shaper_params`;
`with_blank_shapes(shexc, blank, shapes_namespace)` reads ShExC with the shapes namespace as `base` (rudof
otherwise writes the working directory as `base`) and in strict mode; it is only applied when a family
has blank targets, so the 12 datasets without blank nodes keep sheXer's own ShExC. `cli._run_family`
now verifies every target, blank ones included (Task 3's first bullet, needed for the references);
`run_demo.py` keeps blank targets in its controls (Belgium control gains
`Blank_Class_Feature_locationMap: 0`) and drops the last IRI target in the coverage control.
(The `@Blank_… OR IRI` form is supported since Task 3.)


- For each blank target: write the triples of `SELECT ?s ?p ?o WHERE { { <blank selector> } ?s ?p ?o }`
  from `select_rows` (not `CONSTRUCT`) to a temporary Turtle file, skolemize the focus blank nodes
  (subjects of the extract) to `urn:skolem:<label>` with rdflib, run sheXer in file mode with an
  explicit node list `<urn:skolem:…>@<label>` and the same profile parameters, strip a
  `[<urn:skolem:>~] AND` regex, and keep the shape under the blank target's label.
- References (decision B): in the referrer's shape (ShExJ), the triple constraint with the origin's
  predicate gets a new value expression:
  - `NodeConstraint` `nodeKind: "bnode"` → the blank label;
  - `NodeConstraint` `nodeKind: "nonliteral"` → `ShapeOr` of the blank label and
    `NodeConstraint` `nodeKind: "iri"`;
  - a `ShapeOr` containing such a member (or_classes profiles): replace that member the same way,
    flattening a nested `ShapeOr`;
  - any other value expression on that predicate: stop and ask the user.

  Use rudof to convert ShExC → ShExJ → ShExC (`Rudof.read_shex`,
  `serialize_current_shex(format=ShExFormat.ShExJ / ShExC)`).
- Hook into `cli._run_family` between generation and verification. The written `<profile>.shex`
  contains the IRI shapes with rewritten references plus the blank shapes.
- Known limitation, keep it, do not fix: IRI objects of a blank node become `IRI`, not `@:Class_…`,
  since the file-mode run does not know the IRI shapes. This is sound.
- Demo expectation (confirm the exact text by running, then freeze it in Task 7): `Class_Feature`
  has `gn:locationMap @:Blank_Class_Feature_locationMap *`, and the blank shape has a single
  `gn:url xsd:string` constraint.

### Task 3. Verifier (`src/verify.py`, `src/cli.py`, `src/sparql.py`) — DONE 2026-11-19

Also: a `ShapeOr` made only of node constraints (no reference) is no longer rejected; it is left to rudof's local
validation, which checks it fully.


- `verify_target` runs for every target, blank targets included, unchanged (Task 0b).
- Decision B in `verify.py`: `Reference` gains the OR-ed node kinds (e.g. `node_kinds:
  frozenset[str]`), `_referenced_shapes` accepts a `ShapeOr` of references and `NodeConstraint`s
  that have only a `nodeKind`, and `broken_references` adds them to the count as a filter, so that
  an object is broken iff it is in none of the referenced targets and matches none of the kinds:
  `iri` → `isIRI(?o)`, `bnode` → `isBlank(?o)`, `nonliteral` → `!isLiteral(?o)`, `literal` →
  `isLiteral(?o)`. `without_references` replaces the whole value expression by "any object", as now.
  The report key spells the OR (`<p> @<S> OR IRI`). The blank target's selector is in `selectors`,
  and blank nodes are compared within one query, so their labels need not be stable across queries.
- `coverage` replaces `blank_subject_triples` by `uncovered_blank_triples`: blank-subject triples
  whose subject is selected by no blank target (`MINUS` over the union of blank selectors, in one
  query).
- `exact` additionally requires `uncovered_blank_triples == 0`.
- Demo expectation: GeoNames `uncovered_blank_triples` is 0 and every run is still exact. A negative
  control drops the blank target and expects `uncovered_blank_triples == 1` for GeoNames.

### Task 4. Class labels (`src/targets.py`) — DONE 2026-11-19

- D4 in `_class_targets` / `_labelled`. The `_2` counter remains only as a last resort.
- Demo expectation: DBpedia `Class_dbpedia.org_Person` and `Class_xmlns.com_Person` before merging.
  Other datasets are unchanged. Update `SWDF_PERSON`, `GEONAMES_FEATURE` and other labels in
  `run_demo.py` only if they change.

### Task 5. Merge identical shapes (`src/merge.py`) — DONE 2026-11-19

As implemented: IRI and blank-node targets are only merged among their own kind; a merged blank-node target
keeps the `origin` of the kept target; without any merge, sheXer's ShExC is written unchanged;
`<profile>.targets.json` is written for every profile.


- Two shapes are identical when their ShExJ shape expressions are equal after removing `id`, with
  triple constraints compared in a canonical order (sort `EachOf` members by their canonical JSON).
  Compare the whole expression, IRI regex included.
- Merge each group into the shape of the first target in target order: its selector becomes
  `SELECT DISTINCT ?s WHERE { { S1 } UNION { S2 } … }`, every reference to a merged label is
  rewritten to the kept label, and a blank target whose `referrer` was merged gets the kept label.
  `broken_references` then uses the merged selectors as they are.
- Repeat until no group is found, since rewriting references can make more shapes identical.
- Runs after Task 2 and before verification. Writes `<profile>.targets.json` (D5) and the merged
  `<profile>.shex`. The manifest `targets` count is the count after merging.
- Demo expectation: DBpedia `class_authority` has 5 targets after merging instead of 6, in every
  profile (both Person shapes are identical in all four). The other datasets are unchanged.
  On SWDFood, the `authorList` blank shapes of `InProceedings`, `Paper` and `Poster` are likely
  identical and merged.

### Task 6. Statistics in the verification report (`src/stats.py`) — DONE 2026-11-19

Add to each `<profile>.verify.json`:

- `merged`: list of groups `{kept, merged: [labels]}`;
- `overlapping_entities`: number of IRI focus nodes selected by two or more targets after merging
  (one SPARQL query per pair is acceptable, or one union query with `GROUP BY ?s HAVING (COUNT > 1)`);
- `iri_regexes`: for each shape with an IRI regex, the regex and `broad: true` when it is only a
  scheme or scheme plus authority (`http://`, `http://dbpedia.org/`);
- `iri_options`: (shape, predicate) pairs whose value expression admits `IRI` without a shape
  reference (`owl:sameAs IRI`, `gn:featureCode IRI`, `foaf:mbox IRI` in the demo).

Compute the demo values by hand from `demo/<Dataset>/data.ttl` and freeze them in Task 7.

### Task 7. Demo checks (`demo/run_demo.py`) — DONE 2026-11-19

The `NONLITERAL` case is GeoNames: Belgium got `gn:locationMap <http://www.geonames.org/maps/belgium.png>`
in `demo/GeoNames/data.ttl`, so `locationMap` mixes a blank node and an IRI.


Exact expected values for: the blank target and blank shape text of GeoNames, the reference rewrite
in `Class_Feature`, a `NONLITERAL` → `@Blank_… OR IRI` rewrite (the demo has none yet: add to a
demo dataset a predicate whose objects mix a blank node and an IRI, e.g. a second `locationMap`
that is an IRI, and recompute the values it changes; ask the user which dataset before editing it),
a broken-reference negative control on an `OR IRI` reference (an object that is a literal), `uncovered_blank_triples`, the negative control of Task 3, the DBpedia labels and
merge group, the target counts per run (`[True] * 8` stays), and the Task 6 statistics. Recompute
the existing negative controls that depend on target order or labels after Tasks 1, 4 and 5:
`found[:-1]` (uncovered triples), the `foaf:mbox` control (nonconformant per target), and the
Belgium control (broken references per target, which gains the blank target's reference).

## Order and dependencies

0 → 1 → 2 → 3, then 4, then 5 (needs 2 for blank referrers), then 6, then 7. Run the demo after
each task, and do not move on while it fails.
