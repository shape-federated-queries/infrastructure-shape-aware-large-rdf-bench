"""Generates and verifies the exact sheXer shapes of one dataset's endpoint, for every target family and profile of the run config."""

import argparse
import hashlib
import json
import sys
import time
from collections.abc import Sequence
from dataclasses import asdict, dataclass, field
from importlib.metadata import version
from pathlib import Path

from shexer.shaper import Shaper

from blank_shapes import blank_shape, with_blank_shapes
from config import GENERATORS, RunConfig, load_config
from merge import MergeGroup, merged
from shexer_lite.facts import TargetFacts, authority_target_facts, blank_target_facts, target_facts
from shexer_lite.schema import blank_declaration
from shexer_lite.schema import shexc as lite_shexc
from shexer_params import shaper_params
from stats import iri_options, iri_regexes, overlapping_entities
from targets import Target, TargetFamily, read_targets, targets, write_targets
from verify import Coverage, Validated, closed_shexj, coverage, verify_target


@dataclass(frozen=True)
class Generated:
    """One profile's generated schema and targets, written and awaiting verification."""

    family: TargetFamily
    profile: str
    generator: str
    shexc: str
    targets: tuple[Target, ...]
    groups: tuple[MergeGroup, ...]
    seconds: float | None


@dataclass
class Reuse:
    """Verification results shared by the profiles of a run: the local validations of `verify_target`, and the
    coverage and overlap counts, which depend only on the set of targets' kinds and selectors."""

    validated: Validated = field(default_factory=dict)
    coverage: dict[tuple[tuple[bool, str], ...], Coverage] = field(default_factory=dict)
    overlapping: dict[tuple[tuple[bool, str], ...], int] = field(default_factory=dict)


@dataclass(frozen=True)
class Arguments:
    """The command line of one node's run."""

    dataset: str
    endpoint: str
    config: Path
    out: Path
    targets: tuple[Path, ...]
    generator: str | None
    per_predicate: bool
    verify_only: Path | None
    families: tuple[TargetFamily, ...] | None
    no_verify: bool = False


def _arguments(argv: Sequence[str]) -> Arguments:
    parser = argparse.ArgumentParser(description="Generate and verify exact sheXer shapes for one dataset's endpoint.")
    parser.add_argument(
        "--dataset", required=True, help="dataset name, used in the shapes namespace and the output path"
    )
    parser.add_argument("--endpoint", required=True, help="SPARQL endpoint of the dataset")
    parser.add_argument("--config", required=True, type=Path, help="run config (families and profiles)")
    parser.add_argument(
        "--out", required=True, type=Path, help="output directory; shapes go to <out>/<dataset>/<family>/"
    )
    parser.add_argument(
        "--targets",
        action="append",
        default=[],
        type=Path,
        help="targets.json of one family, instead of discovery; repeatable",
    )
    parser.add_argument("--generator", choices=GENERATORS, help="shape generator, instead of the run config's")
    parser.add_argument(
        "--per-predicate",
        action="store_true",
        help="shexer-lite: run its grouped queries once per predicate of the dataset, for endpoints that run out of "
        "memory otherwise",
    )
    parser.add_argument(
        "--verify-only",
        type=Path,
        metavar="DIR",
        help="verify the schemas and targets an earlier run wrote in DIR/<family>/ (a <out>/<dataset> folder) "
        "instead of generating them",
    )
    parser.add_argument(
        "--families",
        nargs="+",
        choices=[family.value for family in TargetFamily],
        help="run only these families of the run config (default: all of them)",
    )
    parser.add_argument(
        "--no-verify",
        action="store_true",
        help="write the schemas without verifying them: the manifest records each profile with exact null",
    )
    parsed = parser.parse_args(argv)
    return Arguments(
        dataset=str(parsed.dataset),
        endpoint=str(parsed.endpoint),
        config=Path(parsed.config),
        out=Path(parsed.out),
        targets=tuple(Path(path) for path in parsed.targets),
        generator=None if parsed.generator is None else str(parsed.generator),
        per_predicate=bool(parsed.per_predicate),
        verify_only=None if parsed.verify_only is None else Path(parsed.verify_only),
        families=None if parsed.families is None else tuple(TargetFamily(name) for name in parsed.families),
        no_verify=bool(parsed.no_verify),
    )


def _given_targets(paths: Sequence[Path], config: RunConfig) -> dict[TargetFamily, tuple[Target, ...]]:
    """The targets given on the command line, by family; raises ValueError on a duplicate or unconfigured family."""
    given: dict[TargetFamily, tuple[Target, ...]] = {}
    for path in paths:
        family, found = read_targets(path)
        if family not in config.families:
            raise ValueError(f"{path}: family {family.value} is not in the run config")
        if family in given:
            raise ValueError(f"{path}: a second targets file for family {family.value}")
        given[family] = found
    return given


def _verify_profile(
    shexc: str, endpoint: str, found: Sequence[Target], groups: Sequence[MergeGroup], reuse: Reuse
) -> dict[str, object]:
    """The verification report of one profile's shapes, with statistics of the index; exact iff every target
    passes and no triple is uncovered. Results already computed for another profile are taken from `reuse`."""
    shexj = closed_shexj(shexc)
    selectors = {target.label: target.selector for target in found}
    reports = [verify_target(shexj, endpoint, target, selectors, reuse.validated) for target in found]
    kinds = tuple(sorted((target.origin is None, target.selector) for target in found))
    if kinds not in reuse.coverage:
        reuse.coverage[kinds] = coverage(endpoint, found)
        reuse.overlapping[kinds] = overlapping_entities(endpoint, found)
    covered = reuse.coverage[kinds]
    exact = (
        covered.uncovered_triples == 0
        and covered.uncovered_blank_triples == 0
        and all(report.nonconformant == 0 and not any(report.broken_references.values()) for report in reports)
    )
    return {
        "exact": exact,
        "targets": [asdict(report) for report in reports],
        "coverage": asdict(covered),
        "merged": [asdict(group) for group in groups],
        "overlapping_entities": reuse.overlapping[kinds],
        "iri_regexes": iri_regexes(shexj),
        "iri_options": iri_options(shexj),
    }


def _source_sha256() -> str:
    """SHA-256 of the generator's sources (every `.py` under `src/`, with its path), identifying the code version
    in the manifest: the nodes run a copy of `src/` without git."""
    src = Path(__file__).resolve().parent
    digest = hashlib.sha256()
    for path in sorted(src.rglob("*.py")):
        digest.update(path.relative_to(src).as_posix().encode() + b"\0" + path.read_bytes() + b"\0")
    return digest.hexdigest()


def _write_manifest(arguments: Arguments, runs: list[dict[str, object]]) -> None:
    manifest = {
        "dataset": arguments.dataset,
        "endpoint": arguments.endpoint,
        "source_sha256": _source_sha256(),
        "verified_from": None if arguments.verify_only is None else str(arguments.verify_only),
        "shexer": version("shexer"),
        "pyrudof": version("pyrudof"),
        "runs": runs,
    }
    (arguments.out / arguments.dataset / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


def _generate_family(
    arguments: Arguments, config: RunConfig, family: TargetFamily, given: dict[TargetFamily, tuple[Target, ...]]
) -> list[Generated]:
    """Generates and writes the schema and targets of every profile of one family. With shexer-lite, the
    aggregates are computed once for all profiles, in the first profile's generation time."""
    namespace = config.namespace(arguments.dataset)
    generator = config.generator if arguments.generator is None else arguments.generator
    out = arguments.out / arguments.dataset / family.value
    out.mkdir(parents=True, exist_ok=True)
    found = given[family] if family in given else targets(family, arguments.endpoint, namespace, config.blank_depth)
    write_targets(out / "targets.json", family, found)
    iri_targets = [target for target in found if target.origin is None]
    blank_targets = [target for target in found if target.origin is not None]
    lite: tuple[tuple[TargetFacts, ...], list[TargetFacts]] | None = None
    result = []
    for profile in config.profiles:
        started = time.monotonic()
        if generator == "shexer_lite":
            if lite is None:
                grouped = (
                    authority_target_facts(arguments.endpoint, iri_targets, arguments.per_predicate)
                    if family == TargetFamily.AUTHORITY
                    else None
                )
                lite = (
                    grouped
                    if grouped is not None
                    else target_facts(arguments.endpoint, iri_targets, arguments.per_predicate),
                    [
                        blank_target_facts(arguments.endpoint, target, arguments.per_predicate)
                        for target in blank_targets
                    ],
                )
            shexc = lite_shexc(profile, lite[0], namespace)
            blank = [(target, blank_declaration(profile, facts)) for target, facts in zip(blank_targets, lite[1])]
        else:
            shaper = Shaper(**shaper_params(profile, arguments.endpoint, namespace, iri_targets))
            shexc = str(shaper.shex_graph(string_output=True, acceptance_threshold=0))
            blank = [(target, blank_shape(profile, arguments.endpoint, namespace, target)) for target in blank_targets]
        if blank:
            shexc = with_blank_shapes(shexc, blank, namespace)
        shexc, profile_targets, groups = merged(shexc, found, namespace)
        seconds = time.monotonic() - started
        (out / f"{profile.name}.shex").write_text(shexc)
        write_targets(out / f"{profile.name}.targets.json", family, profile_targets)
        result.append(Generated(family, profile.name, generator, shexc, profile_targets, groups, seconds))
    return result


def _read_family(arguments: Arguments, config: RunConfig, family: TargetFamily) -> list[Generated]:
    """The schema and targets of every profile of one family as an earlier run wrote them under `--verify-only`,
    copied to the output directory. The merge groups, which those files do not list, are recovered from the merged
    targets: a merged target's selector is the UNION of the selectors of the targets merged into it."""
    if arguments.verify_only is None:
        raise ValueError("no --verify-only folder")
    source = arguments.verify_only / family.value
    out = arguments.out / arguments.dataset / family.value
    out.mkdir(parents=True, exist_ok=True)
    _, found = read_targets(source / "targets.json")
    write_targets(out / "targets.json", family, found)
    generator = config.generator if arguments.generator is None else arguments.generator
    result = []
    for profile in config.profiles:
        shexc = (source / f"{profile.name}.shex").read_text()
        _, profile_targets = read_targets(source / f"{profile.name}.targets.json")
        (out / f"{profile.name}.shex").write_text(shexc)
        write_targets(out / f"{profile.name}.targets.json", family, profile_targets)
        kept = {target.label for target in profile_targets}
        members = {
            target.label: tuple(
                other.label
                for other in found
                if other.label not in kept and f"{{ {other.selector} }}" in target.selector
            )
            for target in profile_targets
        }
        groups = tuple(MergeGroup(label, merged) for label, merged in members.items() if merged)
        result.append(Generated(family, profile.name, generator, shexc, profile_targets, groups, None))
    return result


def _verify(arguments: Arguments, generated: Generated, reuse: Reuse, runs: list[dict[str, object]]) -> None:
    """Verifies one profile's schema, writes its report, appends it to the runs and rewrites the manifest."""
    started = time.monotonic()
    report = _verify_profile(generated.shexc, arguments.endpoint, generated.targets, generated.groups, reuse)
    out = arguments.out / arguments.dataset / generated.family.value
    (out / f"{generated.profile}.verify.json").write_text(json.dumps(report, indent=2) + "\n")
    runs.append(
        {
            "family": generated.family.value,
            "profile": generated.profile,
            "generator": generated.generator,
            "per_predicate": arguments.per_predicate,
            "targets": len(generated.targets),
            "exact": report["exact"],
            "generation_seconds": None if generated.seconds is None else round(generated.seconds, 3),
            "verification_seconds": round(time.monotonic() - started, 3),
        }
    )
    _write_manifest(arguments, runs)


def _unverified(arguments: Arguments, generated: Generated) -> dict[str, object]:
    """The manifest entry of one profile written without verification."""
    return {
        "family": generated.family.value,
        "profile": generated.profile,
        "generator": generated.generator,
        "per_predicate": arguments.per_predicate,
        "targets": len(generated.targets),
        "exact": None,
        "generation_seconds": None if generated.seconds is None else round(generated.seconds, 3),
        "verification_seconds": None,
    }


def main(argv: Sequence[str]) -> None:
    """Generates the schemas of every family and profile of the run config on one dataset, then verifies them,
    recording each profile in the manifest once verified."""
    arguments = _arguments(argv)
    config = load_config(arguments.config)
    given = _given_targets(arguments.targets, config)
    if arguments.families is not None:
        unknown = [family.value for family in arguments.families if family not in config.families]
        if unknown:
            raise ValueError(f"--families {unknown} are not in the run config")
    families = [family for family in config.families if arguments.families is None or family in arguments.families]
    generated = [
        one
        for family in families
        for one in (
            _generate_family(arguments, config, family, given)
            if arguments.verify_only is None
            else _read_family(arguments, config, family)
        )
    ]
    if arguments.no_verify:
        _write_manifest(arguments, [_unverified(arguments, one) for one in generated])
        return
    reuse = Reuse()
    runs: list[dict[str, object]] = []
    for one in generated:
        _verify(arguments, one, reuse, runs)


if __name__ == "__main__":
    main(sys.argv[1:])
