"""Motif significance: compare real triad counts with a degree-preserving null model."""

from __future__ import annotations

import math
import random
from dataclasses import asdict, dataclass, field
from typing import Callable, Iterable

from .null_model import randomize
from .triads import NUM_CLASSES, TRIAD_CLASSES, Edge, Node, triad_census


@dataclass
class ClassResult:
    id: int
    man: str
    name: str
    real: int
    mean: float
    std: float
    z: float | None          # None when the null model never varies (std == 0)
    p_over: float            # empirical P(random >= real)
    p_under: float           # empirical P(random <= real)
    sp: float | None = None  # significance-profile component

    @property
    def verdict(self) -> str:
        return "motif" if self.z is not None and self.z > self._t else (
            "anti-motif" if self.z is not None and self.z < -self._t else "neutral")

    _t: float = field(default=2.0, repr=False)


@dataclass
class NetworkSummary:
    label: str
    nodes: int
    edges: int
    density: float
    reciprocity: float
    connected_triads: int


@dataclass
class MotifResult:
    summary: NetworkSummary
    classes: list[ClassResult]
    n_random: int
    swap_multiplier: float
    seed: int
    threshold: float
    acceptance_rate: float

    @property
    def z_scores(self) -> list[float | None]:
        return [c.z for c in self.classes]

    def motifs(self) -> list[ClassResult]:
        return [c for c in self.classes if c.z is not None and c.z > self.threshold]

    def anti_motifs(self) -> list[ClassResult]:
        return [c for c in self.classes if c.z is not None and c.z < -self.threshold]

    def to_dict(self) -> dict:
        d = asdict(self)
        for c, cd in zip(self.classes, d["classes"]):
            cd.pop("_t", None)
            cd["verdict"] = c.verdict
        return d


def summarize(label: str, nodes: set[Node], edges: set[Edge], census: list[int]) -> NetworkSummary:
    n, m = len(nodes), len(edges)
    mutual = sum(1 for u, v in edges if (v, u) in edges)
    return NetworkSummary(
        label=label, nodes=n, edges=m,
        density=m / (n * (n - 1)) if n > 1 else 0.0,
        reciprocity=mutual / m if m else 0.0,
        connected_triads=sum(census),
    )


def analyze(nodes: Iterable[Node], edges: set[Edge], *, label: str = "network",
            n_random: int = 50, swap_multiplier: float = 6, seed: int = 42,
            threshold: float = 2.0,
            progress: Callable[[int, int], None] | None = None) -> MotifResult:
    """
    Full motif analysis of one directed network.

    Generates `n_random` degree-preserving random networks (each from the
    original, with `swap_multiplier * |E|` swap attempts), and reports per class
    the real count, null mean/std (population), Z-score, empirical p-values and
    the normalised significance profile (Milo et al., 2004).
    """
    nodes = set(nodes)
    edges = set(edges)
    order = {n: i for i, n in enumerate(sorted(nodes | {x for e in edges for x in e}, key=repr))}
    real = triad_census(nodes, edges, order)
    attempts = int(round(swap_multiplier * len(edges)))
    rng = random.Random(seed)

    samples: list[list[int]] = []
    accepted = 0
    for k in range(n_random):
        rand_edges, stats = randomize(edges, attempts, rng=rng)
        accepted += stats.accepted
        samples.append(triad_census(nodes, rand_edges, order))
        if progress:
            progress(k + 1, n_random)

    classes = []
    for i, tc in enumerate(TRIAD_CLASSES):
        vals = [s[i] for s in samples]
        if vals:
            mean = sum(vals) / len(vals)
            std = math.sqrt(sum((v - mean) ** 2 for v in vals) / len(vals))
        else:
            mean, std = float(real[i]), 0.0
        z = (real[i] - mean) / std if std > 0 else None
        p_over = (1 + sum(v >= real[i] for v in vals)) / (len(vals) + 1)
        p_under = (1 + sum(v <= real[i] for v in vals)) / (len(vals) + 1)
        cr = ClassResult(tc.id, tc.man, tc.name, real[i], mean, std, z, p_over, p_under)
        cr._t = threshold
        classes.append(cr)

    norm = math.sqrt(sum((c.z or 0.0) ** 2 for c in classes))
    for c in classes:
        c.sp = (c.z or 0.0) / norm if norm > 0 else 0.0

    total_attempts = attempts * n_random
    return MotifResult(
        summary=summarize(label, nodes, edges, real),
        classes=classes, n_random=n_random, swap_multiplier=swap_multiplier,
        seed=seed, threshold=threshold,
        acceptance_rate=accepted / total_attempts if total_attempts else 0.0,
    )


assert NUM_CLASSES == 13
