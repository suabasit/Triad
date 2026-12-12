"""
Triad classification and census for directed graphs.

Every connected 3-node subgraph of a directed graph (without self-loops) falls
into exactly one of 13 isomorphism classes. A class is identified by its
*canonical code*: the smallest 6-bit integer obtained by encoding the triad's
edges over all 3! = 6 orderings of its nodes.

Bit layout for an ordering (x0, x1, x2)::

    bit 0: x0 -> x1     bit 1: x0 -> x2     bit 2: x1 -> x0
    bit 3: x1 -> x2     bit 4: x2 -> x0     bit 5: x2 -> x1

Classes are numbered 1..13 in ascending order of canonical code. Each class
also carries its standard MAN label (Holland & Leinhardt notation), which is
what NetworkX, igraph and most of the literature use.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from itertools import permutations
from typing import Hashable, Iterable, Mapping

Node = Hashable
Edge = tuple[Node, Node]

# (i, j) position pairs for bits 0..5
_BIT_PAIRS: tuple[tuple[int, int], ...] = ((0, 1), (0, 2), (1, 0), (1, 2), (2, 0), (2, 1))


@dataclass(frozen=True)
class TriadClass:
    """Metadata for one of the 13 connected directed triad classes."""

    id: int            # 1..13
    code: int          # canonical 6-bit code
    man: str           # MAN label, e.g. "030T"
    name: str          # short human-friendly name
    description: str   # one-line plain-English meaning

    @property
    def edges(self) -> list[tuple[int, int]]:
        """Directed edges of the canonical form, on nodes 0, 1, 2."""
        return [_BIT_PAIRS[b] for b in range(6) if self.code >> b & 1]


TRIAD_CLASSES: tuple[TriadClass, ...] = (
    TriadClass(1, 3, "021D", "Out-star", "One node sends to two others that don't talk to each other."),
    TriadClass(2, 6, "021C", "Chain", "A message relays along a path: A -> B -> C."),
    TriadClass(3, 7, "111U", "Mutual + out", "A mutual pair, where one member also sends to an outsider."),
    TriadClass(4, 10, "021U", "In-star", "Two unconnected nodes both send to the same third node."),
    TriadClass(5, 11, "030T", "Feed-forward loop", "A -> B -> C plus the shortcut A -> C."),
    TriadClass(6, 15, "120U", "Mutual pair -> target", "A mutual pair that both send to the same third node."),
    TriadClass(7, 21, "111D", "In -> mutual", "An outsider sends to one member of a mutual pair."),
    TriadClass(8, 23, "201", "Mutual hub", "One node in two mutual relationships; the other two don't talk."),
    TriadClass(9, 25, "030C", "Cycle", "A -> B -> C -> A: a directed 3-cycle."),
    TriadClass(10, 27, "120C", "Mutual + cycle", "A mutual pair closed into a cycle through the third node."),
    TriadClass(11, 30, "120D", "Source -> mutual pair", "One node sends to both members of a mutual pair."),
    TriadClass(12, 31, "210", "Near-clique", "Two mutual pairs plus one one-way edge."),
    TriadClass(13, 63, "300", "Clique", "All three pairs are mutual: everyone talks to everyone."),
)

NUM_CLASSES = len(TRIAD_CLASSES)
CANONICAL_CODES: tuple[int, ...] = tuple(c.code for c in TRIAD_CLASSES)
CODE_TO_CLASS: dict[int, int] = {c.code: c.id for c in TRIAD_CLASSES}


def _mask_for_order(present: set[tuple[int, int]], order: tuple[int, int, int]) -> int:
    code = 0
    for bit, (i, j) in enumerate(_BIT_PAIRS):
        if (order[i], order[j]) in present:
            code |= 1 << bit
    return code


def _build_mask_table() -> tuple[int, ...]:
    """Map every raw 6-bit mask (fixed order 0,1,2) to its class id (0 = not connected)."""
    table = []
    for mask in range(64):
        present = {_BIT_PAIRS[b] for b in range(6) if mask >> b & 1}
        undirected = {frozenset(e) for e in present}
        if len(undirected) < 2:
            table.append(0)
            continue
        canon = min(_mask_for_order(present, p) for p in permutations((0, 1, 2)))
        table.append(CODE_TO_CLASS[canon])
    return tuple(table)


#: raw mask -> class id (1..13), or 0 for disconnected / empty triads
MASK_TO_CLASS: tuple[int, ...] = _build_mask_table()


def raw_mask(a: Node, b: Node, c: Node, edges: set[Edge] | frozenset[Edge]) -> int:
    """6-bit mask of the triad using the fixed order (a, b, c)."""
    x = (a, b, c)
    m = 0
    for bit, (i, j) in enumerate(_BIT_PAIRS):
        if (x[i], x[j]) in edges:
            m |= 1 << bit
    return m


def canonical_code(a: Node, b: Node, c: Node, edges: set[Edge] | frozenset[Edge]) -> int:
    """Minimum 6-bit code over all 6 orderings (the textbook definition)."""
    best = 64
    for p in permutations((a, b, c)):
        best = min(best, raw_mask(*p, edges))
    return best


def triad_class(a: Node, b: Node, c: Node, edges: set[Edge] | frozenset[Edge]) -> int:
    """Class id (1..13) of a connected triad. Raises ValueError if it is not connected."""
    cls = MASK_TO_CLASS[raw_mask(a, b, c, edges)]
    if cls == 0:
        raise ValueError(f"Triad {{{a}, {b}, {c}}} is not weakly connected")
    return cls


def undirected_adjacency(edges: Iterable[Edge]) -> dict[Node, set[Node]]:
    adj: dict[Node, set[Node]] = defaultdict(set)
    for u, v in edges:
        adj[u].add(v)
        adj[v].add(u)
    return adj


def triad_census(nodes: Iterable[Node], edges: set[Edge] | frozenset[Edge],
                 order: Mapping[Node, int] | None = None) -> list[int]:
    """
    Count connected triads of each class: returns [N_1, ..., N_13].

    Every connected triad has at least one node adjacent to the other two (its
    "center"). We enumerate neighbour pairs of each center. An open triad has
    exactly one center, so it is counted once. A closed triad (a triangle in
    the undirected sense) has three centers, so we count it only from its
    smallest node. No dedup set is needed, which keeps memory flat even on
    large graphs.
    """
    edges = edges if isinstance(edges, (set, frozenset)) else set(edges)
    adj = undirected_adjacency(edges)
    if order is None:
        order = {n: i for i, n in enumerate(sorted(adj, key=repr))}
    counts = [0] * NUM_CLASSES
    for center in nodes:
        nbrs = list(adj.get(center, ()))
        rc = order.get(center, 0)
        for i in range(len(nbrs)):
            u = nbrs[i]
            adj_u = adj[u]
            for j in range(i + 1, len(nbrs)):
                w = nbrs[j]
                if w in adj_u:  # closed triad: count only from the smallest node
                    if rc > order[u] or rc > order[w]:
                        continue
                counts[MASK_TO_CLASS[raw_mask(center, u, w, edges)] - 1] += 1
    return counts


def find_instances(edges: set[Edge], cls: int, limit: int = 50) -> list[tuple[Node, Node, Node]]:
    """Return up to `limit` node triples whose triad belongs to class `cls`."""
    adj = undirected_adjacency(edges)
    order = {n: i for i, n in enumerate(sorted(adj, key=repr))}
    found = []
    for center, nbrs_set in adj.items():
        nbrs = list(nbrs_set)
        for i in range(len(nbrs)):
            for j in range(i + 1, len(nbrs)):
                u, w = nbrs[i], nbrs[j]
                if w in adj[u] and (order[center] > order[u] or order[center] > order[w]):
                    continue
                if MASK_TO_CLASS[raw_mask(center, u, w, edges)] == cls:
                    found.append((center, u, w))
                    if len(found) >= limit:
                        return found
    return found
