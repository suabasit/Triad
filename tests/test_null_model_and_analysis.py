import random
from pathlib import Path

from triad.analysis import analyze
from triad.cli import main
from triad.io import parse_edges
from triad.null_model import degree_sequences, randomize

DATA = Path(__file__).resolve().parents[1] / "data"


def _graph(seed=1, n=40, p=0.1):
    rng = random.Random(seed)
    return {(u, v) for u in range(n) for v in range(n) if u != v and rng.random() < p}


def test_randomize_preserves_degrees_and_simplicity():
    edges = _graph()
    out, stats = randomize(edges, 10 * len(edges), seed=3)
    assert degree_sequences(out) == degree_sequences(edges)
    assert len(out) == len(edges)
    assert all(u != v for u, v in out)
    assert stats.accepted > 0
    assert out != edges


def test_randomize_is_reproducible():
    edges = _graph(2)
    a, _ = randomize(edges, 500, seed=9)
    b, _ = randomize(edges, 500, seed=9)
    assert a == b


def test_analyze_reports_all_classes():
    edges = _graph(4, 30, 0.15)
    r = analyze(range(30), edges, n_random=10, seed=1)
    assert len(r.classes) == 13
    assert sum(c.real for c in r.classes) == r.summary.connected_triads
    sp_norm = sum((c.sp or 0) ** 2 for c in r.classes)
    assert abs(sp_norm - 1) < 1e-9
    for c in r.classes:
        assert 0 < c.p_over <= 1 and 0 < c.p_under <= 1


def test_parse_edges_handles_csv_header_comments_loops_and_duplicates():
    text = ["# comment", "source,target", "a,b", "a,b", "b,b", "b , c", ""]
    edges, stats = parse_edges(text)
    assert edges == {("a", "b"), ("b", "c")}
    assert stats["self_loops"] == 1 and stats["duplicates"] == 1


def test_cli_end_to_end(tmp_path, capsys):
    code = main(["analyze", str(DATA / "email-Eu-core.txt.gz"),
                 "-l", str(DATA / "email-Eu-core-department-labels.txt.gz"),
                 "-g", "5", "-n", "5", "-o", str(tmp_path), "--no-plot"])
    assert code == 0
    assert (tmp_path / "results.csv").exists()
    assert "Group 5" in capsys.readouterr().out
