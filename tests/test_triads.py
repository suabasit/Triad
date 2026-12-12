import random
from itertools import permutations

import pytest

from triad.triads import (CANONICAL_CODES, MASK_TO_CLASS, TRIAD_CLASSES, canonical_code,
                               find_instances, triad_census, triad_class)


def test_thirteen_classes_with_expected_codes():
    assert CANONICAL_CODES == (3, 6, 7, 10, 11, 15, 21, 23, 25, 27, 30, 31, 63)
    assert len({c.man for c in TRIAD_CLASSES}) == 13


def test_feed_forward_loop_hand_example():
    # a -> b, a -> c, b -> c : canonical code 11 -> class 5 (030T)
    edges = {("a", "b"), ("a", "c"), ("b", "c")}
    assert canonical_code("a", "b", "c", edges) == 11
    assert triad_class("a", "b", "c", edges) == 5
    assert TRIAD_CLASSES[4].man == "030T"


def test_class_is_invariant_under_relabelling():
    for tc in TRIAD_CLASSES:
        edges = set(tc.edges)
        for p in permutations((0, 1, 2)):
            assert triad_class(*p, edges) == tc.id


def test_lookup_table_matches_brute_force():
    pairs = [(0, 1), (0, 2), (1, 0), (1, 2), (2, 0), (2, 1)]
    for mask in range(64):
        edges = {pairs[b] for b in range(6) if mask >> b & 1}
        if len({frozenset(e) for e in edges}) < 2:
            assert MASK_TO_CLASS[mask] == 0
        else:
            assert MASK_TO_CLASS[mask] == CANONICAL_CODES.index(canonical_code(0, 1, 2, edges)) + 1


def test_disconnected_triad_raises():
    with pytest.raises(ValueError):
        triad_class(0, 1, 2, {(0, 1)})


def _random_graph(n, p, seed):
    rng = random.Random(seed)
    return {(u, v) for u in range(n) for v in range(n) if u != v and rng.random() < p}


@pytest.mark.parametrize("seed", range(5))
def test_census_matches_networkx(seed):
    nx = pytest.importorskip("networkx")
    edges = _random_graph(30, 0.12, seed)
    g = nx.DiGraph()
    g.add_nodes_from(range(30))
    g.add_edges_from(edges)
    ref = nx.triadic_census(g)
    ours = triad_census(range(30), edges)
    assert ours == [ref[c.man] for c in TRIAD_CLASSES]


def test_census_matches_naive_enumeration():
    edges = _random_graph(18, 0.2, 7)
    naive = [0] * 13
    from itertools import combinations
    for a, b, c in combinations(range(18), 3):
        if MASK_TO_CLASS_safe(a, b, c, edges):
            naive[triad_class(a, b, c, edges) - 1] += 1
    assert triad_census(range(18), edges) == naive


def MASK_TO_CLASS_safe(a, b, c, edges):
    und = {frozenset(e) for e in edges if set(e) <= {a, b, c}}
    return len(und) >= 2


def test_find_instances_returns_right_class():
    edges = _random_graph(25, 0.15, 3)
    for cls in (1, 5, 8):
        for tri in find_instances(edges, cls, limit=10):
            assert triad_class(*tri, edges) == cls
