"""Strict reading of the JSON input files: exact keys and value types, or a ValueError naming the file and the field."""


def json_object(value: object, keys: set[str], where: str) -> dict[str, object]:
    """The value as a JSON object, which must have exactly the given keys."""
    if not isinstance(value, dict) or set(value) != keys:
        raise ValueError(f"{where}: expected an object with exactly the keys {sorted(keys)}, got {value!r}")
    return value


def json_string(document: dict[str, object], key: str, where: str) -> str:
    """The value of a key that must be a string."""
    value = document[key]
    if not isinstance(value, str):
        raise ValueError(f"{where}: '{key}' must be a string, got {value!r}")
    return value


def json_list(document: dict[str, object], key: str, where: str) -> list[object]:
    """The value of a key that must be a list."""
    value = document[key]
    if not isinstance(value, list):
        raise ValueError(f"{where}: '{key}' must be a list, got {value!r}")
    return value


def json_strings(document: dict[str, object], key: str, where: str) -> list[str]:
    """The value of a key that must be a list of strings."""
    values = json_list(document, key, where)
    if not all(isinstance(value, str) for value in values):
        raise ValueError(f"{where}: '{key}' must be a list of strings, got {values!r}")
    return [str(value) for value in values]
