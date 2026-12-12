import random

import pytest

from triad.relations import Relation, burnside_terms, count_digraphs
from triad.triads import MASK_TO_CLASS, NUM_CLASSES


def rel(n, keep):
    e = tuple(str(i) for i in range(1, n + 1))
    return Relation(e, frozenset((a, b) for a in e for b in e if keep(int(a), int(b))))


def test_divisibility_is_a_partial_order_with_the_right_hasse_diagram():
    r = rel(6, lambda a, b: b % a == 0)
    assert r.kinds() == ["partial order"]
    assert r.covers() == [("1", "2"), ("1", "3"), ("1", "5"), ("2", "4"), ("2", "6"), ("3", "6")]


def test_congruence_is_an_equivalence_relation():
    r = rel(6, lambda a, b: a % 3 == b % 3)
    assert r.kinds() == ["equivalence relation"]
    assert r.equivalence_classes() == [("1", "4"), ("2", "5"), ("3", "6")]


def test_orders_and_functions():
    assert rel(4, lambda a, b: a <= b).kinds() == ["total order"]
    assert rel(4, lambda a, b: a < b).kinds() == ["strict partial order"]
    assert rel(4, lambda a, b: b == a % 4 + 1).kinds() == ["function"]


def test_counterexamples_are_reported():
    props = Relation.parse("a,b b,c").properties()
    assert props["transitive"] == (False, "(a,b) and (b,c) are present but (a,c) is not")
    assert props["symmetric"] == (False, "(a,b) is present but (b,a) is not")
    assert props["antisymmetric"] == (True, "")


def test_transitive_closure_is_the_smallest_transitive_superset():
    rng = random.Random(5)
    for _ in range(40):
        r = rel(5, lambda a, b: rng.random() < 0.25)
        closure = r.transitive_closure()
        assert closure.properties()["transitive"][0]
        # definition: (a, b) is in the closure iff a path leads from a to b
        for a in r.elements:
            reached, stack = set(), [a]
            while stack:
                x = stack.pop()
                for y in r.elements:
                    if (x, y) in r.pairs and y not in reached:
                        reached.add(y)
                        stack.append(y)
            assert reached == {b for b in r.elements if (a, b) in closure.pairs}


def test_burnside_explains_the_thirteen_triads():
    assert burnside_terms(3) == {(1, 1, 1): (1, 64), (2, 1): (3, 8), (3,): (2, 4)}
    assert [count_digraphs(n) for n in (1, 2, 3, 4, 5)] == [1, 3, 16, 218, 9608]   # OEIS A000273
    assert count_digraphs(3) - 3 == NUM_CLASSES == len(set(MASK_TO_CLASS) - {0})


def test_bad_input_is_rejected():
    with pytest.raises(ValueError):
        Relation.parse("a-b")
    with pytest.raises(ValueError):
        Relation.parse("a,b", "a")
    with pytest.raises(ValueError):
        Relation.parse("a,b").equivalence_classes()
