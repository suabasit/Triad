"""
Binary relations on a finite set: the discrete math underneath the graph code.

A directed graph *is* a binary relation: the edge a -> b means (a, b) is in R.
This module checks the textbook properties, always with a counterexample when
one fails, and computes closures, equivalence classes and Hasse diagrams.

It also answers "why are there exactly 13 triads?" with Burnside's lemma, see
:func:`count_digraphs`. The web version is ``docs/lab.html``.
"""

from __future__ import annotations

from dataclasses import dataclass
from itertools import permutations
from math import factorial

Pair = tuple[str, str]


@dataclass(frozen=True)
class Relation:
    elements: tuple[str, ...]
    pairs: frozenset[Pair]

    def __post_init__(self):
        stray = {x for p in self.pairs for x in p} - set(self.elements)
        if stray:
            raise ValueError(f"pairs use elements outside the set: {', '.join(sorted(stray))}")

    @classmethod
    def parse(cls, pairs: str, elements: str | None = None) -> "Relation":
        """Build from text: ``Relation.parse("a,b b,c", "a,b,c")``."""
        parsed: list[Pair] = []
        for tok in pairs.split():
            parts = tok.strip("()").split(",")
            if len(parts) != 2 or not all(parts):
                raise ValueError(f"expected pairs like a,b but got {tok!r}")
            parsed.append((parts[0], parts[1]))
        names = [e.strip() for e in elements.split(",") if e.strip()] if elements else [x for p in parsed for x in p]
        return cls(tuple(dict.fromkeys(names)), frozenset(parsed))

    # -- properties: each returns a counterexample, or None if the property holds
    def _not_reflexive(self) -> str | None:
        return next((f"({a},{a}) is missing" for a in self.elements if (a, a) not in self.pairs), None)

    def _not_irreflexive(self) -> str | None:
        return next((f"({a},{a}) is present" for a in self.elements if (a, a) in self.pairs), None)

    def _not_symmetric(self) -> str | None:
        return next((f"({a},{b}) is present but ({b},{a}) is not" for a, b in self._ordered()
                     if (b, a) not in self.pairs), None)

    def _not_antisymmetric(self) -> str | None:
        return next((f"({a},{b}) and ({b},{a}) are both present" for a, b in self._ordered()
                     if a != b and (b, a) in self.pairs), None)

    def _not_transitive(self) -> str | None:
        return next((f"({a},{b}) and ({b},{c}) are present but ({a},{c}) is not"
                     for a, b in self._ordered() for c in self.elements
                     if (b, c) in self.pairs and (a, c) not in self.pairs), None)

    def _not_total(self) -> str | None:
        els = self.elements
        return next((f"{a} and {b} are not comparable" for i, a in enumerate(els) for b in els[i + 1:]
                     if (a, b) not in self.pairs and (b, a) not in self.pairs), None)

    def _ordered(self) -> list[Pair]:
        """Pairs in matrix order, so counterexamples are always the same."""
        return [(a, b) for a in self.elements for b in self.elements if (a, b) in self.pairs]

    def properties(self) -> dict[str, tuple[bool, str]]:
        """{property: (holds, counterexample or "")}"""
        checks = {"reflexive": self._not_reflexive(), "irreflexive": self._not_irreflexive(),
                  "symmetric": self._not_symmetric(), "antisymmetric": self._not_antisymmetric(),
                  "transitive": self._not_transitive(), "total": self._not_total()}
        return {name: (why is None, why or "") for name, why in checks.items()}

    def _has(self, *names: str) -> bool:
        props = self.properties()
        return all(props[n][0] for n in names)

    def is_equivalence(self) -> bool:
        return self._has("reflexive", "symmetric", "transitive")

    def is_partial_order(self) -> bool:
        return self._has("reflexive", "antisymmetric", "transitive")

    def is_function(self) -> bool:
        """Every element is related to exactly one element."""
        return sorted(a for a, _ in self.pairs) == sorted(self.elements)

    def kinds(self) -> list[str]:
        out = []
        if self.is_equivalence():
            out.append("equivalence relation")
        if self.is_partial_order():
            out.append("total order" if self._has("total") else "partial order")
        if self._has("irreflexive", "transitive"):
            out.append("strict partial order")
        if self.is_function():
            out.append("function")
        return out

    # -- closures: the smallest relation containing R that has the property
    def reflexive_closure(self) -> "Relation":
        return Relation(self.elements, self.pairs | {(a, a) for a in self.elements})

    def symmetric_closure(self) -> "Relation":
        return Relation(self.elements, self.pairs | {(b, a) for a, b in self.pairs})

    def transitive_closure(self) -> "Relation":
        """Warshall's algorithm, O(n^3): allow paths through one more element k each round."""
        reach = set(self.pairs)
        for k in self.elements:
            for a in self.elements:
                if (a, k) in reach:
                    reach.update((a, b) for b in self.elements if (k, b) in reach)
        return Relation(self.elements, frozenset(reach))

    # -- structure
    def equivalence_classes(self) -> list[tuple[str, ...]]:
        if not self.is_equivalence():
            raise ValueError("equivalence classes need an equivalence relation")
        return list(dict.fromkeys(tuple(b for b in self.elements if (a, b) in self.pairs) for a in self.elements))

    def covers(self) -> list[Pair]:
        """Edges of the Hasse diagram: a < b with nothing strictly in between."""
        if not self.is_partial_order():
            raise ValueError("a Hasse diagram needs a partial order")
        less = {(a, b) for a, b in self.pairs if a != b}
        return [(a, b) for a, b in self._ordered() if a != b
                and not any((a, c) in less and (c, b) in less for c in self.elements)]


def burnside_terms(n: int = 3) -> dict[tuple[int, ...], tuple[int, int]]:
    """
    {cycle type: (number of permutations, digraphs each one fixes)} for n nodes.

    A permutation of the nodes also permutes the n(n-1) possible edges. A
    digraph is unchanged exactly when every cycle of edges is all-present or
    all-absent, so a permutation with c edge cycles fixes 2^c digraphs.
    """
    terms: dict[tuple[int, ...], tuple[int, int]] = {}
    edges = [(i, j) for i in range(n) for j in range(n) if i != j]
    for perm in permutations(range(n)):
        cycle_type = tuple(sorted(_cycle_lengths(range(n), lambda x: perm[x]), reverse=True))
        fixed = 2 ** len(_cycle_lengths(edges, lambda e: (perm[e[0]], perm[e[1]])))
        terms[cycle_type] = (terms.get(cycle_type, (0, 0))[0] + 1, fixed)
    return terms


def _cycle_lengths(items, step) -> list[int]:
    seen, lengths = set(), []
    for start in items:
        x, k = start, 0
        while x not in seen:
            seen.add(x)
            x, k = step(x), k + 1
        if k:
            lengths.append(k)
    return lengths


def count_digraphs(n: int = 3) -> int:
    """
    Number of digraphs on n nodes up to isomorphism, by Burnside's lemma.

    For n = 3: (64 + 3*8 + 2*4) / 6 = 16. Three of those are disconnected
    (no edge, one edge, one mutual pair), which leaves the 13 triad classes.
    """
    return sum(count * fixed for count, fixed in burnside_terms(n).values()) // factorial(n)
