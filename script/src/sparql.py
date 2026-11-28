"""SELECT queries against a SPARQL endpoint."""

import json
from collections.abc import Iterator, Sequence
from typing import Final
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import ijson
from SPARQLWrapper import JSON, POST, SPARQLWrapper

XSD_STRING: Final = "http://www.w3.org/2001/XMLSchema#string"


def select_column(endpoint: str, query: str, variable: str) -> list[str]:
    """The values of one variable over the solutions of a SELECT query, as plain strings."""
    client = SPARQLWrapper(endpoint)
    client.setMethod(POST)
    client.setReturnFormat(JSON)
    client.setQuery(query)
    result = client.queryAndConvert()
    if not isinstance(result, dict):
        raise TypeError(f"expected SPARQL JSON results, got {type(result).__name__}")
    return [binding[variable]["value"] for binding in result["results"]["bindings"]]


def select_values(endpoint: str, query: str, variables: Sequence[str]) -> list[list[str]]:
    """The values of several variables over the solutions of a SELECT query, as plain strings, per solution in
    the order of `variables`; for small results such as aggregates."""
    client = SPARQLWrapper(endpoint)
    client.setMethod(POST)
    client.setReturnFormat(JSON)
    client.setQuery(query)
    result = client.queryAndConvert()
    if not isinstance(result, dict):
        raise TypeError(f"expected SPARQL JSON results, got {type(result).__name__}")
    return [[binding[variable]["value"] for variable in variables] for binding in result["results"]["bindings"]]


def select_rows(endpoint: str, query: str, variables: Sequence[str]) -> Iterator[list[str]]:
    """The solutions of a SELECT query, streamed: per solution, the terms of `variables` in Turtle syntax, typed
    exactly as in the endpoint's SPARQL JSON results, so a large result is never held in memory."""
    request = Request(
        endpoint,
        data=urlencode({"query": query}).encode(),
        headers={"Accept": "application/sparql-results+json"},
    )
    with urlopen(request) as response:
        for binding in ijson.items(response, "results.bindings.item"):
            yield [_turtle_term(binding[variable]) for variable in variables]


def _turtle_term(term: dict[str, str]) -> str:
    """One RDF term of a SPARQL JSON result in Turtle syntax."""
    if term["type"] == "uri":
        return f"<{term['value']}>"
    if term["type"] == "bnode":
        return f"_:{term['value']}"
    literal = json.dumps(term["value"], ensure_ascii=False)
    if "xml:lang" in term:
        return f"{literal}@{term['xml:lang']}"
    return f"{literal}^^<{term.get('datatype', XSD_STRING)}>"
