"""The aggregates that sheXer's shapes depend on, per target, computed by the endpoint with SPARQL so that memory
does not grow with the dataset. They do not depend on the profile, so one computation serves every profile."""

import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final

from sparql import select_values
from targets import AUTHORITY_OF_SUBJECT, Target

RDF_TYPE: Final = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type"
RDF_LANG_STRING: Final = "http://www.w3.org/1999/02/22-rdf-syntax-ns#langString"
IRI_KEY: Final = "IRI"
BNODE_KEY: Final = "BNode"
STEM_SEPARATORS: Final = ":/#"
OBJECTS_PER_QUERY: Final = 1000
# QLever's DATATYPE() of a literal -> the datatype of the same literal in its SPARQL JSON results, where they differ:
# xsd:double, xsd:decimal and xsd:float are stored as one double, written xsd:decimal in JSON.
JSON_DATATYPES: Final = {"http://www.w3.org/2001/XMLSchema#double": "http://www.w3.org/2001/XMLSchema#decimal"}
OBJECT_KEY: Final = (
    f'IF(?p = <{RDF_TYPE}>, STR(?o), IF(isIRI(?o), "{IRI_KEY}", IF(isBlank(?o), "{BNODE_KEY}", '
    f'IF(LANG(?o) != "", "{RDF_LANG_STRING}", STR(DATATYPE(?o))))))'
)


@dataclass(frozen=True)
class KeyCount:
    """The objects of one predicate with one key (a datatype, a class of `rdf:type`, `IRI`, `BNode`, or IRIs and
    blank nodes together): how many focus nodes have one, and the triples. Some node has more than one exactly when
    there are more triples than nodes."""

    nodes: int
    triples: int


@dataclass(frozen=True)
class ShapeCount:
    """The IRI objects of one predicate that are focus nodes of one target: how many focus nodes have one, and the
    triples."""

    nodes: int
    triples: int


@dataclass(frozen=True)
class TargetFacts:
    """Everything sheXer's shape of one target depends on.

    `keys`: predicate -> key -> count. `shapes`: predicate -> target label -> count, for the IRI objects that are
    focus nodes of a target. `nonliteral`: the count over IRI and blank objects together, for the predicates that
    have both. `unshaped`: the predicates with an IRI or blank object that is the focus node of no target."""

    label: str
    focus_nodes: int
    stem: str | None
    keys: Mapping[str, Mapping[str, KeyCount]]
    shapes: Mapping[str, Mapping[str, ShapeCount]]
    nonliteral: Mapping[str, KeyCount]
    unshaped: frozenset[str]


def target_facts(endpoint: str, targets: Sequence[Target], per_predicate: bool) -> tuple[TargetFacts, ...]:
    """The facts of every IRI target, with the IRI objects matched against the focus nodes of all of them. Every
    query involves one or two selectors: QLever's memory grows sharply with the number of UNION branches (205
    targets in one query exhausted a node's memory). With `per_predicate`, the grouped queries run once per
    predicate of the dataset (see `_pattern`)."""
    predicates = _predicates(endpoint) if per_predicate else None
    result = []
    for target in targets:
        count, low, high = select_values(
            endpoint,
            f"SELECT (COUNT(DISTINCT ?s) AS ?n) (MIN(STR(?s)) AS ?low) (MAX(STR(?s)) AS ?high) "
            f"WHERE {{ {target.selector} }}",
            ("n", "low", "high"),
        )[0]
        keys = _key_counts(endpoint, target.selector, predicates)
        shapes = _shape_counts(endpoint, target.selector, targets, keys, per_predicate)
        result.append(
            TargetFacts(
                label=target.label,
                focus_nodes=int(count),
                stem=_stem(endpoint, target.selector, low, high),
                keys=keys,
                shapes=shapes,
                nonliteral=_nonliteral(endpoint, target.selector, keys, per_predicate),
                unshaped=_unshaped(endpoint, target.selector, targets, keys, shapes),
            )
        )
    return tuple(result)


# The selector `targets` writes for one authority target, with the authority captured.
AUTHORITY_SELECTOR: Final = re.compile(
    re.escape(
        "SELECT ?s WHERE { { SELECT DISTINCT ?s WHERE { ?s ?p ?o FILTER(isIRI(?s)) } } "
        f'FILTER({AUTHORITY_OF_SUBJECT} = "'
    )
    + r'([^"\\]*)'
    + re.escape('") }')
)
# Every IRI subject of the dataset, with its authority as ?a.
SUBJECT_AUTHORITY: Final = (
    f"{{ SELECT ?s ?a WHERE {{ {{ SELECT DISTINCT ?s WHERE {{ ?s ?p ?o FILTER(isIRI(?s)) }} }} "
    f"BIND({AUTHORITY_OF_SUBJECT} AS ?a) }} }}"
)


def authority_target_facts(
    endpoint: str, targets: Sequence[Target], per_predicate: bool
) -> tuple[TargetFacts, ...] | None:
    """The facts `target_facts` computes, for authority targets only, with each query grouped by the authority of
    the subject (and of the object) instead of run once per target or per pair of targets: the focus nodes of an
    authority target are the IRI subjects with that authority, so one grouped query gives every target's counts.
    None, for `target_facts` to compute, unless every target is an authority target as `targets` writes it and
    the targets hold every IRI subject of the dataset."""
    order: list[str] = []
    for target in targets:
        match = AUTHORITY_SELECTOR.fullmatch(target.selector)
        if target.origin is not None or match is None:
            return None
        order.append(match.group(1))
    labels = {authority: target.label for authority, target in zip(order, targets)}
    focus = {
        authority: (int(count), low, high)
        for authority, count, low, high in select_values(
            endpoint,
            f"SELECT ?a (COUNT(DISTINCT ?s) AS ?n) (MIN(STR(?s)) AS ?low) (MAX(STR(?s)) AS ?high) "
            f"WHERE {{ {SUBJECT_AUTHORITY} }} GROUP BY ?a",
            ("a", "n", "low", "high"),
        )
    }
    if set(focus) != set(labels):
        return None
    predicates = _predicates(endpoint) if per_predicate else None
    each: Sequence[str | None] = [None] if predicates is None else predicates
    keys: dict[str, dict[str, dict[str, KeyCount]]] = {authority: {} for authority in labels}
    for one in each:
        for authority, predicate, key, nodes, triples in select_values(
            endpoint,
            "SELECT ?a ?p ?key (COUNT(DISTINCT ?s) AS ?nodes) (COUNT(*) AS ?triples) "
            f"WHERE {{ {SUBJECT_AUTHORITY} {_pattern(one)} BIND({OBJECT_KEY} AS ?key) }} GROUP BY ?a ?p ?key",
            ("a", "p", "key", "nodes", "triples"),
        ):
            datatype = key if predicate == RDF_TYPE else JSON_DATATYPES.get(key, key)
            keys[authority].setdefault(predicate, {})[datatype] = KeyCount(int(nodes), int(triples))
    with_iri = sorted({p for counts in keys.values() for p, k in counts.items() if p != RDF_TYPE and IRI_KEY in k})
    shapes: dict[str, dict[str, dict[str, ShapeCount]]] = {authority: {} for authority in labels}
    outside: dict[str, set[str]] = {authority: set() for authority in labels}
    for clause in _predicate_clauses(with_iri, per_predicate) if with_iri else []:
        for authority, other, predicate, nodes, triples in select_values(
            endpoint,
            "SELECT ?a ?b ?p (COUNT(DISTINCT ?s) AS ?nodes) (COUNT(*) AS ?triples) "
            f"WHERE {{ {SUBJECT_AUTHORITY} {clause} FILTER(isIRI(?o)) "
            f"{{ SELECT (?s AS ?o) (?a AS ?b) WHERE {{ {SUBJECT_AUTHORITY} }} }} }} GROUP BY ?a ?b ?p",
            ("a", "b", "p", "nodes", "triples"),
        ):
            shapes[authority].setdefault(predicate, {})[labels[other]] = ShapeCount(int(nodes), int(triples))
        for authority, predicate in select_values(
            endpoint,
            f"SELECT DISTINCT ?a ?p WHERE {{ {SUBJECT_AUTHORITY} {clause} FILTER(isIRI(?o)) "
            f"MINUS {{ SELECT (?s AS ?o) WHERE {{ {SUBJECT_AUTHORITY} }} }} }}",
            ("a", "p"),
        ):
            outside[authority].add(predicate)
    with_both = sorted({p for counts in keys.values() for p, k in counts.items() if {IRI_KEY, BNODE_KEY} <= set(k)})
    nonliteral: dict[str, dict[str, KeyCount]] = {authority: {} for authority in labels}
    for clause in _predicate_clauses(with_both, per_predicate) if with_both else []:
        for authority, predicate, nodes, triples in select_values(
            endpoint,
            "SELECT ?a ?p (COUNT(DISTINCT ?s) AS ?nodes) (COUNT(*) AS ?triples) "
            f"WHERE {{ {SUBJECT_AUTHORITY} {clause} FILTER(!isLiteral(?o)) }} GROUP BY ?a ?p",
            ("a", "p", "nodes", "triples"),
        ):
            if {IRI_KEY, BNODE_KEY} <= set(keys[authority].get(predicate, {})):
                nonliteral[authority][predicate] = KeyCount(int(nodes), int(triples))
    stems = _grouped_stems(endpoint, {authority: (low, high) for authority, (_, low, high) in focus.items()})
    return tuple(
        TargetFacts(
            label=labels[authority],
            focus_nodes=focus[authority][0],
            stem=stems[authority],
            keys=keys[authority],
            shapes=shapes[authority],
            nonliteral=nonliteral[authority],
            unshaped=frozenset(
                predicate
                for predicate, counts in keys[authority].items()
                if predicate != RDF_TYPE
                and {IRI_KEY, BNODE_KEY} & set(counts)
                and (BNODE_KEY in counts or not shapes[authority].get(predicate) or predicate in outside[authority])
            ),
        )
        for authority in order
    )


def _grouped_stems(endpoint: str, bounds: Mapping[str, tuple[str, str]]) -> dict[str, str | None]:
    """`_stem` of every authority target at once: the candidates of each, longest first, are checked together, one
    query per round, a target whose candidate some focus node does not start with moving to its next one."""
    candidates: dict[str, list[str]] = {}
    for authority, (low, high) in bounds.items():
        length = 0
        while length < min(len(low), len(high)) and low[length] == high[length]:
            length += 1
        candidates[authority] = [low[: index + 1] for index in reversed(range(length)) if low[index] in STEM_SEPARATORS]
    stems: dict[str, str | None] = {authority: None for authority in bounds}
    pending = {authority for authority, cuts in candidates.items() if cuts}
    while pending:
        rows = " ".join(f"({json.dumps(a)} {json.dumps(candidates[a][0])})" for a in sorted(pending))
        failing = {
            row[0]
            for row in select_values(
                endpoint,
                f"SELECT DISTINCT ?a WHERE {{ VALUES (?a ?c) {{ {rows} }} {SUBJECT_AUTHORITY} "
                "FILTER(!STRSTARTS(STR(?s), ?c)) }",
                ("a",),
            )
        }
        for authority in sorted(pending):
            candidate = candidates[authority].pop(0)
            if authority not in failing:
                too_short = len(candidate) < 3 or (candidate.startswith("http") and len(candidate) < 8)
                stems[authority] = None if too_short else candidate
                pending.discard(authority)
            elif not candidates[authority]:
                pending.discard(authority)
    return stems


def blank_target_facts(endpoint: str, target: Target, per_predicate: bool) -> TargetFacts:
    """The facts of a blank-node target as sheXer sees it in file mode: its focus nodes are the blank nodes with a
    triple, no other target exists, and no IRI stem is kept. A blank object that is itself a focus node of the
    target is counted as `BNode` (sheXer, which skolemizes the focus nodes, would count it as an IRI in the target).
    With `per_predicate`, the grouped queries run once per predicate of the dataset (see `_pattern`)."""
    count = select_values(
        endpoint, f"SELECT (COUNT(DISTINCT ?s) AS ?n) WHERE {{ {{ {target.selector} }} ?s ?p ?o }}", ("n",)
    )[0][0]
    keys = _key_counts(endpoint, target.selector, _predicates(endpoint) if per_predicate else None)
    return TargetFacts(
        label=target.label,
        focus_nodes=int(count),
        stem=None,
        keys=keys,
        shapes={},
        nonliteral=_nonliteral(endpoint, target.selector, keys, per_predicate),
        unshaped=frozenset(predicate for predicate, counts in keys.items() if {IRI_KEY, BNODE_KEY} & set(counts)),
    )


def _predicates(endpoint: str) -> list[str]:
    """The predicates of the dataset."""
    return [row[0] for row in select_values(endpoint, "SELECT DISTINCT ?p WHERE { ?s ?p ?o }", ("p",))]


def _pattern(predicate: str | None) -> str:
    """The triple pattern of a query grouped by ?p: `?s ?p ?o`, or one constant predicate bound to ?p. QLever's grouped
    queries over `?s ?p ?o` ran out of its memory on LinkedTCGA-E (57 M focus nodes), even with VALUES ?p, while the
    same queries with a constant predicate fit."""
    return "?s ?p ?o" if predicate is None else f"?s <{predicate}> ?o BIND(<{predicate}> AS ?p)"


def _key_counts(endpoint: str, selector: str, predicates: Sequence[str] | None) -> dict[str, dict[str, KeyCount]]:
    """Predicate -> key -> count, for the focus nodes of one selector: one query, or one per given predicate. A flat
    GROUP BY: a per-subject grouping first exceeded QLever's memory limit on LinkedTCGA-E (345 M triples)."""
    counts: dict[str, dict[str, KeyCount]] = {}
    each: Sequence[str | None] = [None] if predicates is None else predicates
    for one in each:
        for predicate, key, nodes, triples in select_values(
            endpoint,
            "SELECT ?p ?key (COUNT(DISTINCT ?s) AS ?nodes) (COUNT(*) AS ?triples) "
            f"WHERE {{ {{ {selector} }} {_pattern(one)} BIND({OBJECT_KEY} AS ?key) }} GROUP BY ?p ?key",
            ("p", "key", "nodes", "triples"),
        ):
            datatype = key if predicate == RDF_TYPE else JSON_DATATYPES.get(key, key)
            counts.setdefault(predicate, {})[datatype] = KeyCount(int(nodes), int(triples))
    return counts


def _shape_counts(
    endpoint: str,
    selector: str,
    targets: Sequence[Target],
    keys: Mapping[str, Mapping[str, KeyCount]],
    per_predicate: bool,
) -> dict[str, dict[str, ShapeCount]]:
    """Predicate -> target label -> count of the IRI objects that are focus nodes of that target, one query per
    target (and per predicate with `per_predicate`), for the predicates with IRI objects."""
    predicates = sorted(predicate for predicate, counts in keys.items() if predicate != RDF_TYPE and IRI_KEY in counts)
    if not predicates:
        return {}
    shapes: dict[str, dict[str, ShapeCount]] = {}
    for other in targets:
        for clause in _predicate_clauses(predicates, per_predicate):
            for predicate, nodes, triples in select_values(
                endpoint,
                f"SELECT ?p (COUNT(DISTINCT ?s) AS ?nodes) (COUNT(*) AS ?triples) WHERE {{ {{ {selector} }} "
                f"{clause} FILTER(isIRI(?o)) "
                f"{{ SELECT (?s AS ?o) WHERE {{ {{ {other.selector} }} }} }} }} GROUP BY ?p",
                ("p", "nodes", "triples"),
            ):
                shapes.setdefault(predicate, {})[other.label] = ShapeCount(int(nodes), int(triples))
    return shapes


def _nonliteral(
    endpoint: str, selector: str, keys: Mapping[str, Mapping[str, KeyCount]], per_predicate: bool
) -> dict[str, KeyCount]:
    """The count over IRI and blank objects together, for the predicates that have both: one query, or one per
    predicate with `per_predicate`."""
    both = sorted(predicate for predicate, counts in keys.items() if {IRI_KEY, BNODE_KEY} <= set(counts))
    if not both:
        return {}
    return {
        predicate: KeyCount(int(nodes), int(triples))
        for clause in _predicate_clauses(both, per_predicate)
        for predicate, nodes, triples in select_values(
            endpoint,
            f"SELECT ?p (COUNT(DISTINCT ?s) AS ?nodes) (COUNT(*) AS ?triples) WHERE {{ {{ {selector} }} "
            f"{clause} FILTER(!isLiteral(?o)) }} GROUP BY ?p",
            ("p", "nodes", "triples"),
        )
    }


def _predicate_clauses(predicates: Sequence[str], per_predicate: bool) -> list[str]:
    """The triple patterns restricted to the given predicates: one with VALUES ?p, or one per predicate."""
    if per_predicate:
        return [_pattern(predicate) for predicate in predicates]
    values = " ".join(f"<{predicate}>" for predicate in predicates)
    return [f"VALUES ?p {{ {values} }} {_pattern(None)}"]


def _unshaped(
    endpoint: str,
    selector: str,
    targets: Sequence[Target],
    keys: Mapping[str, Mapping[str, KeyCount]],
    shapes: Mapping[str, Mapping[str, ShapeCount]],
) -> frozenset[str]:
    """The predicates with an IRI or blank object that is the focus node of no target. A blank object is in no IRI
    target; without any object in a target, or with one target holding all of them, the counts decide. Otherwise
    the objects outside the target holding most of them are fetched, and those found in the other targets
    dropped: the only step whose memory depends on the data."""
    selectors = {target.label: target.selector for target in targets}
    unshaped: set[str] = set()
    for predicate, counts in keys.items():
        if predicate == RDF_TYPE or not {IRI_KEY, BNODE_KEY} & set(counts):
            continue
        in_targets = shapes.get(predicate, {})
        if BNODE_KEY in counts or not in_targets:
            unshaped.add(predicate)
            continue
        if any(count.triples == counts[IRI_KEY].triples for count in in_targets.values()):
            continue
        largest = max(in_targets, key=lambda label: in_targets[label].triples)
        remaining = {
            row[0]
            for row in select_values(
                endpoint,
                f"SELECT DISTINCT ?o WHERE {{ {{ {selector} }} ?s <{predicate}> ?o FILTER(isIRI(?o)) "
                f"MINUS {{ SELECT (?s AS ?o) WHERE {{ {{ {selectors[largest]} }} }} }} }}",
                ("o",),
            )
        }
        for label in in_targets:
            if label == largest or not remaining:
                continue
            for chunk in _chunks(sorted(remaining), OBJECTS_PER_QUERY):
                values = " ".join(f"<{iri}>" for iri in chunk)
                remaining -= {
                    row[0]
                    for row in select_values(
                        endpoint,
                        f"SELECT DISTINCT ?o WHERE {{ VALUES ?o {{ {values} }} "
                        f"{{ SELECT (?s AS ?o) WHERE {{ {{ {selectors[label]} }} }} }} }}",
                        ("o",),
                    )
                }
        if remaining:
            unshaped.add(predicate)
    return frozenset(unshaped)


def _chunks(items: Sequence[str], size: int) -> list[Sequence[str]]:
    return [items[start : start + size] for start in range(0, len(items), size)]


def _stem(endpoint: str, selector: str, low: str, high: str) -> str | None:
    """sheXer's IRI stem of the focus nodes: their longest common prefix cut after its last `:`, `/` or `#`, or
    None if it has none or is too short (under 3 characters, or `http…` under 8). The longest common prefix of a
    set lies within that of its least and greatest member; each candidate is checked, since the endpoint's string
    order need not be code-point order."""
    length = 0
    while length < min(len(low), len(high)) and low[length] == high[length]:
        length += 1
    for cut in reversed([index + 1 for index, char in enumerate(low[:length]) if char in STEM_SEPARATORS]):
        candidate = low[:cut]
        outside = select_values(
            endpoint,
            f"SELECT ?s WHERE {{ {{ {selector} }} FILTER(!STRSTARTS(STR(?s), {json.dumps(candidate)})) }} LIMIT 1",
            ("s",),
        )
        if not outside:
            too_short = len(candidate) < 3 or (candidate.startswith("http") and len(candidate) < 8)
            return None if too_short else candidate
    return None
