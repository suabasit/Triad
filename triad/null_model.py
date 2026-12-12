"""
Degree-preserving null model for directed graphs.

Random networks are produced with double-edge swaps: pick two edges
(a, b) and (c, d) and rewire them to (a, d) and (c, b). Every node keeps
exactly the same in-degree and out-degree, so any difference in triad counts
between the real graph and the randomized ones comes from *how* edges are
arranged, not from how many each node has.
"""

from __future__ import annotations

import random
from collections import Counter
from dataclasses import dataclass
from typing import Iterable

from .triads import Edge


@dataclass
class SwapStats:
    attempts: int
    accepted: int

    @property
    def acceptance_rate(self) -> float:
        return self.accepted / self.attempts if self.attempts else 0.0


def degree_sequences(edges: Iterable[Edge]) -> tuple[Counter, Counter]:
    """(in_degree, out_degree) counters."""
    indeg, outdeg = Counter(), Counter()
    for u, v in edges:
        outdeg[u] += 1
        indeg[v] += 1
    return indeg, outdeg


def randomize(edges: Iterable[Edge], attempts: int, seed: int | None = None,
              rng: random.Random | None = None, check: bool = True,
              ) -> tuple[set[Edge], SwapStats]:
    """
    Return a randomized copy of `edges` after `attempts` swap attempts.

    A swap is rejected (but still counted as an attempt) when it would create
    a self-loop or a duplicate edge. With `check=True`, the in/out degree
    sequences are verified afterwards.
    """
    rng = rng or random.Random(seed)
    edge_list = list(edges)
    # Sort so that results depend only on the seed, not on set iteration order.
    edge_list.sort(key=repr)
    edge_set = set(edge_list)
    m = len(edge_list)
    accepted = 0
    before = degree_sequences(edge_list) if check else None

    if m >= 2:
        for _ in range(attempts):
            i = rng.randrange(m)
            j = rng.randrange(m)
            if i == j:
                continue
            a, b = edge_list[i]
            c, d = edge_list[j]
            if a == d or c == b:
                continue
            if (a, d) in edge_set or (c, b) in edge_set:
                continue
            edge_set.discard((a, b))
            edge_set.discard((c, d))
            edge_set.add((a, d))
            edge_set.add((c, b))
            edge_list[i] = (a, d)
            edge_list[j] = (c, b)
            accepted += 1

    if check:
        after = degree_sequences(edge_set)
        if before != after:
            raise AssertionError("Degree sequence changed during randomization")
    return edge_set, SwapStats(attempts, accepted)
