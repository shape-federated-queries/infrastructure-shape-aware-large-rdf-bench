"""Shape targets: the IRI subjects of a dataset grouped by a target family, each group selected by a SPARQL query."""

import json
import re
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Final

from json_input import json_list, json_object, json_string
from sparql import select_column


class TargetFamily(Enum):
    """How the IRI subjects of a dataset are grouped into shape targets."""

    CLASS_AUTHORITY = "class_authority"
    AUTHORITY = "authority"
    CLASS_PATH = "class_path"
    PATH = "path"


@dataclass(frozen=True)
class BlankOrigin:
    """Where the focus nodes of a blank-node target come from: the objects of `predicate` for the focus nodes of the target `referrer`."""

    referrer: str
    predicate: str


@dataclass(frozen=True)
class Target:
    """One shape target: the shape's label and the SPARQL query selecting its focus nodes as ?s."""

    label: str
    selector: str
    origin: BlankOrigin | None = None


AUTHORITY_OF_SUBJECT: Final = 'REPLACE(STR(?s), "^([^:/?#]+:(//[^/?#]*)?).*$", "$1")'
PATH_OF_SUBJECT: Final = 'REPLACE(STR(?s), "^(.*[/#])[^/#]*$", "$1")'


def targets(family: TargetFamily, endpoint: str, shapes_namespace: str, blank_depth: int) -> tuple[Target, ...]:
    """The targets of a family over the IRI subjects of the endpoint's dataset, followed by the blank-node
    targets reachable from them in at most `blank_depth` steps."""
    match family:
        case TargetFamily.AUTHORITY:
            found = _group_targets(endpoint, AUTHORITY_OF_SUBJECT, "Authority_", untyped_only=False)
        case TargetFamily.CLASS_AUTHORITY:
            found = _class_targets(endpoint) + _group_targets(
                endpoint, AUTHORITY_OF_SUBJECT, "Authority_", untyped_only=True
            )
        case TargetFamily.CLASS_PATH | TargetFamily.PATH:
            raise NotImplementedError(f"{family.value}: the path expression is not fixed yet")
    iri_targets = _labelled(found, shapes_namespace)
    return iri_targets + _blank_targets(endpoint, iri_targets, shapes_namespace, blank_depth)


def parse_family(name: str, where: str) -> TargetFamily:
    """The target family with this name; raises ValueError naming the file and the known families."""
    try:
        return TargetFamily(name)
    except ValueError:
        known = [family.value for family in TargetFamily]
        raise ValueError(f"{where}: unknown target family {name!r}, expected one of {known}") from None


def write_targets(path: Path, family: TargetFamily, found: Sequence[Target]) -> None:
    """Writes the targets of a family as JSON, to hand to the other project or to rerun sheXer on the same targets."""
    document = {"family": family.value, "targets": [_target_entry(target) for target in found]}
    path.write_text(json.dumps(document, indent=2) + "\n")


def read_targets(path: Path) -> tuple[TargetFamily, tuple[Target, ...]]:
    """Reads targets written by `write_targets`, possibly edited by hand; raises ValueError on any other content."""
    where = str(path)
    document = json_object(json.loads(path.read_text()), {"family", "targets"}, where)
    return parse_family(json_string(document, "family", where), where), tuple(
        _parse_target(entry, where) for entry in json_list(document, "targets", where)
    )


def _target_entry(target: Target) -> dict[str, object]:
    entry: dict[str, object] = {"label": target.label, "selector": target.selector}
    if target.origin is not None:
        entry["origin"] = {"referrer": target.origin.referrer, "predicate": target.origin.predicate}
    return entry


def _parse_target(value: object, where: str) -> Target:
    keys = {"label", "selector", "origin"} if isinstance(value, dict) and "origin" in value else {"label", "selector"}
    entry = json_object(value, keys, where)
    origin = None
    if "origin" in entry:
        fields = json_object(entry["origin"], {"referrer", "predicate"}, where)
        origin = BlankOrigin(json_string(fields, "referrer", where), json_string(fields, "predicate", where))
    return Target(json_string(entry, "label", where), json_string(entry, "selector", where), origin)


def shexer_shape_map(targets: Iterable[Target]) -> str:
    """The shape map that makes sheXer build one shape per target, under the target's label."""
    return "\n".join(f"SPARQL'{target.selector}'@<{target.label}>" for target in targets)


def _group_targets(
    endpoint: str, group_of_subject: str, label_prefix: str, untyped_only: bool
) -> list[tuple[str, str]]:
    untyped = " MINUS { ?s a ?c FILTER(isIRI(?c)) }" if untyped_only else ""
    # The group is computed once per distinct subject, not once per triple (which exceeds QLever's memory limit
    # on the largest datasets).
    subjects = f"{{ SELECT DISTINCT ?s WHERE {{ ?s ?p ?o FILTER(isIRI(?s)){untyped} }} }}"
    groups = select_column(endpoint, f"SELECT DISTINCT ?g WHERE {{ {subjects} BIND({group_of_subject} AS ?g) }}", "g")
    return [
        (
            label_prefix + re.sub(r"^[^:]+://", "", group),
            f'SELECT ?s WHERE {{ {subjects} FILTER({group_of_subject} = "{group}") }}',
        )
        for group in sorted(groups)
    ]


def _class_targets(endpoint: str) -> list[tuple[str, str]]:
    """One target per class of the IRI subjects, named `Class_<local name>`, or `Class_<authority>_<local name>`
    for every class whose local name another class shares."""
    classes = sorted(
        select_column(endpoint, "SELECT DISTINCT ?c WHERE { ?s a ?c FILTER(isIRI(?s) && isIRI(?c)) }", "c")
    )
    local_names = Counter(_local_name(class_iri) for class_iri in classes)
    return [
        (
            "Class_" + _local_name(class_iri)
            if local_names[_local_name(class_iri)] == 1
            else f"Class_{_authority(class_iri)}_{_local_name(class_iri)}",
            f"SELECT ?s WHERE {{ ?s a <{class_iri}> FILTER(isIRI(?s)) }}",
        )
        for class_iri in classes
    ]


def _authority(iri: str) -> str:
    """The authority of an IRI without its scheme (`dbpedia.org`), or the scheme for an IRI without one (`urn`)."""
    match = re.match(r"^([^:/?#]+):(//([^/?#]*))?", iri)
    if match is None:
        return ""
    return match.group(3) if match.group(3) else match.group(1)


def _blank_selector(referrer: Target, predicate: str) -> str:
    """The selector of the blank-node objects of `predicate` for the focus nodes of `referrer`."""
    return (
        f"SELECT DISTINCT ?s WHERE {{ {{ SELECT ?r WHERE {{ {{ {referrer.selector} }} BIND(?s AS ?r) }} }} "
        f"?r <{predicate}> ?s FILTER(isBlank(?s)) }}"
    )


def _blank_targets(
    endpoint: str, referrers: tuple[Target, ...], shapes_namespace: str, depth: int
) -> tuple[Target, ...]:
    """The blank-node targets reachable from `referrers` in at most `depth` steps: one per (referrer, predicate)
    whose objects include blank nodes, labelled `Blank_<referrer>_<predicate local name>`."""
    if not select_column(endpoint, "SELECT ?b WHERE { ?s ?p ?b FILTER(isBlank(?b)) } LIMIT 1", "b"):
        return ()
    used = {target.label.removeprefix(shapes_namespace) for target in referrers}
    found: list[Target] = []
    level = referrers
    for _ in range(depth):
        level = tuple(
            Target(
                label=shapes_namespace
                + _unique_label(
                    f"Blank_{referrer.label.removeprefix(shapes_namespace)}_{_local_name(predicate)}", used
                ),
                selector=_blank_selector(referrer, predicate),
                origin=BlankOrigin(referrer.label, predicate),
            )
            for referrer in level
            for predicate in sorted(
                select_column(
                    endpoint,
                    f"SELECT DISTINCT ?p WHERE {{ {{ {referrer.selector} }} ?s ?p ?b FILTER(isBlank(?b)) }}",
                    "p",
                )
            )
        )
        found.extend(level)
    return tuple(found)


def _local_name(iri: str) -> str:
    return re.split(r"[/#]", iri.rstrip("/#"))[-1]


def _unique_label(name: str, used: set[str]) -> str:
    base = re.sub(r"[^A-Za-z0-9._-]", "_", name).strip("_.")
    label, counter = base, 2
    while label in used:
        label, counter = f"{base}_{counter}", counter + 1
    used.add(label)
    return label


def _labelled(found: list[tuple[str, str]], shapes_namespace: str) -> tuple[Target, ...]:
    used: set[str] = set()
    return tuple(
        Target(label=shapes_namespace + _unique_label(name, used), selector=selector) for name, selector in found
    )
