"""The shapes sheXer writes for our fixed parameters (`shexer_params.EXACT_SHAPE_PARAMS`), built from the facts of
`shexer_lite.facts` by the rules in SHEXER_LITE_PLAN.md, "sheXer rules"."""

import json
import sys
from collections.abc import Sequence

from pyrudof import ReaderMode, Rudof, RudofConfig, ShExFormat

from shexer_lite.facts import BNODE_KEY, IRI_KEY, RDF_TYPE, KeyCount, TargetFacts
from shexer_params import ShexerProfile


def shexc(profile: ShexerProfile, facts: Sequence[TargetFacts], shapes_namespace: str) -> str:
    """The ShExC of the IRI targets' shapes for one profile, as sheXer's `Shaper.shex_graph` returns it for them,
    up to the order of constraints and of `OR` members. The shapes namespace is the schema's base."""
    order = [target.label for target in facts]
    schema = {
        "@context": "http://www.w3.org/ns/shex.jsonld",
        "type": "Schema",
        "shapes": [_declaration(target, profile, order) for target in facts],
    }
    rudof = Rudof(RudofConfig())
    rudof.read_shex(json.dumps(schema), format=ShExFormat.ShExJ, base=shapes_namespace, reader_mode=ReaderMode.Strict)
    return str(rudof.serialize_current_shex(format=ShExFormat.ShExC))


def blank_declaration(profile: ShexerProfile, facts: TargetFacts) -> dict[str, object]:
    """The ShExJ shape declaration of a blank-node target, as `blank_shapes.blank_shape` returns it (the same in
    every profile, since a blank target has no stem and refers to no shape); raises KeyError if its focus nodes
    have no triple, since sheXer then removes the shape."""
    if not facts.keys:
        raise KeyError(f"sheXer produced no shape {facts.label}")
    return _declaration(facts, profile, [])


def _declaration(target: TargetFacts, profile: ShexerProfile, order: list[str]) -> dict[str, object]:
    constraints = [
        constraint
        for predicate in sorted(target.keys)
        for constraint in _constraints(target, predicate, profile, order)
    ]
    shape: dict[str, object] = {
        "type": "Shape",
        "expression": constraints[0] if len(constraints) == 1 else {"type": "EachOf", "expressions": constraints},
    }
    expression: dict[str, object] = shape
    if profile.detect_minimal_iri and target.stem is not None:
        stem = {"type": "NodeConstraint", "values": [{"type": "IriStem", "stem": target.stem}]}
        expression = {"type": "ShapeAnd", "shapeExprs": [stem, shape]}
    return {"type": "ShapeDecl", "id": target.label, "shapeExpr": expression}


def _constraints(
    target: TargetFacts, predicate: str, profile: ShexerProfile, order: list[str]
) -> list[dict[str, object]]:
    """The triple constraints of one predicate: one per class of `rdf:type`, one per literal datatype, and one for
    its IRI and blank objects together."""
    counts = target.keys[predicate]
    if predicate == RDF_TYPE:
        return [
            _triple(predicate, {"type": "NodeConstraint", "values": [key]}, count, target.focus_nodes)
            for key, count in sorted(counts.items())
        ]
    result = [
        _triple(predicate, {"type": "NodeConstraint", "datatype": key}, count, target.focus_nodes)
        for key, count in sorted(counts.items())
        if key not in (IRI_KEY, BNODE_KEY)
    ]
    if IRI_KEY in counts and BNODE_KEY in counts:
        kind, general = "nonliteral", target.nonliteral[predicate]
    elif IRI_KEY in counts:
        kind, general = "iri", counts[IRI_KEY]
    elif BNODE_KEY in counts:
        kind, general = "bnode", counts[BNODE_KEY]
    else:
        return result
    references = _references(target, predicate, general, profile, order)
    value: object = {"type": "NodeConstraint", "nodeKind": kind}
    if len(references) == 1:
        value = references[0]
    elif references:
        value = {"type": "ShapeOr", "shapeExprs": references}
    return [*result, _triple(predicate, value, general, target.focus_nodes)]


def _references(
    target: TargetFacts, predicate: str, general: KeyCount, profile: ShexerProfile, order: list[str]
) -> list[str]:
    """The shapes the IRI and blank objects of a predicate refer to; empty for the bare node kind."""
    shapes = target.shapes.get(predicate, {})
    if not shapes:
        return []
    if not profile.disable_or_statements:
        return [] if predicate in target.unshaped else sorted(shapes, key=order.index)
    most = max(count.nodes for count in shapes.values())
    top = [label for label, count in shapes.items() if count.nodes == most]
    covering = sorted((label for label in top if shapes[label].triples == general.triples), key=order.index)
    if covering and len(covering) < len(top):
        print(
            f"shexer-lite: {target.label} {predicate}: shapes {sorted(top)} tie, only {covering} hold every object; "
            f"sheXer's choice depends on the endpoint's result order, writing {covering[0]}",
            file=sys.stderr,
        )
    return covering[:1]


def _triple(predicate: str, value: object, count: KeyCount, focus_nodes: int) -> dict[str, object]:
    """A triple constraint with sheXer's cardinality: `*` if some focus node has no such object, none if every one
    has exactly one, `+` otherwise."""
    constraint: dict[str, object] = {"type": "TripleConstraint", "predicate": predicate, "valueExpr": value}
    if count.nodes < focus_nodes:
        constraint.update({"min": 0, "max": -1})
    elif count.triples > count.nodes:
        constraint.update({"min": 1, "max": -1})
    return constraint
