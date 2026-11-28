"""Runs the CLI on the mini KGs served by the local QLevers, then checks negative controls against exact expected results."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from cli import _source_sha256, main
from pyrudof import ReaderMode, Rudof, RudofConfig, ShExFormat

from merge import _canonical
from targets import Target, read_targets
from verify import closed_shexj, coverage, shape_declarations, triple_constraints, verify_target

HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
OUT_LITE = HERE / "out-lite"
OUT_LITE_PER_PREDICATE = HERE / "out-lite-per-predicate"
# (generator, --per-predicate, output directory) of each set of runs
RUNS = (("shexer", False, OUT), ("shexer_lite", False, OUT_LITE), ("shexer_lite", True, OUT_LITE_PER_PREDICATE))
DATASETS = {"SWDF": 7021, "GeoNames": 7022, "LinkedTCGA": 7023, "DBpedia": 7024}
FOAF = "http://xmlns.com/foaf/0.1/"
SWDF_PERSON = "http://example.org/shapes/SWDF/Class_Person"
GEONAMES_FEATURE = "http://example.org/shapes/GeoNames/Class_Feature"
BELGIUM = "http://sws.geonames.org/2802361/"
GN = "http://www.geonames.org/ontology#"
GEONAMES = "http://example.org/shapes/GeoNames/"
DBPEDIA = "http://example.org/shapes/DBpedia/"
IRI = {"type": "NodeConstraint", "nodeKind": "iri"}
TARGETS_PER_RUN = {"SWDF": [1] * 4 + [3] * 4, "GeoNames": [2] * 4 + [4] * 4, "LinkedTCGA": [1] * 4 + [2] * 4, "DBpedia": [1] * 4 + [5] * 4}
PROFILES = ("baseline", "iri_regex", "or_classes", "iri_regex_or_classes")


def endpoint(dataset: str) -> str:
    return f"http://localhost:{DATASETS[dataset]}/sparql"


def class_authority(dataset: str) -> tuple[str, tuple[Target, ...]]:
    folder = OUT / dataset / "class_authority"
    return (folder / "baseline.shex").read_text(), read_targets(folder / "baseline.targets.json")[1]


def shexj(path: Path) -> str:
    rudof = Rudof(RudofConfig())
    rudof.read_shex(path.read_text())
    return str(rudof.serialize_current_shex(format=ShExFormat.ShExJ))


def constraints(schema: str, label: str, predicate: str) -> list[object]:
    return [c.get("valueExpr") for c in triple_constraints(shape_declarations(schema, label)) if c["predicate"] == predicate]


def verify_report(dataset: str, family: str, profile: str) -> dict[str, object]:
    return json.loads((OUT / dataset / family / f"{profile}.verify.json").read_text())


def selectors(found: tuple[Target, ...]) -> dict[str, str]:
    return {target.label: target.selector for target in found}


def planted(original: str, defective: str) -> str:
    if defective == original:
        raise AssertionError("the planted defect did not change the schema")
    return closed_shexj(defective)


def check(name: str, actual: object, expected: object) -> bool:
    print(f"{'ok  ' if actual == expected else 'FAIL'} {name}: {actual!r}" + ("" if actual == expected else f" != {expected!r}"))
    return actual == expected


def run_all() -> bool:
    passed = True
    for generator, per_predicate, out in RUNS:
        name = f"{generator}, per predicate" if per_predicate else generator
        for dataset in DATASETS:
            main(["--dataset", dataset, "--endpoint", endpoint(dataset), "--config", str(HERE.parent / "shapes.json"), "--out", str(out), "--generator", generator] + (["--per-predicate"] if per_predicate else []))
            manifest = json.loads((out / dataset / "manifest.json").read_text())
            runs = manifest["runs"]
            passed &= check(f"{dataset} ({name}): source_sha256", manifest["source_sha256"], _source_sha256())
            passed &= check(f"{dataset} ({name}): every run exact", [run["exact"] for run in runs], [True] * 8)
            passed &= check(f"{dataset} ({name}): targets per run", [run["targets"] for run in runs], TARGETS_PER_RUN[dataset])
            passed &= check(f"{dataset} ({name}): generator per run", [run["generator"] for run in runs], [generator] * 8)
            passed &= check(f"{dataset} ({name}): per_predicate per run", [run["per_predicate"] for run in runs], [per_predicate] * 8)
    return passed


def canonical_shapes(path: Path, dataset: str) -> dict[str, str]:
    rudof = Rudof(RudofConfig())
    rudof.read_shex(path.read_text(), base=f"http://example.org/shapes/{dataset}/", reader_mode=ReaderMode.Strict)
    return {shape["id"]: _canonical(shape) for shape in json.loads(rudof.serialize_current_shex(format=ShExFormat.ShExJ))["shapes"]}


def generator_checks() -> bool:
    """shexer-lite, with and without --per-predicate, writes the same schemas (up to constraint and OR order) and the
    same targets as sheXer."""
    passed = True
    for lite, name in ((OUT_LITE, "shexer-lite"), (OUT_LITE_PER_PREDICATE, "shexer-lite --per-predicate")):
        differing = {
            dataset: [
                f"{family}/{file}"
                for family in ("authority", "class_authority")
                for file in [f"{profile}.shex" for profile in PROFILES] + ["targets.json"] + [f"{profile}.targets.json" for profile in PROFILES]
                if (
                    canonical_shapes(OUT / dataset / family / file, dataset) != canonical_shapes(lite / dataset / family / file, dataset)
                    if file.endswith(".shex")
                    else read_targets(OUT / dataset / family / file) != read_targets(lite / dataset / family / file)
                )
            ]
            for dataset in DATASETS
        }
        passed &= check(f"files differing between sheXer and {name}", differing, {dataset: [] for dataset in DATASETS})
    return passed


def reuse_checks() -> bool:
    """Every target report written by the CLI, whose local validation may have been reused from another profile,
    equals a fresh verification of the same schema without reuse."""
    differing = []
    reused = 0
    for _, _, out in RUNS:
        for dataset in DATASETS:
            for family in ("authority", "class_authority"):
                for profile in PROFILES:
                    shexj = closed_shexj((out / dataset / family / f"{profile}.shex").read_text())
                    _, found = read_targets(out / dataset / family / f"{profile}.targets.json")
                    written = json.loads((out / dataset / family / f"{profile}.verify.json").read_text())["targets"]
                    for report, target in zip(written, found):
                        fresh = verify_target(shexj, endpoint(dataset), target, selectors(found), {})
                        reused += report["reused_validation"]
                        if (report["label"], report["focus_nodes"], report["nonconformant"], report["nonconformant_sample"], report["broken_references"]) != (
                            fresh.label, fresh.focus_nodes, fresh.nonconformant, list(fresh.nonconformant_sample), dict(fresh.broken_references)
                        ):
                            differing.append(f"{out.name}/{dataset}/{family}/{profile}: {target.label}")
    print(f"     ({reused} target reports reused a local validation)")
    return check("reused verifications differing from a fresh one", differing, [])


def index_checks() -> bool:
    """The blank-node shapes, references, merges and statistics of the generated indexes."""
    found = {family: read_targets(OUT / "GeoNames" / family / "baseline.targets.json")[1] for family in ("authority", "class_authority")}
    passed = check(
        "GeoNames blank targets (label, referrer, predicate)",
        {family: [(t.label.rsplit("/", 1)[1], t.origin.referrer.rsplit("/", 1)[1], t.origin.predicate) for t in targets if t.origin] for family, targets in found.items()},
        {
            "authority": [("Blank_Authority_sws.geonames.org_locationMap", "Authority_sws.geonames.org", f"{GN}locationMap")],
            "class_authority": [("Blank_Class_Feature_locationMap", "Class_Feature", f"{GN}locationMap")],
        },
    )
    schema = shexj(OUT / "GeoNames" / "class_authority" / "baseline.shex")
    passed &= check(
        "GeoNames Class_Feature gn:locationMap (NONLITERAL rewritten, literal sibling)",
        constraints(schema, GEONAMES_FEATURE, f"{GN}locationMap"),
        [
            {"type": "ShapeOr", "shapeExprs": [f"{GEONAMES}Blank_Class_Feature_locationMap", IRI]},
            {"type": "NodeConstraint", "datatype": "http://www.w3.org/2001/XMLSchema#string"},
        ],
    )
    passed &= check(
        "GeoNames blank shape",
        shape_declarations(schema, f"{GEONAMES}Blank_Class_Feature_locationMap")[0]["shapeExpr"],
        {"type": "Shape", "expression": {"type": "TripleConstraint", "predicate": f"{GN}url", "valueExpr": {"type": "NodeConstraint", "datatype": "http://www.w3.org/2001/XMLSchema#string"}}},
    )
    passed &= check(
        "GeoNames uncovered blank triples per family",
        {family: verify_report("GeoNames", family, "baseline")["coverage"] for family in found},
        {family: {"uncovered_triples": 0, "uncovered_blank_triples": 0} for family in found},
    )
    passed &= check(
        "GeoNames blank targets dropped: uncovered blank triples",
        coverage(endpoint("GeoNames"), tuple(t for t in found["class_authority"] if t.origin is None)).uncovered_blank_triples,
        1,
    )
    targets = found["class_authority"]
    blank = next(t for t in targets if t.origin is not None)
    nothing = {**selectors(targets), blank.label: blank.selector.replace("FILTER(isBlank(?s))", "FILTER(isBlank(?s) && false)")}
    if nothing == selectors(targets):
        raise AssertionError("the blank selector was not narrowed")
    feature = next(t for t in targets if t.label == GEONAMES_FEATURE)
    passed &= check(
        "GeoNames blank target selects nothing: Class_Feature broken references (@Blank OR IRI)",
        verify_target(closed_shexj((OUT / "GeoNames" / "class_authority" / "baseline.shex").read_text()), endpoint("GeoNames"), feature, nothing, {}).broken_references,
        {f"{GN}locationMap @{GEONAMES}Blank_Class_Feature_locationMap OR IRI": 1, f"{GN}parentCountry @{GEONAMES_FEATURE}": 0},
    )
    passed &= check(
        "DBpedia class_authority merge groups per profile",
        [verify_report("DBpedia", "class_authority", profile)["merged"] for profile in PROFILES],
        [[{"kept": f"{DBPEDIA}Class_dbpedia.org_Person", "merged": [f"{DBPEDIA}Class_xmlns.com_Person"]}]] * 4,
    )
    passed &= check(
        "class_authority overlapping entities (baseline)",
        {dataset: verify_report(dataset, "class_authority", "baseline")["overlapping_entities"] for dataset in DATASETS},
        {"SWDF": 0, "GeoNames": 0, "LinkedTCGA": 0, "DBpedia": 3},
    )
    passed &= check(
        "class_authority IRI options (baseline)",
        {dataset: [(o["shape"].rsplit("/", 1)[1], o["predicate"]) for o in verify_report(dataset, "class_authority", "baseline")["iri_options"]] for dataset in DATASETS},
        {
            "SWDF": [("Class_Person", f"{FOAF}mbox")],
            "GeoNames": [("Class_Feature", f"{GN}featureCode"), ("Class_Feature", f"{GN}locationMap")],
            "LinkedTCGA": [],
            "DBpedia": [("Class_City", "http://www.w3.org/2002/07/owl#sameAs"), ("Class_Place", "http://www.w3.org/2002/07/owl#sameAs")],
        },
    )
    passed &= check(
        "class_authority IRI regexes (iri_regex)",
        {dataset: [(r["shape"].rsplit("/", 1)[1], r["stem"], r["broad"]) for r in verify_report(dataset, "class_authority", "iri_regex")["iri_regexes"]] for dataset in DATASETS},
        {
            "SWDF": [
                ("Class_InProceedings", "http://data.semanticweb.org/conference/eswc/2010/paper/", False),
                ("Class_Person", "http://data.semanticweb.org/person/", False),
                ("Authority_data.semanticweb.org", "http://data.semanticweb.org/", True),
            ],
            "GeoNames": [
                ("Class_Feature", "http://sws.geonames.org/", True),
                ("Class_Document", "http://sws.geonames.org/2802361/", False),
                ("Authority_sws.geonames.org", "http://sws.geonames.org/2797656/", False),
            ],
            "LinkedTCGA": [("Class_Patient", "http://tcga.deri.ie/", True), ("Authority_tcga.deri.ie", "http://tcga.deri.ie/", True)],
            "DBpedia": [
                ("Class_City", "http://dbpedia.org/resource/", False),
                ("Class_Place", "http://dbpedia.org/resource/", False),
                ("Class_Country", "http://dbpedia.org/resource/", False),
                ("Class_dbpedia.org_Person", "http://dbpedia.org/resource/", False),
                ("Authority_dbpedia.org", "http://dbpedia.org/resource/Category:", False),
            ],
        },
    )
    return passed


def negative_controls() -> bool:
    shexc, found = class_authority("SWDF")
    person = next(target for target in found if target.label == SWDF_PERSON)

    without_mbox = planted(shexc, "\n".join(line for line in shexc.splitlines() if f"<{FOAF}mbox>" not in line))
    reports = {target.label.rsplit("/", 1)[1]: verify_target(without_mbox, endpoint("SWDF"), target, selectors(found), {}) for target in found}
    passed = check(
        "SWDF without foaf:mbox: nonconformant per target (CLOSED)",
        {label: (report.nonconformant, report.nonconformant_sample) for label, report in reports.items()},
        {
            "Class_InProceedings": (0, ()),
            "Class_Person": (1, ("http://data.semanticweb.org/person/bob",)),
            "Authority_data.semanticweb.org": (0, ()),
        },
    )

    lang_name = planted(
        shexc,
        shexc.replace(
            f"<{FOAF}name>  <http://www.w3.org/2001/XMLSchema#string>  ;",
            f"<{FOAF}name>  <http://www.w3.org/1999/02/22-rdf-syntax-ns#langString>  ;",
        ),
    )
    report = verify_target(lang_name, endpoint("SWDF"), person, selectors(found), {})
    passed &= check(
        "SWDF foaf:name as langString: Class_Person nonconformant",
        (report.nonconformant, report.nonconformant_sample),
        (2, ("http://data.semanticweb.org/person/alice", "http://data.semanticweb.org/person/bob")),
    )

    shexc, found = class_authority("GeoNames")
    shexj = closed_shexj(shexc)
    without_belgium = {
        **selectors(found),
        GEONAMES_FEATURE: selectors(found)[GEONAMES_FEATURE].replace("FILTER(isIRI(?s))", f"FILTER(isIRI(?s) && ?s != <{BELGIUM}>)"),
    }
    if without_belgium == selectors(found):
        raise AssertionError("the Class_Feature selector was not narrowed")
    passed &= check(
        "GeoNames, Belgium not a Class_Feature: broken references per target",
        {target.label.rsplit("/", 1)[1]: sum(verify_target(shexj, endpoint("GeoNames"), target, without_belgium, {}).broken_references.values()) for target in found},
        {"Class_Feature": 1, "Class_Document": 1, "Authority_sws.geonames.org": 0, "Blank_Class_Feature_locationMap": 0},
    )

    for dataset, uncovered in (("GeoNames", 2), ("DBpedia", 3)):
        _, found = class_authority(dataset)
        passed &= check(f"{dataset} last target dropped: uncovered triples", coverage(endpoint(dataset), tuple(target for target in found if target.origin is None)[:-1]).uncovered_triples, uncovered)
    return passed


if __name__ == "__main__":
    sys.exit(0 if run_all() & generator_checks() & reuse_checks() & index_checks() & negative_controls() else 1)
