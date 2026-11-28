# The shape generator in a container, so it runs on the wall's Ubuntu 20.04 nodes, whose
# glibc (2.31) is older than pyrudof's wheels require (2.34). uv and Python 3.11 come from
# the image, the dependencies from uv.lock, exactly as locally.
FROM ghcr.io/astral-sh/uv:0.11.21-python3.11-trixie-slim

RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*

WORKDIR /shape-gen
ENV UV_PYTHON_DOWNLOADS=never
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY shapes.json ./
COPY src ./src

ENTRYPOINT ["/shape-gen/.venv/bin/python", "src/cli.py"]
