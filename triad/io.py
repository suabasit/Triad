"""Loading edge lists / node labels and building subgraphs."""

from __future__ import annotations

import gzip
import io
import os
import re
from collections import defaultdict
from pathlib import Path
from typing import Iterable, TextIO

from .triads import Edge, Node

_SPLIT = re.compile(r"[\s,;]+")
_EDGE_HEADERS = {"source", "from", "src", "u", "node1", "sender"}
_LABEL_HEADERS = {"node", "id"}


def _open_text(path: str | os.PathLike) -> TextIO:
    path = Path(path)
    if not path.exists() and path.suffix == ".gz" and path.with_suffix("").exists():
        path = path.with_suffix("")
    if not path.exists():
        raise FileNotFoundError(f"File not found: {path}")
    if path.suffix == ".gz":
        return io.TextIOWrapper(gzip.open(path, "rb"), encoding="utf-8")
    return open(path, "r", encoding="utf-8-sig")


def _parse_token(tok: str) -> Node:
    try:
        return int(tok)
    except ValueError:
        return tok


def _rows(lines: Iterable[str]):
    for line in lines:
        line = line.strip()
        if not line or line[0] in "#%":
            continue
        parts = [p for p in _SPLIT.split(line) if p]
        if len(parts) >= 2:
            yield parts


def parse_edges(lines: Iterable[str]) -> tuple[set[Edge], dict[str, int]]:
    """
    Parse a directed edge list (whitespace, comma or semicolon separated).
    Comment lines (# or %) and a non-numeric header row are skipped.
    Self-loops and duplicate edges are dropped. Returns (edges, stats).
    """
    edges: set[Edge] = set()
    stats = {"rows": 0, "self_loops": 0, "duplicates": 0}
    for k, parts in enumerate(_rows(lines)):
        u, v = _parse_token(parts[0]), _parse_token(parts[1])
        if k == 0 and isinstance(u, str) and isinstance(v, str) and parts[0].lower() in _EDGE_HEADERS:
            continue  # header
        stats["rows"] += 1
        if u == v:
            stats["self_loops"] += 1
            continue
        if (u, v) in edges:
            stats["duplicates"] += 1
            continue
        edges.add((u, v))
    return edges, stats


def load_edges(path: str | os.PathLike) -> set[Edge]:
    with _open_text(path) as f:
        return parse_edges(f)[0]


def load_labels(path: str | os.PathLike) -> dict[Node, Node]:
    """Load `node label` pairs (e.g. node -> department)."""
    labels: dict[Node, Node] = {}
    with _open_text(path) as f:
        for k, parts in enumerate(_rows(f)):
            if k == 0 and parts[0].lower() in _LABEL_HEADERS:
                continue  # header
            labels[_parse_token(parts[0])] = _parse_token(parts[1])
    return labels


def group_nodes(labels: dict[Node, Node]) -> dict[Node, set[Node]]:
    groups: dict[Node, set[Node]] = defaultdict(set)
    for node, g in labels.items():
        groups[g].add(node)
    return dict(groups)


def induced_subgraph(edges: Iterable[Edge], nodes: set[Node]) -> tuple[set[Node], set[Edge]]:
    """Subgraph on `nodes`, keeping only edges with both endpoints inside."""
    return set(nodes), {(u, v) for u, v in edges if u in nodes and v in nodes}


def rank_groups(edges: Iterable[Edge], labels: dict[Node, Node]) -> list[tuple[Node, int, int]]:
    """
    Rank groups by number of internal edges (desc), ties by group id.
    Returns [(group, internal_edges, size), ...].
    """
    groups = group_nodes(labels)
    internal = {g: 0 for g in groups}
    for u, v in edges:
        gu, gv = labels.get(u), labels.get(v)
        if gu is not None and gu == gv:
            internal[gu] += 1
    return sorted(((g, internal[g], len(groups[g])) for g in groups),
                  key=lambda t: (-t[1], repr(t[0])))


def all_nodes(edges: Iterable[Edge]) -> set[Node]:
    out: set[Node] = set()
    for u, v in edges:
        out.add(u)
        out.add(v)
    return out
