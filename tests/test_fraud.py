import io
import os
import subprocess
import sys
from pathlib import Path

from triad.cli import main
from triad.fraud import (Params, Transaction, analyze_transactions, detect_columns, load_transactions,
                              markdown_report, parse_time, prepare)
from triad.synth import generate, write_csv

H = 3600


def tx(rows):
    """rows: (hour, src, dst, amount)"""
    return prepare([Transaction(0, f"T{k}", int(h * H), s, d, a) for k, (h, s, d, a) in enumerate(rows)])


def types(result):
    return {t for c in result.cases for t in c["typologies"]}


def test_cycle_detected_and_time_order_matters():
    r = analyze_transactions(tx([(0, "A", "B", 10000), (3, "B", "C", 9600), (8, "C", "A", 9300)]))
    assert "cycle" in types(r)
    assert {a["account"] for a in r.flagged()} == {"A", "B", "C"}
    # same edges, but C->A happens first: not a laundering cycle
    r2 = analyze_transactions(tx([(8, "A", "B", 10000), (9, "B", "C", 9600), (0, "C", "A", 9300)]))
    assert "cycle" not in types(r2)


def test_amount_must_flow_on():
    # B forwards only 30% -> no cycle
    r = analyze_transactions(tx([(0, "A", "B", 10000), (3, "B", "C", 3000), (8, "C", "A", 2900)]))
    assert r.stats["patterns"]["cycle"] == 0


def test_scatter_gather():
    rows = []
    for k, m in enumerate("MNOP"):
        rows += [(k, "S", m, 9000 + 50 * k), (k + 5, m, "D", (9000 + 50 * k) * 0.96)]
    r = analyze_transactions(tx(rows))
    assert "scatter_gather" in types(r)
    case = r.cases[0]
    assert case["account_scores"]["S"] >= 50 and case["account_scores"]["D"] >= 50


def test_fan_out_with_structuring():
    rows = [(k * 2, "S", f"M{k}", 9500 + 30 * k) for k in range(6)]
    r = analyze_transactions(tx(rows))
    s = {a["account"]: a for a in r.accounts}
    assert "fan_out" in types(r)
    assert any(x["key"] == "structuring" for x in s["S"]["reasons"])
    assert s["M0"]["score"] >= 50     # structured leaf


def test_recurring_payroll_is_not_a_fan():
    rows = []
    for day in (0, 15):
        rows += [(day * 24 + k * 0.1, "EMP", f"E{k}", 3000 + 40 * k) for k in range(8)]
    r = analyze_transactions(tx(rows))
    assert r.stats["patterns"]["fan_out"] == 0


def test_layering_chain():
    rows, a = [], 30000
    nodes = list("ABCDEF")
    for k in range(5):
        rows.append((k * 5, nodes[k], nodes[k + 1], a))
        a *= 0.96
    r = analyze_transactions(tx(rows))
    assert "layering_chain" in types(r)
    assert len(r.flagged()) == 6


def test_benign_small_payments_ignored():
    rows = [(k, f"P{k % 7}", f"P{(k + 1) % 7}", 40 + k) for k in range(60)]
    assert analyze_transactions(tx(rows)).cases == []


def test_column_detection_and_time_formats():
    assert detect_columns(["Timestamp", "From Bank", "Account", "To Bank", "Account.1", "Amount Paid", "Is Laundering"])["dst"] == 4
    assert parse_time("2022/09/01 00:20") == parse_time("2022-09-01T00:20:00Z")
    csv_text = "sender,receiver,amount,time\nA,B,10000,2026-01-01T00:00:00Z\nB,C,9600,2026-01-01T03:00:00Z\nC,A,9300,2026-01-01T08:00:00Z\n"
    r = analyze_transactions(load_transactions(io.StringIO(csv_text)))
    assert r.stats["patterns"]["cycle"] == 1


def test_synthetic_benchmark(tmp_path):
    w = generate(seed=11)
    path = tmp_path / "tx.csv"
    write_csv(w, str(path))
    txns = load_transactions(path)
    r = analyze_transactions(txns, Params())
    m = r.metrics
    assert m["accounts"]["precision"] > 0.75
    assert m["accounts"]["recall"] > 0.85
    assert m["rings"]["detected"] >= 0.75 * m["rings"]["total"]
    assert "## C001" in markdown_report(r, txns)


def test_demo_file_is_reproducible_from_its_seed():
    """`triad synth --seed 7` must rebuild the shipped demo exactly, in any Python process."""
    demo = Path(__file__).resolve().parents[1] / "data" / "transactions-demo.csv"
    txns = load_transactions(demo)
    fresh = generate(seed=7).txns
    assert [(x.src, x.dst, x.amount, x.ring) for x in txns] == [(x.src, x.dst, x.amount, x.ring) for x in fresh]
    web_copy = demo.parents[1] / "docs" / "data" / demo.name
    assert web_copy.read_text() == demo.read_text()


def test_loader_handles_excel_exports(tmp_path):
    path = tmp_path / "excel.csv"
    path.write_text("from;to;amount;time\nA;B;10000;2026-01-01\n", encoding="utf-8-sig")
    assert [(x.src, x.dst, x.amount) for x in load_transactions(path)] == [("A", "B", 10000)]


def test_cli_reports_bad_input_without_a_traceback(tmp_path, capsys):
    empty = tmp_path / "empty.csv"
    empty.write_text("")
    bad_time = tmp_path / "bad.csv"
    bad_time.write_text("from,to,amount,time\nA,B,1,13/01/2026\n")
    for path, message in ((tmp_path / "nope.csv", "not found"), (empty, "empty"), (bad_time, "data row 1")):
        assert main(["fraud", str(path)]) == 2
        assert message in capsys.readouterr().err


def test_cli_output_survives_a_windows_codepage(tmp_path):
    """Symbols such as ■ and ≥ used to crash the CLI when output was piped on Windows."""
    env = {**os.environ, "PYTHONIOENCODING": "cp1252"}
    run = subprocess.run([sys.executable, "-m", "triad", "fraud", "data/transactions-demo.csv", "-o", str(tmp_path)],
                         cwd=Path(__file__).resolve().parents[1], env=env, capture_output=True)
    assert run.returncode == 0, run.stderr.decode(errors="replace")
    assert "≥" in (tmp_path / "report.md").read_text(encoding="utf-8")


def test_cli_benchmark(capsys):
    assert main(["benchmark", "--banks", "1"]) == 0
    assert "Scatter-gather" in capsys.readouterr().out
