"""The run config: which target families and sheXer profiles every node generates, the same file for all endpoints."""

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from json_input import json_object, json_string, json_strings
from shexer_params import PROFILES, ShexerProfile
from targets import TargetFamily, parse_family

# How the shapes are generated: by sheXer, or by shexer-lite (the same shapes from SPARQL aggregates).
GENERATORS: Final = ("shexer", "shexer_lite")


@dataclass(frozen=True)
class RunConfig:
    """What every node generates; the same file for all endpoints, only the dataset differs."""

    shapes_namespace: str
    families: tuple[TargetFamily, ...]
    profiles: tuple[ShexerProfile, ...]
    blank_depth: int
    generator: str

    def namespace(self, dataset: str) -> str:
        """The shapes namespace of one dataset, from the template's {dataset} placeholder."""
        return self.shapes_namespace.format(dataset=dataset)


def load_config(path: Path) -> RunConfig:
    """Reads the run config; raises ValueError on unknown keys, families, profiles or generator."""
    where = str(path)
    document = json_object(
        json.loads(path.read_text()), {"shapes_namespace", "families", "profiles", "blank_depth", "generator"}, where
    )
    profiles = {profile.name: profile for profile in PROFILES}
    unknown = [name for name in json_strings(document, "profiles", where) if name not in profiles]
    if unknown:
        raise ValueError(f"{where}: unknown profiles {unknown}, expected some of {sorted(profiles)}")
    blank_depth = document["blank_depth"]
    if not isinstance(blank_depth, int) or isinstance(blank_depth, bool) or blank_depth < 0:
        raise ValueError(f"{where}: blank_depth must be a non-negative integer, got {blank_depth!r}")
    generator = json_string(document, "generator", where)
    if generator not in GENERATORS:
        raise ValueError(f"{where}: unknown generator {generator!r}, expected one of {list(GENERATORS)}")
    return RunConfig(
        shapes_namespace=json_string(document, "shapes_namespace", where),
        families=tuple(parse_family(name, where) for name in json_strings(document, "families", where)),
        profiles=tuple(profiles[name] for name in json_strings(document, "profiles", where)),
        blank_depth=blank_depth,
        generator=generator,
    )
