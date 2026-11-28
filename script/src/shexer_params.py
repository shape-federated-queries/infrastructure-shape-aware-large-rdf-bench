"""sheXer parameters for exact shapes: the fixed parameters and the profiles that vary the rest."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Final

from shexer.consts import TURTLE

from targets import Target, shexer_shape_map


@dataclass(frozen=True)
class ShexerProfile:
    """The sheXer parameters a profile varies; all other parameters are fixed for exact shapes."""

    name: str
    detect_minimal_iri: bool
    disable_or_statements: bool


EXACT_SHAPE_PARAMS: Final[dict[str, object]] = {
    "instances_cap": -1,
    "all_instances_are_compliant_mode": True,
    "infer_numeric_types_for_untyped_literals": False,
    "allow_opt_cardinality": False,
    "disable_exact_cardinality": True,
    "namespaces_to_ignore": None,
    "limit_remote_instances": -1,
    "depth_for_building_subgraph": 1,
    "track_classes_for_entities_at_last_depth_level": False,
}

PROFILES: Final[tuple[ShexerProfile, ...]] = (
    ShexerProfile(name="baseline", detect_minimal_iri=False, disable_or_statements=True),
    ShexerProfile(name="iri_regex", detect_minimal_iri=True, disable_or_statements=True),
    ShexerProfile(name="or_classes", detect_minimal_iri=False, disable_or_statements=False),
    ShexerProfile(name="iri_regex_or_classes", detect_minimal_iri=True, disable_or_statements=False),
)

SHAPES_PREFIX: Final = "shapes"


def shaper_params(
    profile: ShexerProfile, endpoint: str, shapes_namespace: str, targets: Sequence[Target]
) -> dict[str, object]:
    """All keyword arguments of `Shaper` for one profile against one dataset's endpoint, one shape per target."""
    return {
        **_profile_params(profile, shapes_namespace),
        "url_endpoint": endpoint,
        "shape_map_raw": shexer_shape_map(targets),
    }


def file_shaper_params(
    profile: ShexerProfile, raw_graph: str, shapes_namespace: str, nodes: Sequence[tuple[str, str]]
) -> dict[str, object]:
    """All keyword arguments of `Shaper` for one profile over a Turtle graph given as a string, with an explicit
    shape map: each (node in Turtle syntax, shape label) pair."""
    return {
        **_profile_params(profile, shapes_namespace),
        "raw_graph": raw_graph,
        "input_format": TURTLE,
        "shape_map_raw": "\n".join(f"{node}@<{label}>" for node, label in nodes),
    }


def _profile_params(profile: ShexerProfile, shapes_namespace: str) -> dict[str, object]:
    return {
        **EXACT_SHAPE_PARAMS,
        "detect_minimal_iri": profile.detect_minimal_iri,
        "disable_or_statements": profile.disable_or_statements,
        "shapes_namespace": shapes_namespace,
        "namespaces_dict": {shapes_namespace: SHAPES_PREFIX},
        "disable_comments": True,
        "all_classes_mode": False,
    }
