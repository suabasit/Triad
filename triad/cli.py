"""
Command-line interface.

    triad groups   data/email-Eu-core.txt.gz --labels data/email-Eu-core-department-labels.txt.gz
    triad analyze  data/email-Eu-core.txt.gz --labels ... --groups 15 5
    triad analyze  my_edges.csv                       # whole network, no labels
    triad fingerprint data/email-Eu-core.txt.gz --labels ... --top 10
    triad fraud    data/transactions-demo.csv         # money-laundering rings
    triad benchmark --banks 10                        # accuracy on fresh synthetic banks
    triad relation "a,b b,c a,c"                      # properties of a binary relation
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
import time
from pathlib import Path

from . import __version__
from .analysis import MotifResult, analyze
from .io import all_nodes, group_nodes, induced_subgraph, load_edges, load_labels, rank_groups
from .triads import TRIAD_CLASSES

BOLD, DIM, RED, BLUE, GREEN, RESET = "\033[1m", "\033[2m", "\033[31m", "\033[34m", "\033[32m", "\033[0m"


def _c(s: str, code: str) -> str:
    return f"{code}{s}{RESET}" if sys.stdout.isatty() else s


def _parse_group(tok: str):
    try:
        return int(tok)
    except ValueError:
        return tok


def _progress(label: str):
    start = time.time()

    def cb(k: int, n: int):
        if not sys.stderr.isatty():
            return
        bar = "█" * int(28 * k / n) + "░" * (28 - int(28 * k / n))
        sys.stderr.write(f"\r  {label:<18} {bar} {k}/{n}  {time.time() - start:4.1f}s")
        if k == n:
            sys.stderr.write("\n")
        sys.stderr.flush()
    return cb


def _print_result(r: MotifResult) -> None:
    s = r.summary
    print()
    print(_c(f"■ {s.label}", BOLD) + _c(f"   {s.nodes} nodes · {s.edges} edges · density {s.density:.3f}"
                                         f" · reciprocity {s.reciprocity:.2f}", DIM))
    print(f"  {'#':>2}  {'MAN':<5} {'Pattern':<22} {'Real':>8} {'Random μ±σ':>18} {'Z':>8}  Verdict")
    print("  " + "─" * 76)
    for c in r.classes:
        z = "   n/a" if c.z is None else f"{c.z:8.2f}"
        verdict = c.verdict
        col = RED if verdict == "motif" else BLUE if verdict == "anti-motif" else DIM
        print(f"  {c.id:>2}  {c.man:<5} {c.name:<22} {c.real:>8} {c.mean:>10.1f} ± {c.std:<6.1f} {z}  "
              + _c(verdict, col))
    m = ", ".join(f"{c.man} {c.name}" for c in r.motifs()) or "none"
    a = ", ".join(f"{c.man} {c.name}" for c in r.anti_motifs()) or "none"
    print(f"  {_c('Motifs:', RED)} {m}")
    print(f"  {_c('Anti-motifs:', BLUE)} {a}")
    print(_c(f"  swap acceptance {r.acceptance_rate:.0%} · {r.n_random} random networks · seed {r.seed}", DIM))


def _write_outputs(results: list[MotifResult], out: Path, plot: bool) -> None:
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.json").write_text(json.dumps([r.to_dict() for r in results], indent=2), encoding="utf-8")
    with open(out / "results.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["network", "class", "man", "pattern", "real", "random_mean", "random_std",
                    "z", "significance_profile", "p_over", "p_under", "verdict"])
        for r in results:
            for c in r.classes:
                w.writerow([r.summary.label, c.id, c.man, c.name, c.real, f"{c.mean:.4f}",
                            f"{c.std:.4f}", "" if c.z is None else f"{c.z:.4f}", f"{c.sp:.4f}",
                            f"{c.p_over:.4f}", f"{c.p_under:.4f}", c.verdict])
    print(f"\n  Saved {out / 'results.json'} and {out / 'results.csv'}")
    if plot:
        from .plotting import plot_zscores
        try:
            path = plot_zscores(results, str(out / "zscores.png"),
                                title="Motif Z-scores: " + " vs ".join(r.summary.label for r in results))
        except ImportError:  # matplotlib is optional
            print("  (no chart: install matplotlib to save one)")
            return
        print(f"  Saved {path}")


def cmd_groups(a) -> int:
    edges = load_edges(a.edges)
    labels = load_labels(a.labels)
    ranked = rank_groups(edges, labels)
    print(f"{'rank':>4}  {'group':>8}  {'nodes':>6}  {'internal edges':>14}")
    for i, (g, m, n) in enumerate(ranked[: a.top], start=1):
        print(f"{i:>4}  {str(g):>8}  {n:>6}  {m:>14}")
    return 0


def cmd_analyze(a) -> int:
    edges = load_edges(a.edges)
    targets = []
    if a.groups:
        if not a.labels:
            print("error: --groups needs --labels", file=sys.stderr)
            return 2
        groups = group_nodes(load_labels(a.labels))
        for tok in a.groups:
            g = _parse_group(tok)
            if g not in groups:
                print(f"error: group {g!r} not found in labels", file=sys.stderr)
                return 2
            nodes, sub = induced_subgraph(edges, groups[g])
            targets.append((f"Group {g}", nodes, sub))
    else:
        targets.append((Path(a.edges).name, all_nodes(edges), edges))

    results = []
    for label, nodes, sub in targets:
        results.append(analyze(nodes, sub, label=label, n_random=a.random, swap_multiplier=a.swaps,
                               seed=a.seed, threshold=a.threshold, progress=_progress(label)))
    for r in results:
        _print_result(r)
    if a.out:
        _write_outputs(results, Path(a.out), plot=not a.no_plot)
    return 0


def cmd_fingerprint(a) -> int:
    edges = load_edges(a.edges)
    labels = load_labels(a.labels)
    groups = group_nodes(labels)
    ranked = rank_groups(edges, labels)[: a.top]
    print(f"\n  Significance profiles of the top {len(ranked)} groups (SP ∈ [−1, 1])\n")
    print("  " + f"{'group':>6} " + " ".join(f"{t.man:>5}" for t in TRIAD_CLASSES))
    rows = []
    for g, _, _ in ranked:
        nodes, sub = induced_subgraph(edges, groups[g])
        r = analyze(nodes, sub, label=f"Group {g}", n_random=a.random, swap_multiplier=a.swaps, seed=a.seed)
        rows.append(r)
        print("  " + f"{str(g):>6} " + " ".join(f"{c.sp:>5.2f}" for c in r.classes))
    if a.out:
        _write_outputs(rows, Path(a.out), plot=False)
    return 0


def cmd_fraud(a) -> int:
    from .fraud import TYPOLOGY_NAMES, Params, analyze_transactions, load_transactions, markdown_report, _ts
    txns = load_transactions(a.transactions)
    p = Params(window_hours=a.window, hop_hours=a.hop, min_amount=a.min_amount, risk_threshold=a.threshold)
    t0 = time.time()
    r = analyze_transactions(txns, p)
    s = r.stats
    print(_c(f"\n■ Triad · {Path(a.transactions).name}", BOLD) +
          _c(f"   {s['transactions']:,} transactions · {s['accounts']:,} accounts · {time.time() - t0:.2f}s", DIM))
    print("  Patterns found: " + ", ".join(f"{TYPOLOGY_NAMES[k]} {v}" for k, v in s["patterns"].items()))
    print(f"  {_c(str(s['cases']) + ' cases', RED)} · {s['flagged_accounts']} accounts at risk ≥ {p.risk_threshold:g}"
          f" · flagged volume {s['flagged_volume']:,.0f}\n")
    print(f"  {'case':<6} {'risk':>5}  {'accounts':>8} {'txns':>5} {'amount':>12}  {'start (UTC)':<16}  typologies")
    print("  " + "─" * 86)
    for c in r.cases[: a.top]:
        print(f"  {c['id']:<6} {c['risk']:>5.0f}  {len(c['accounts']):>8} {len(c['tx_index']):>5} {c['total_amount']:>12,.0f}"
              f"  {_ts(c['start']):<16}  " + ", ".join(TYPOLOGY_NAMES[t] for t in c["typologies"]))
    if len(r.cases) > a.top:
        print(_c(f"  … {len(r.cases) - a.top} more (use --top or --out)", DIM))
    if r.metrics:
        m = r.metrics
        print(f"\n  {_c('Accuracy vs labels', GREEN)}  accounts P {m['accounts']['precision']:.1%} R {m['accounts']['recall']:.1%}"
              f" F1 {m['accounts']['f1']:.1%} · transactions P {m['transactions']['precision']:.1%} R {m['transactions']['recall']:.1%}"
              f" · rings {m['rings']['detected']}/{m['rings']['total']}")
    if a.out:
        out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
        (out / "report.md").write_text(markdown_report(r, txns), encoding="utf-8")
        (out / "result.json").write_text(json.dumps(r.to_dict(), indent=2), encoding="utf-8")
        with open(out / "accounts.csv", "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f); w.writerow(["account", "risk", "reasons", "in_volume", "out_volume", "transactions"])
            for x in r.flagged():
                w.writerow([x["account"], x["score"], " | ".join(rr["text"] for rr in x["reasons"]),
                            x["in_volume"], x["out_volume"], x["transactions"]])
        with open(out / "cases.csv", "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f); w.writerow(["case", "risk", "typologies", "accounts", "transactions", "total_amount", "start", "end"])
            for c in r.cases:
                w.writerow([c["id"], c["risk"], ";".join(c["typologies"]), ";".join(c["accounts"]),
                            len(c["tx_index"]), c["total_amount"], _ts(c["start"]), _ts(c["end"])])
        print(f"\n  Saved report.md, cases.csv, accounts.csv, result.json to {out}/")
    return 0


def cmd_synth(a) -> int:
    from .synth import generate, write_csv
    w = generate(seed=a.seed, realistic=not a.easy)
    write_csv(w, a.out)
    n_bad = sum(x.is_laundering for x in w.txns)
    print(f"Wrote {len(w.txns):,} transactions ({n_bad} laundering, {len(w.rings)} rings) to {a.out}")
    return 0


def cmd_benchmark(a) -> int:
    """Average accuracy over freshly generated banks, with ring recall per typology."""
    from .fraud import TYPOLOGY_NAMES, Params, Transaction, analyze_transactions, prepare
    from .synth import generate
    if a.banks < 1:
        raise ValueError("--banks must be at least 1")
    p = Params(risk_threshold=a.threshold)
    caught = {t: [0, 0] for t in TYPOLOGY_NAMES}
    totals = [0.0, 0.0, 0.0]
    print(f"\n  {'seed':>5}  {'precision':>9}  {'recall':>7}  {'rings':>7}")
    for seed in range(a.first_seed, a.first_seed + a.banks):
        w = generate(seed=seed)
        txns = prepare([Transaction(0, f"T{k}", x.t, x.src, x.dst, x.amount, x.is_laundering, x.ring)
                        for k, x in enumerate(w.txns, start=1)])
        r = analyze_transactions(txns, p)
        m = r.metrics
        row = (m["accounts"]["precision"], m["accounts"]["recall"], m["rings"]["recall"])
        totals = [s + v for s, v in zip(totals, row)]
        print(f"  {seed:>5}  {row[0]:>9.1%}  {row[1]:>7.1%}  {m['rings']['detected']:>3}/{m['rings']['total']}")
        flagged = {x["account"] for x in r.flagged()}
        for ring in w.rings.values():
            hit = len(flagged & set(ring["accounts"])) >= 0.5 * len(ring["accounts"])
            caught[ring["typology"]][0] += hit
            caught[ring["typology"]][1] += 1
    prec, rec, rings = (s / a.banks for s in totals)
    print(_c(f"  {'mean':>5}  {prec:>9.1%}  {rec:>7.1%}  {rings:>7.1%}", BOLD))
    print("\n  Rings caught by typology")
    for t, (hit, n) in caught.items():
        print(f"    {TYPOLOGY_NAMES[t]:<22} {hit:>3}/{n:<3} {hit / n if n else 0:>6.1%}")
    return 0


def cmd_relation(a) -> int:
    from .relations import Relation
    r = Relation.parse(a.pairs, a.set)
    print(_c(f"\n■ R on {{{', '.join(r.elements)}}}", BOLD) + _c(f"   {len(r.pairs)} pairs", DIM))
    for name, (holds, why) in r.properties().items():
        print(f"  {_c('yes', GREEN) if holds else _c('no ', RED)}  {name:<14} {'' if holds else why}")
    print(f"  R is: {', '.join(r.kinds()) or 'none of the special kinds'}")
    if r.is_equivalence():
        print("  Classes: " + "  ".join("{" + ", ".join(c) + "}" for c in r.equivalence_classes()))
    if r.is_partial_order():
        print("  Hasse edges: " + (", ".join(f"{x}<{y}" for x, y in r.covers()) or "none"))
    added = sorted(r.transitive_closure().pairs - r.pairs)
    print("  Transitive closure adds: " + (", ".join(f"({x},{y})" for x, y in added) or "nothing"))
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="triad", description="Find money-laundering rings and network motifs in directed graphs.",
                                epilog="Built by Ahmad Basit. MIT License.")
    p.add_argument("--version", action="version", version=f"triad {__version__}")
    sub = p.add_subparsers(dest="cmd", required=True)

    def common(sp):
        sp.add_argument("edges", help="edge list file (.txt/.csv, optionally .gz): one 'source target' per line")
        sp.add_argument("--random", "-n", type=int, default=50, help="number of random networks (default 50)")
        sp.add_argument("--swaps", "-s", type=float, default=6, help="swap attempts per network, × |E| (default 6)")
        sp.add_argument("--seed", type=int, default=42, help="random seed (default 42)")
        sp.add_argument("--out", "-o", help="folder to save results.json / results.csv / zscores.png")

    g = sub.add_parser("groups", help="list groups (e.g. departments) ranked by internal edges")
    g.add_argument("edges")
    g.add_argument("--labels", "-l", required=True)
    g.add_argument("--top", type=int, default=20)
    g.set_defaults(func=cmd_groups)

    an = sub.add_parser("analyze", help="motif analysis of a whole network or selected groups")
    common(an)
    an.add_argument("--labels", "-l", help="node → group file (e.g. department labels)")
    an.add_argument("--groups", "-g", nargs="+", help="group ids to analyze and compare")
    an.add_argument("--threshold", "-t", type=float, default=2.0, help="|Z| threshold (default 2)")
    an.add_argument("--no-plot", action="store_true", help="don't save the chart")
    an.set_defaults(func=cmd_analyze)

    fp = sub.add_parser("fingerprint", help="significance-profile table for the top-N groups")
    common(fp)
    fp.add_argument("--labels", "-l", required=True)
    fp.add_argument("--top", type=int, default=10)
    fp.set_defaults(func=cmd_fingerprint, random=20)

    fr = sub.add_parser("fraud", help="detect money-laundering rings in a transactions CSV")
    fr.add_argument("transactions", help="CSV with sender, receiver, amount and timestamp columns (names auto-detected)")
    fr.add_argument("--threshold", type=float, default=50, help="account risk threshold 0-100 (default 50)")
    fr.add_argument("--window", type=float, default=96, help="max hours one pattern may span (default 96)")
    fr.add_argument("--hop", type=float, default=48, help="max hours between receiving and forwarding (default 48)")
    fr.add_argument("--min-amount", type=float, default=2500, help="ignore transfers below this amount (default 2500)")
    fr.add_argument("--top", type=int, default=15, help="cases to print (default 15)")
    fr.add_argument("--out", "-o", help="folder for report.md, cases.csv, accounts.csv, result.json")
    fr.set_defaults(func=cmd_fraud)

    sy = sub.add_parser("synth", help="generate a synthetic bank dataset with planted laundering rings")
    sy.add_argument("--out", "-o", default="transactions.csv")
    sy.add_argument("--seed", type=int, default=7)
    sy.add_argument("--easy", action="store_true", help="no decoys or sloppy launderers")
    sy.set_defaults(func=cmd_synth)

    be = sub.add_parser("benchmark", help="measure detection accuracy on freshly generated banks")
    be.add_argument("--banks", type=int, default=10, help="number of banks to average over (default 10)")
    be.add_argument("--first-seed", type=int, default=1, help="seed of the first bank (default 1)")
    be.add_argument("--threshold", type=float, default=50, help="account risk threshold 0-100 (default 50)")
    be.set_defaults(func=cmd_benchmark)

    re_ = sub.add_parser("relation", help="check the properties of a binary relation (discrete math)")
    re_.add_argument("pairs", help="ordered pairs separated by spaces, e.g. \"a,b b,c a,c\"")
    re_.add_argument("--set", help="elements of the underlying set, e.g. a,b,c,d (default: those in the pairs)")
    re_.set_defaults(func=cmd_relation)
    return p


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        # Windows pipes default to cp1252, which can't encode the symbols we print
        if hasattr(stream, "reconfigure") and "utf" not in (stream.encoding or "").lower():
            stream.reconfigure(encoding="utf-8")
    args = build_parser().parse_args(argv)
    try:
        return args.func(args)
    except (FileNotFoundError, ValueError) as e:
        msg = f"file not found: {e.filename or e}" if isinstance(e, FileNotFoundError) else e
        print(f"error: {msg}", file=sys.stderr)
        return 2
    except BrokenPipeError:  # e.g. `triad analyze ... | head`
        sys.stderr.close()
        return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
