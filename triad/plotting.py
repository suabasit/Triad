"""Charts for motif results (matplotlib)."""

from __future__ import annotations

from typing import Sequence

from .analysis import MotifResult

PALETTE = ["#5B8DEF", "#F2A541", "#4CC38A", "#E5636D", "#A78BFA"]


def _style(dark: bool):
    import matplotlib
    matplotlib.use("Agg")  # we only write files, so no display is needed
    import matplotlib.pyplot as plt
    plt.rcParams.update({
        "font.family": "sans-serif",
        "font.sans-serif": ["Inter", "Segoe UI", "Helvetica Neue", "Arial", "DejaVu Sans"],
        "font.size": 11,
        "axes.spines.top": False,
        "axes.spines.right": False,
    })
    if dark:
        plt.rcParams.update({
            "figure.facecolor": "#0f1218", "axes.facecolor": "#0f1218",
            "axes.edgecolor": "#3a4150", "axes.labelcolor": "#d6dae3",
            "xtick.color": "#aab1bf", "ytick.color": "#aab1bf",
            "text.color": "#e8ebf1", "grid.color": "#262c38", "legend.frameon": False,
        })
    return plt


def plot_zscores(results: Sequence[MotifResult], path: str, *, dark: bool = True,
                 title: str | None = None) -> str:
    """Grouped bar chart of Z-scores (one bar group per triad class)."""
    plt = _style(dark)
    n = len(results)
    width = 0.8 / max(n, 1)
    fig, ax = plt.subplots(figsize=(12, 5.5))
    xs = list(range(1, 14))
    for k, r in enumerate(results):
        offs = [x - 0.4 + width * (k + 0.5) for x in xs]
        zs = [c.z if c.z is not None else 0.0 for c in r.classes]
        ax.bar(offs, zs, width=width * 0.92, label=r.summary.label, color=PALETTE[k % len(PALETTE)])
    t = results[0].threshold if results else 2.0
    ax.axhline(t, color="#E5636D", ls="--", lw=1, label=f"motif threshold (+{t:g})")
    ax.axhline(-t, color="#5B8DEF", ls="--", lw=1, label=f"anti-motif threshold (−{t:g})")
    ax.axhline(0, color="#8a92a3", lw=0.8)
    ax.set_xticks(xs)
    ax.set_xticklabels([f"{c.id}\n{c.man}" for c in results[0].classes] if results else xs)
    ax.set_xlabel("Triad class")
    ax.set_ylabel("Z-score")
    ax.grid(axis="y", ls=":", alpha=0.7)
    ax.set_title(title or "Network motif Z-scores", fontsize=14, fontweight="bold", loc="left")
    ax.legend(loc="best")
    fig.tight_layout()
    fig.savefig(path, dpi=200)
    plt.close(fig)
    return path
