"""Merging of identical shapes: targets whose shapes are equal up to their label become one target, whose
selector is the union of theirs, and every reference to a merged label points at the kept one."""

import json
from collections.abc import Sequence
from dataclasses import dataclass, replace

from pyrudof import ReaderMode, Rudof, RudofConfig, ShExFormat

from targets import BlankOrigin, Target

UNORDERED: frozenset[str] = frozenset({"expressions", "shapeExprs", "values"})


@dataclass(frozen=True)
class MergeGroup:
    """Targets merged into one: the label kept and the labels merged into it, in target order."""

    kept: str
    merged: tuple[str, ...]


def merged(
    shexc: str, found: Sequence[Target], shapes_namespace: str
) -> tuple[str, tuple[Target, ...], tuple[MergeGroup, ...]]:
    """The schema, targets and merge groups after merging every set of identical shapes into the shape of its
    first target, until no two shapes are identical. IRI and blank-node targets are only merged among their own
    kind. Without any merge, the schema text is returned unchanged."""
    rudof = Rudof(RudofConfig())
    rudof.read_shex(shexc, base=shapes_namespace, reader_mode=ReaderMode.Strict)
    schema: object = json.loads(rudof.serialize_current_shex(format=ShExFormat.ShExJ))
    if not isinstance(schema, dict):
        raise TypeError(f"expected a ShExJ schema object, got {type(schema).__name__}")
    targets = list(found)
    kept_of: dict[str, str] = {}
    while rename := _identical(schema, targets):
        for label, kept in list(kept_of.items()):
            kept_of[label] = rename.get(kept, kept)
        kept_of.update(rename)
        schema["shapes"] = [shape for shape in schema["shapes"] if shape.get("id") not in rename]
        _rewrite_references(schema["shapes"], rename)
        targets = _merged_targets(targets, rename)
    if not kept_of:
        return shexc, tuple(found), ()
    order = [target.label for target in found]
    groups = tuple(
        MergeGroup(kept, tuple(sorted((label for label, into in kept_of.items() if into == kept), key=order.index)))
        for kept in sorted(set(kept_of.values()), key=order.index)
    )
    rudof = Rudof(RudofConfig())
    rudof.read_shex(json.dumps(schema), format=ShExFormat.ShExJ, base=shapes_namespace, reader_mode=ReaderMode.Strict)
    return str(rudof.serialize_current_shex(format=ShExFormat.ShExC)), tuple(targets), groups


def _identical(schema: dict[str, object], targets: list[Target]) -> dict[str, str]:
    """Label -> kept label, for every target whose shape equals the shape of an earlier target of its kind."""
    shapes = schema.get("shapes")
    by_label = {shape["id"]: shape for shape in (shapes if isinstance(shapes, list) else []) if isinstance(shape, dict)}
    first: dict[tuple[bool, str], str] = {}
    rename: dict[str, str] = {}
    for target in targets:
        if target.label not in by_label:
            continue
        key = (target.origin is None, _canonical(by_label[target.label].get("shapeExpr")))
        if key in first:
            rename[target.label] = first[key]
        else:
            first[key] = target.label
    return rename


def _canonical(node: object) -> str:
    """A shape expression as JSON, with the members of unordered lists (EachOf, ShapeOr, value sets) sorted."""
    return json.dumps(_sorted(node), sort_keys=True)


def _sorted(node: object) -> object:
    if isinstance(node, dict):
        return {
            key: sorted((_sorted(item) for item in value), key=lambda item: json.dumps(item, sort_keys=True))
            if key in UNORDERED and isinstance(value, list)
            else _sorted(value)
            for key, value in node.items()
        }
    if isinstance(node, list):
        return [_sorted(item) for item in node]
    return node


def _rewrite_references(node: object, rename: dict[str, str]) -> None:
    """Points every shape reference (a label as a value expression or an OR member) at its kept label, dropping
    the OR members that become duplicates."""
    if isinstance(node, dict):
        value = node.get("valueExpr")
        if isinstance(value, str):
            node["valueExpr"] = rename.get(value, value)
        members = node.get("shapeExprs")
        if node.get("type") == "ShapeOr" and isinstance(members, list):
            rewritten: list[object] = []
            for member in members:
                member = rename.get(member, member) if isinstance(member, str) else member
                if member not in rewritten:
                    rewritten.append(member)
            node["shapeExprs"] = rewritten
        for child in node.values():
            _rewrite_references(child, rename)
        if isinstance(value, dict) and value.get("type") == "ShapeOr" and len(value["shapeExprs"]) == 1:
            node["valueExpr"] = value["shapeExprs"][0]
    elif isinstance(node, list):
        for item in node:
            _rewrite_references(item, rename)


def _merged_targets(targets: list[Target], rename: dict[str, str]) -> list[Target]:
    """The targets with each merged one folded into its kept target (union of selectors) and blank-node origins
    pointing at kept labels."""
    selectors: dict[str, list[str]] = {target.label: [target.selector] for target in targets}
    for label, kept in rename.items():
        selectors[kept].extend(selectors.pop(label))
    result = []
    for target in targets:
        if target.label in rename:
            continue
        parts = selectors[target.label]
        selector = (
            parts[0]
            if len(parts) == 1
            else "SELECT DISTINCT ?s WHERE { " + " UNION ".join(f"{{ {part} }}" for part in parts) + " }"
        )
        origin = target.origin
        if origin is not None and origin.referrer in rename:
            origin = BlankOrigin(rename[origin.referrer], origin.predicate)
        result.append(replace(target, selector=selector, origin=origin))
    return result
