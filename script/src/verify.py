"""Verification that sheXer shapes are exact: every focus node conforms to the closed shapes, and they cover every triple."""

import heapq
from concurrent.futures import FIRST_COMPLETED, Future, ProcessPoolExecutor, wait
import json
import tempfile
from decimal import Decimal, InvalidOperation
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from typing import Final

from pyrudof import RDFFormat, ReaderMode, Rudof, RudofConfig, ShExFormat

from sparql import select_column, select_rows
from targets import Target

NONCONFORMANT_SAMPLE_SIZE: Final = 10
# rudof's time per subject grows with the subjects of a chunk (LMDB: 0.56 ms at 200, 8.5 ms at 5,000); 200 was
# the fastest on small (LMDB) and large (LinkedTCGA-A, DBPedia-Subset's 1,556 constraints) shapes alike.
CHUNK_SUBJECTS: Final = 200
# rudof's memory while validating a chunk grows with its subjects times the triple constraints of the shape (about
# 1.7 KB each: 1,000 subjects against DBPedia-Subset's 1,556 constraints took 2.6 GB), so large shapes get fewer
# subjects per chunk: at most this many subjects x constraints (~2.5 GB), shared by the chunks validated at once.
CHUNK_CONSTRAINT_BUDGET: Final = 1_500_000
# Chunks validated in parallel, one process each: validation is CPU-bound on one core, and the nodes have four.
VALIDATION_WORKERS: Final = 3
# rudof needs about 8 KB per triple (one LinkedTCGA-E patient, 586,354 triples, took 4.7 GB): a chunk is cut once it
# holds this many triples, and chunks are validated at once only while their triples stay within the second bound.
# A subject's triples are split over chunks only when its shape conforms triple by triple (`_splittable`); otherwise
# a subject with more triples is validated alone (LinkedTCGA-M's TCGA-FG-5965, 1,183,349 triples, needs ~9.5 GB).
CHUNK_TRIPLES: Final = 100_000
VALIDATION_TRIPLES: Final = 600_000
XSD_DECIMAL_SUFFIX: Final = "^^<http://www.w3.org/2001/XMLSchema#decimal>"
# The largest magnitude of an xsd:decimal rudof accepts (2^96 - 1); a valid one beyond it fails validation.
RUDOF_DECIMAL_MAX: Final = Decimal(2**96 - 1)


@dataclass(frozen=True)
class TargetReport:
    """The verification of one target: its focus nodes conform to its closed shape, and its references hold."""

    label: str
    focus_nodes: int
    nonconformant: int
    nonconformant_sample: tuple[str, ...]
    broken_references: Mapping[str, int]
    endpoint_requests: int
    reused_validation: bool


# (selector, shape declarations without references and ids) -> (focus nodes, nonconformant, nonconformant sample)
Validated = dict[tuple[str, str], tuple[int, int, tuple[str, ...]]]


def verify_target(
    shexj: str, endpoint: str, target: Target, selectors: Mapping[str, str], validated: Validated
) -> TargetReport:
    """Validates the target's focus nodes against its closed shape with rudof, chunk by chunk over a local copy
    of their triples (references excluded), then checks its references over SPARQL. That validation depends only
    on the selector and the shape without references (which refers to no other shape), so its result is kept in
    `validated` and reused for the same pair in another schema (another profile), whatever the shape's label."""
    local = without_references(shexj)
    declarations = shape_declarations(local, target.label)
    key = (
        target.selector,
        json.dumps([{k: v for k, v in shape.items() if k != "id"} for shape in declarations], sort_keys=True),
    )
    reused = key in validated
    if not reused:
        validated[key] = _validate(local, endpoint, target, len(list(triple_constraints(declarations))))
    focus_nodes, nonconformant, sample = validated[key]
    references = shape_references(shexj, target.label)
    return TargetReport(
        label=target.label,
        focus_nodes=focus_nodes,
        nonconformant=nonconformant,
        nonconformant_sample=sample,
        broken_references=broken_references(endpoint, target, references, selectors),
        endpoint_requests=(0 if reused else 1) + len(references),
        reused_validation=reused,
    )


def _validate(local: str, endpoint: str, target: Target, constraints: int) -> tuple[int, int, tuple[str, ...]]:
    """The focus nodes, nonconformant nodes and a sample of them, validating the target's triples against the
    schema without references with rudof, chunk by chunk, `VALIDATION_WORKERS` chunks at a time. Raises ValueError if
    a subject's triples are not contiguous in the result, since it would then be validated in parts: the stream
    then has more runs of one subject than the target has distinct subjects."""
    chunk_subjects = max(1, min(CHUNK_SUBJECTS, CHUNK_CONSTRAINT_BUDGET // VALIDATION_WORKERS // max(1, constraints)))
    focus_nodes = nonconformant = runs = 0
    sample: list[str] = []
    partial_nonconformant: set[str] = set()
    split = _splittable(shape_declarations(local, target.label))
    query = f"SELECT ?s ?p ?o WHERE {{ {{ {target.selector} }} ?s ?p ?o }}"
    rows = (
        [subject, predicate, _rudof_decimal(object_)]
        for subject, predicate, object_ in select_rows(endpoint, query, ("s", "p", "o"))
    )
    with ProcessPoolExecutor(VALIDATION_WORKERS) as pool:
        running: dict[Future[tuple[int, list[str]]], Chunk] = {}
        chunks = _subject_chunks(_spooled(rows), chunk_subjects, CHUNK_TRIPLES, split)
        pending = next(chunks, None)
        while pending is not None or running:
            while (
                pending is not None
                and len(running) < VALIDATION_WORKERS
                and (
                    not running or sum(chunk.count for chunk in running.values()) + pending.count <= VALIDATION_TRIPLES
                )
            ):
                runs += pending.starts
                running[pool.submit(_validate_chunk, local, target.label, pending.subjects, pending.triples)] = pending
                pending = next(chunks, None)
            done, _ = wait(running, return_when=FIRST_COMPLETED)
            for future in done:
                chunk = running.pop(future)
                count, violations = future.result()
                if count != len(chunk.subjects):
                    raise ValueError(f"{target.label}: rudof validated {count} of {len(chunk.subjects)} focus nodes")
                focus_nodes += chunk.starts
                # rudof names an IRI node without the angle brackets the chunk's subjects have
                partial = [node for node in violations if node in chunk.partial or f"<{node}>" in chunk.partial]
                nonconformant += len(violations) - len(partial)
                partial_nonconformant.update(partial)
                sample = heapq.nsmallest(NONCONFORMANT_SAMPLE_SIZE, set(sample + violations))
    nonconformant += len(partial_nonconformant)
    distinct = int(
        select_column(endpoint, f"SELECT (COUNT(DISTINCT ?s) AS ?n) WHERE {{ {{ {target.selector} }} ?s ?p ?o }}", "n")[
            0
        ]
    )
    if runs != distinct:
        raise ValueError(
            f"{target.label}: {runs} runs of one subject for {distinct} subjects, so the triples of some subjects are "
            "not contiguous in the result"
        )
    return focus_nodes, nonconformant, tuple(sample)


def _validate_chunk(local: str, label: str, subjects: list[str], triples: str) -> tuple[int, list[str]]:
    """The number of focus nodes validated and the nonconformant ones, for one chunk, in a worker process."""
    rudof = Rudof(RudofConfig())
    rudof.read_shex(local, format=ShExFormat.ShExJ, reader_mode=ReaderMode.Strict)
    rudof.read_data(triples, format=RDFFormat.Turtle, reader_mode=ReaderMode.Strict)
    rudof.read_shapemap(",".join(f"{subject}@<{label}>" for subject in subjects))
    report = rudof.validate_shex()
    return len(report), [str(entry.node) for entry in report.violations]


@dataclass(frozen=True)
class Coverage:
    """The triples of the endpoint that no target describes."""

    uncovered_triples: int
    uncovered_blank_triples: int


def coverage(endpoint: str, targets: Iterable[Target]) -> Coverage:
    """Counts the triples whose IRI subject no IRI target selects, and those whose blank subject no blank-node
    target selects."""
    found = list(targets)
    return Coverage(
        uncovered_triples=_uncovered(endpoint, "isIRI", [target for target in found if target.origin is None]),
        uncovered_blank_triples=_uncovered(
            endpoint, "isBlank", [target for target in found if target.origin is not None]
        ),
    )


def _uncovered(endpoint: str, kind: str, targets: list[Target]) -> int:
    """The number of triples whose subject passes `kind` (isIRI, isBlank) and is selected by none of `targets`."""
    minus = " MINUS { " + " UNION ".join(f"{{ {target.selector} }}" for target in targets) + " }" if targets else ""
    return int(
        select_column(endpoint, f"SELECT (COUNT(*) AS ?n) WHERE {{ ?s ?p ?o FILTER({kind}(?s)){minus} }}", "n")[0]
    )


def closed_shexj(shexc: str) -> str:
    """The ShExJ of a ShExC schema with every shape made CLOSED, for verification only."""
    rudof = Rudof(RudofConfig())
    rudof.read_shex(shexc, reader_mode=ReaderMode.Strict)
    schema: object = json.loads(rudof.serialize_current_shex(format=ShExFormat.ShExJ))
    _close(schema)
    return json.dumps(schema)


NODE_KIND_TESTS: Final = {
    "iri": "isIRI(?o)",
    "bnode": "isBlank(?o)",
    "nonliteral": "!isLiteral(?o)",
    "literal": "isLiteral(?o)",
}


@dataclass(frozen=True)
class Reference:
    """A triple constraint whose objects must conform to one of `shapes`, or have one of `node_kinds`
    (a reference, or an OR of references and node kinds such as `@S OR IRI`)."""

    predicate: str
    shapes: frozenset[str]
    node_kinds: frozenset[str] = frozenset()


def shape_references(shexj: str, label: str) -> frozenset[Reference]:
    """The references of one shape of a ShExJ schema; raises KeyError if it has no such shape."""
    return frozenset(
        Reference(str(constraint["predicate"]), *members)
        for constraint in triple_constraints(shape_declarations(shexj, label))
        if (members := _referenced_shapes(constraint.get("valueExpr"))) is not None
    )


def broken_references(
    endpoint: str, target: Target, references: Iterable[Reference], selectors: Mapping[str, str]
) -> dict[str, int]:
    """Per reference of the target's shape, the number of its triples whose object is a focus node of none
    of the referenced shapes (`selectors`: label -> selector) and has none of its node kinds. Literal objects
    are only counted when the reference admits literals: otherwise rudof's local check (`without_references`)
    already requires them to match another constraint. All zeros, with every target's focus nodes conforming
    to its shape, means every reference holds."""
    broken: dict[str, int] = {}
    for reference in sorted(
        references, key=lambda reference: (reference.predicate, sorted(reference.shapes), sorted(reference.node_kinds))
    ):
        allowed = " UNION ".join(
            f"{{ SELECT (?s AS ?o) WHERE {{ {{ {selectors[shape]} }} }} }}" for shape in sorted(reference.shapes)
        )
        kinds = " || ".join(NODE_KIND_TESTS[kind] for kind in sorted(reference.node_kinds))
        conditions = ([] if "literal" in reference.node_kinds else ["!isLiteral(?o)"]) + (
            [f"!({kinds})"] if kinds else []
        )
        kind_filter = f" FILTER({' && '.join(conditions)})" if conditions else ""
        query = (
            f"SELECT (COUNT(*) AS ?n) WHERE {{ {{ {target.selector} }} ?s <{reference.predicate}> ?o{kind_filter} "
            f"MINUS {{ {allowed} }} }}"
        )
        members = [f"@{shape}" for shape in sorted(reference.shapes)] + [
            kind.upper() for kind in sorted(reference.node_kinds)
        ]
        broken[f"{reference.predicate} {' OR '.join(members)}"] = int(select_column(endpoint, query, "n")[0])
    return broken


def without_references(shexj: str) -> str:
    """The schema for validating chunks that lack the objects' triples: every reference is replaced by
    `NONLITERAL` (focus nodes are IRIs or blank nodes), or by "any object" when it is OR-ed with `LITERAL`.
    `broken_references` then checks the objects the replacement admits."""
    schema: object = json.loads(shexj)
    for constraint in triple_constraints(schema):
        members = _referenced_shapes(constraint.get("valueExpr"))
        if members is None:
            continue
        if "literal" in members[1]:
            del constraint["valueExpr"]
        else:
            constraint["valueExpr"] = {"type": "NodeConstraint", "nodeKind": "nonliteral"}
    return json.dumps(schema)


def _referenced_shapes(value: object) -> tuple[frozenset[str], frozenset[str]] | None:
    """The shapes a value expression refers to and the node kinds OR-ed with them, or None if it refers to no
    shape (a node constraint, an OR of node constraints, or no value expression), which rudof checks locally.
    Raises NotImplementedError for an OR mixing references with anything but a bare node kind (e.g. `@S OR
    xsd:string`), which the reference check cannot split."""
    if isinstance(value, str):
        return frozenset({value}), frozenset()
    if not (isinstance(value, dict) and value.get("type") == "ShapeOr"):
        if value is None or (isinstance(value, dict) and value.get("type") == "NodeConstraint"):
            return None
        raise NotImplementedError(f"unsupported value expression: {json.dumps(value)[:200]}")
    items = value.get("shapeExprs")
    if not isinstance(items, list):
        raise NotImplementedError(f"unsupported value expression: {json.dumps(value)[:200]}")
    shapes = frozenset(item for item in items if isinstance(item, str))
    if not shapes:
        if all(isinstance(item, dict) and item.get("type") == "NodeConstraint" for item in items):
            return None
        raise NotImplementedError(f"unsupported value expression: {json.dumps(value)[:200]}")
    kinds = [item for item in items if not isinstance(item, str)]
    if not all(
        isinstance(kind, dict)
        and set(kind) == {"type", "nodeKind"}
        and kind["type"] == "NodeConstraint"
        and kind["nodeKind"] in NODE_KIND_TESTS
        for kind in kinds
    ):
        raise NotImplementedError(f"unsupported value expression: {json.dumps(value)[:200]}")
    return shapes, frozenset(str(kind["nodeKind"]) for kind in kinds if isinstance(kind, dict))


def shape_declarations(shexj: str, label: str) -> list[dict[str, object]]:
    """The shape declarations of a ShExJ schema with this label; raises KeyError if there is none."""
    schema: object = json.loads(shexj)
    shapes = schema.get("shapes", []) if isinstance(schema, dict) else []
    matching = [shape for shape in shapes if isinstance(shape, dict) and shape.get("id") == label]
    if not matching:
        raise KeyError(f"the schema has no shape {label}")
    return matching


def triple_constraints(node: object) -> Iterator[dict[str, object]]:
    """The TripleConstraint objects anywhere in a parsed ShExJ tree."""
    if isinstance(node, dict):
        if node.get("type") == "TripleConstraint":
            yield node
        for value in node.values():
            yield from triple_constraints(value)
    elif isinstance(node, list):
        for item in node:
            yield from triple_constraints(item)


def _rudof_decimal(term: str) -> str:
    """The term, with an `xsd:decimal` rudof would wrongly reject rewritten to one it accepts.

    QLever stores xsd:double values as doubles and writes them as `xsd:decimal` in its JSON results, in exponent
    form when small (`"-2.5354e-05"`), which is no valid xsd:decimal: it is rewritten to the plain form of the same
    value (11 nodes of LinkedTCGA-A failed on it). rudof rejects a valid xsd:decimal beyond `RUDOF_DECIMAL_MAX`
    (`"1234567890098763328205013702550061318144.0"` failed one DBPedia-Subset node): it becomes `"0"`, since our
    shapes constrain only the datatype of a literal, never its value. A term that is no decimal is left for rudof
    to reject."""
    if not term.endswith(XSD_DECIMAL_SUFFIX):
        return term
    lexical = json.loads(term.removesuffix(XSD_DECIMAL_SUFFIX))
    try:
        value = Decimal(lexical)
    except InvalidOperation:
        return term
    if not value.is_finite():
        return term
    if value.copy_abs() > RUDOF_DECIMAL_MAX:
        return json.dumps("0") + XSD_DECIMAL_SUFFIX
    if "e" not in lexical.lower():
        return term
    return json.dumps(format(value, "f")) + XSD_DECIMAL_SUFFIX


def _spooled(rows: Iterable[list[str]]) -> Iterator[list[str]]:
    """The rows, after reading all of them into a temporary file. The endpoint's result is then read at network
    speed rather than at the pace of validation: streams left waiting for minutes while rudof validated a chunk
    ended cut off (IncompleteRead) on Jamendo, LMDB and DBPedia-Subset, though QLever logged them sent."""
    with tempfile.TemporaryFile("w+", encoding="utf-8") as spool:
        for row in rows:
            spool.write(json.dumps(row, ensure_ascii=False) + "\n")
        spool.seek(0)
        for line in spool:
            yield json.loads(line)


@dataclass(frozen=True)
class Chunk:
    """Subjects validated together: their triples as Turtle and how many, how many of the subjects start a run of
    one subject here (the first may continue the previous chunk's last), and the subjects only partly here."""

    subjects: list[str]
    triples: str
    count: int
    starts: int
    partial: frozenset[str]


def _subject_chunks(rows: Iterable[list[str]], size: int, max_triples: int, split: bool) -> Iterator[Chunk]:
    """Cuts a stream of (subject, predicate, object) rows into chunks of at most `size` runs of one subject, cut
    earlier once a chunk holds `max_triples` triples; with `split`, also inside a subject's triples. A subject whose
    triples are not contiguous appears in several runs; `_validate` detects it by counting them (a set of finished
    subjects took 8 GB on LinkedTCGA-M)."""
    subjects: list[str] = []
    triples: list[str] = []
    continued = False
    for subject, predicate, object_ in rows:
        new_run = not subjects or subject != subjects[-1]
        if (new_run and (len(subjects) == size or len(triples) >= max_triples)) or (
            split and not new_run and len(triples) >= max_triples
        ):
            yield _chunk(subjects, triples, continued, cut=not new_run)
            continued = not new_run
            subjects, triples = ([] if new_run else [subject]), []
        if new_run:
            subjects.append(subject)
        triples.append(f"{subject} {predicate} {object_} .\n")
    if subjects:
        yield _chunk(subjects, triples, continued, cut=False)


def _chunk(subjects: list[str], triples: list[str], continued: bool, cut: bool) -> Chunk:
    """A chunk whose first subject continues the previous chunk if `continued`, and whose last subject continues
    in the next one if `cut`."""
    partial = frozenset(([subjects[0]] if continued else []) + ([subjects[-1]] if cut else []))
    return Chunk(subjects, "".join(triples), len(triples), len(subjects) - continued, partial)


def _splittable(declarations: list[dict[str, object]]) -> bool:
    """Whether nodes conform to these shapes triple by triple, so a node's triples can be validated in parts with
    the same verdict: each shape is a Shape whose expression is a triple constraint or an EachOf of them, all
    outgoing with cardinality `*`, possibly ANDed with node constraints. A closed such shape holds exactly when each
    triple of the node matches one of its constraints (or is allowed by EXTRA), which holds for all triples exactly
    when it holds for every part; a node constraint tests the node alone, the same in every part."""
    return all(_splittable_expression(declaration.get("shapeExpr")) for declaration in declarations)


def _splittable_expression(expression: object) -> bool:
    if not isinstance(expression, dict):
        return False
    if expression.get("type") == "NodeConstraint":
        return True
    if expression.get("type") == "ShapeAnd":
        members = expression.get("shapeExprs")
        return isinstance(members, list) and all(_splittable_expression(member) for member in members)
    if expression.get("type") != "Shape":
        return False
    body = expression.get("expression")
    if body is None:
        parts: list[object] = []
    elif isinstance(body, dict) and body.get("type") == "EachOf":
        members = body.get("expressions")
        parts = members if isinstance(members, list) else [None]
    else:
        parts = [body]
    return all(
        isinstance(part, dict)
        and part.get("type") == "TripleConstraint"
        and part.get("min") == 0
        and part.get("max") == -1
        and not part.get("inverse")
        for part in parts
    )


def _close(node: object) -> None:
    if isinstance(node, dict):
        if node.get("type") == "Shape":
            node["closed"] = True
        for value in node.values():
            _close(value)
    elif isinstance(node, list):
        for item in node:
            _close(item)
