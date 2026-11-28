"""Statistics of a profile's shape index, reported next to its verification: how much the targets overlap and
how precise the IRI constraints are."""

import json
import re
from collections.abc import Sequence

from sparql import select_column
from targets import Target
from verify import triple_constraints

BROAD_STEM = re.compile(r"[^:/?#]+:(//[^/?#]*)?/?")
IRI_KINDS = frozenset({"iri", "nonliteral"})


def overlapping_entities(endpoint: str, targets: Sequence[Target]) -> int:
    """The number of IRI focus nodes selected by two or more IRI targets."""
    iri_targets = [target for target in targets if target.origin is None]
    if len(iri_targets) < 2:
        return 0
    union = " UNION ".join(
        f"{{ SELECT ?s ({index} AS ?t) WHERE {{ {{ {target.selector} }} }} }}"
        for index, target in enumerate(iri_targets)
    )
    query = (
        f"SELECT (COUNT(*) AS ?n) WHERE {{ SELECT ?s WHERE {{ {union} }} GROUP BY ?s HAVING (COUNT(DISTINCT ?t) > 1) }}"
    )
    return int(select_column(endpoint, query, "n")[0])


def iri_regexes(shexj: str) -> list[dict[str, object]]:
    """Per shape with an IRI stem (`detect_minimal_iri`), the stem, and whether it is broad: a scheme, or a
    scheme and an authority, without any path."""
    found = []
    for shape in _shapes(shexj):
        expression = shape.get("shapeExpr")
        members = (
            expression.get("shapeExprs")
            if isinstance(expression, dict) and expression.get("type") == "ShapeAnd"
            else []
        )
        for member in members if isinstance(members, list) else []:
            values = (
                member.get("values") if isinstance(member, dict) and member.get("type") == "NodeConstraint" else None
            )
            for value in values if isinstance(values, list) else []:
                if isinstance(value, dict) and value.get("type") == "IriStem":
                    stem = str(value["stem"])
                    found.append({"shape": shape["id"], "stem": stem, "broad": BROAD_STEM.fullmatch(stem) is not None})
    return found


def iri_options(shexj: str) -> list[dict[str, str]]:
    """The (shape, predicate) pairs whose value expression admits an IRI without a shape reference: `IRI`,
    `NONLITERAL`, or an OR with one of them."""
    found = []
    for shape in _shapes(shexj):
        for constraint in triple_constraints(shape):
            value = constraint.get("valueExpr")
            members = value.get("shapeExprs") if isinstance(value, dict) and value.get("type") == "ShapeOr" else [value]
            if any(
                isinstance(member, dict)
                and member.get("type") == "NodeConstraint"
                and member.get("nodeKind") in IRI_KINDS
                for member in (members if isinstance(members, list) else [])
            ):
                found.append({"shape": str(shape["id"]), "predicate": str(constraint["predicate"])})
    return sorted(found, key=lambda pair: (pair["shape"], pair["predicate"]))


def _shapes(shexj: str) -> list[dict[str, object]]:
    schema: object = json.loads(shexj)
    shapes = schema.get("shapes", []) if isinstance(schema, dict) else []
    return [shape for shape in shapes if isinstance(shape, dict)]
