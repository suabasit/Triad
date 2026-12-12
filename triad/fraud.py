"""
Triad: detect money-laundering rings as temporal network motifs.

Static motifs ask "which 3-node shapes are over-represented?". For fraud we add
time and money: a laundering hop is an edge that *follows* another edge into
the same account within a few hours and carries on most of its amount.
Each typology is a temporal motif template:

=================  ==========================================  ==============
typology           shape                                       static motif
=================  ==========================================  ==============
cycle              A -> B -> C (-> ...) -> A, time-ordered     030C (3-cycle)
fan_out            A -> {B1..Bk}, similar amounts, short span   021D out-star
fan_in             {A1..Ak} -> B, similar amounts, short span   021U in-star
scatter_gather     A -> {M1..Mk} -> C, each M forwards money    021D + 021U
layering_chain     A -> B -> C -> D -> ..., each hop forwards   021C chains
=================  ==========================================  ==============

Every account gets a 0-100 risk score that combines the evidence ("noisy-OR"),
with a plain-English reason for each piece. Connected suspicious activity is
grouped into *cases* for an investigator. If the data has ground-truth labels
(``is_laundering``), precision / recall are reported too.

The same algorithm is implemented in ``docs/assets/fraud.js`` for the web app.
"""

from __future__ import annotations

import csv
import io
import math
import re
from bisect import bisect_right
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from itertools import chain
from pathlib import Path

HOUR = 3600


# ---------------------------------------------------------------------------
# Data
# ---------------------------------------------------------------------------
@dataclass
class Transaction:
    idx: int
    id: str
    t: int              # unix seconds
    src: str
    dst: str
    amount: float
    label: int | None = None
    ring: str = ""


@dataclass
class Params:
    window_hours: float = 96        # max duration of one pattern
    hop_hours: float = 48           # max delay between receiving and forwarding
    ratio_lo: float = 0.85          # forwarded amount must be 85%..100% of received
    ratio_hi: float = 1.0
    min_amount: float = 2500        # ignore small everyday payments
    cycle_max_len: int = 5
    fan_min: int = 5                # min distinct counterparties for a fan
    fan_window_hours: float = 48
    fan_max_cv: float = 0.25        # max coefficient of variation of fan amounts
    sg_min: int = 3                 # min intermediaries for scatter-gather
    chain_min: int = 4              # min transactions in a layering chain
    short_chain_min: int = 3        # shorter chains count as weaker evidence
    chain_max: int = 8
    structuring_threshold: float = 10000
    passthrough_min_in: float = 5000
    passthrough_ratio: float = 0.7
    risk_threshold: float = 50


WEIGHTS = {
    "cycle": 50,
    "sg_source": 50, "sg_sink": 50, "sg_mid": 50,
    "chain_end": 50, "chain_mid": 45,
    "short_chain_end": 30, "short_chain_mid": 40,
    "fan_center": 50, "fan_leaf": 35,
    "structuring": 25,
    "passthrough": 20,
}


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------
_ALIASES = {
    "src": ["from_account", "from", "source", "src", "sender", "payer", "origin", "nameorig", "account"],
    "dst": ["to_account", "to", "target", "dst", "receiver", "beneficiary", "payee", "namedest", "account.1", "account_1"],
    "amount": ["amount", "amount_paid", "amount paid", "value", "amt", "amount_received", "amount received"],
    "time": ["timestamp", "time", "datetime", "date", "ts", "step"],
    "label": ["is_laundering", "is laundering", "label", "is_fraud", "isfraud", "fraud", "is_suspicious"],
    "id": ["tx_id", "id", "transaction_id", "txn_id"],
    "ring": ["ring_id", "ring", "case_id"],
    "src_bank": ["from_bank", "from bank"],
    "dst_bank": ["to_bank", "to bank"],
}


def _norm(h: str) -> str:
    return re.sub(r"\s+", " ", h.strip().lower())


def detect_columns(header: list[str]) -> dict[str, int]:
    """Map logical fields to column indices using common header names."""
    names = [_norm(h) for h in header]
    out: dict[str, int] = {}
    for field_, aliases in _ALIASES.items():
        for a in aliases:
            if a in names and names.index(a) not in out.values():
                out[field_] = names.index(a)
                break
    missing = [f for f in ("src", "dst", "amount") if f not in out]
    if missing:
        raise ValueError(f"Could not find column(s) for {missing}. Header was: {header}")
    return out


def parse_time(s: str) -> int:
    s = s.strip()
    if re.fullmatch(r"-?\d+(\.\d+)?", s):
        v = float(s)
        return int(v * HOUR) if v < 1e6 else int(v)   # small numbers = hour steps (PaySim)
    s = s.replace("/", "-").replace("Z", "+00:00")
    if re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}", s):
        s += ":00"
    try:
        dt = datetime.fromisoformat(s.replace(" ", "T"))
    except ValueError:
        raise ValueError(f"unreadable timestamp {s!r} (use YYYY-MM-DD HH:MM, or a number)") from None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


def load_transactions(source: str | Path | io.TextIOBase) -> list[Transaction]:
    """Load a transactions CSV (auto-detects common column names)."""
    # utf-8-sig: Excel puts an invisible byte-order mark before the first column name
    f = open(source, newline="", encoding="utf-8-sig") if isinstance(source, (str, Path)) else source
    with f:
        first = f.readline()
        if not first.strip():
            raise ValueError("the transactions file is empty")
        delimiter = max(",;\t", key=first.count)
        rows = csv.reader(chain([first], f), delimiter=delimiter)
        header = next(rows)
        cols = detect_columns(header)
        txns = []
        for k, r in enumerate(rows):
            if not r or len(r) <= max(cols["src"], cols["dst"], cols["amount"]):
                continue
            src, dst = r[cols["src"]].strip(), r[cols["dst"]].strip()
            if "src_bank" in cols and "dst_bank" in cols:
                src, dst = f"{r[cols['src_bank']]}:{src}", f"{r[cols['dst_bank']]}:{dst}"
            try:
                amount = float(r[cols["amount"]].replace(",", ""))
            except ValueError:
                continue
            try:
                t = parse_time(r[cols["time"]]) if "time" in cols else k
            except ValueError as e:
                raise ValueError(f"data row {k + 1}: {e}") from None
            label = int(float(r[cols["label"]])) if "label" in cols and r[cols["label"]].strip() != "" else None
            txns.append(Transaction(0, r[cols["id"]] if "id" in cols else f"T{k + 1}", t, src, dst, amount, label,
                                    r[cols["ring"]] if "ring" in cols else ""))
    return prepare(txns)


def prepare(txns: list[Transaction]) -> list[Transaction]:
    """Drop self-transfers, sort by (time, original order) and re-index."""
    keep = [x for x in txns if x.src != x.dst and x.amount > 0]
    order = sorted(range(len(keep)), key=lambda i: (keep[i].t, i))
    out = []
    for new, i in enumerate(order):
        x = keep[i]
        x.idx = new
        out.append(x)
    return out


# ---------------------------------------------------------------------------
# Detection
# ---------------------------------------------------------------------------
@dataclass
class Pattern:
    type: str
    txns: list[int]
    roles: dict[str, str]
    detail: dict = field(default_factory=dict)


def _ratio_ok(prev: float, nxt: float, p: Params) -> bool:
    r = nxt / prev
    return p.ratio_lo <= r <= p.ratio_hi + 1e-9


def _cv(vals: list[float]) -> float:
    m = sum(vals) / len(vals)
    if m == 0:
        return float("inf")
    return math.sqrt(sum((v - m) ** 2 for v in vals) / len(vals)) / m


class Detector:
    def __init__(self, txns: list[Transaction], params: Params | None = None):
        self.T = txns
        self.p = params or Params()
        self.out: dict[str, list[int]] = defaultdict(list)
        self.inn: dict[str, list[int]] = defaultdict(list)
        for x in txns:
            self.out[x.src].append(x.idx)
            self.inn[x.dst].append(x.idx)
        self.hop = self.p.hop_hours * HOUR
        self.window = self.p.window_hours * HOUR

    # -- forwarding pairs: money that comes into M and leaves M soon after ----
    def forwarding_pairs(self) -> tuple[dict[int, list[int]], dict[int, list[int]]]:
        T, p = self.T, self.p
        nxt: dict[int, list[int]] = defaultdict(list)
        prv: dict[int, list[int]] = defaultdict(list)
        for e in T:
            if e.amount < p.min_amount:
                continue
            outs = self.out.get(e.dst, [])
            for j in outs[bisect_right(outs, e.idx):]:
                f = T[j]
                if f.t - e.t > self.hop:
                    break
                if f.dst != e.src and _ratio_ok(e.amount, f.amount, p):
                    nxt[e.idx].append(j)
                    prv[j].append(e.idx)
        self.nxt, self.prv = nxt, prv
        return nxt, prv

    # -- temporal cycles ------------------------------------------------------
    def cycles(self) -> list[Pattern]:
        T, p = self.T, self.p
        found: list[Pattern] = []
        for e in T:
            if e.amount < p.min_amount:
                continue
            start, t0 = e.src, e.t
            results: list[list[int]] = []

            def dfs(path: list[int], nodes: list[str]):
                if len(results) >= 20:
                    return
                last = T[path[-1]]
                outs = self.out.get(last.dst, [])
                for j in outs[bisect_right(outs, last.idx):]:
                    f = T[j]
                    if f.t - last.t > self.hop or f.t - t0 > self.window:
                        break
                    if not _ratio_ok(last.amount, f.amount, p):
                        continue
                    if f.dst == start and len(path) + 1 >= 3:
                        results.append(path + [j])
                    elif f.dst not in nodes and len(path) + 1 < p.cycle_max_len:
                        dfs(path + [j], nodes + [f.dst])

            dfs([e.idx], [e.src, e.dst])
            for cyc in results:
                nodes = [T[i].src for i in cyc]
                found.append(Pattern("cycle", cyc, {n: "cycle" for n in nodes},
                                     {"length": len(cyc), "kept": T[cyc[-1]].amount / T[cyc[0]].amount}))
        return found

    # -- scatter-gather -------------------------------------------------------
    def scatter_gather(self) -> list[Pattern]:
        T, p = self.T, self.p
        groups: dict[tuple[str, str], list[tuple[int, int]]] = defaultdict(list)
        for i, outs in self.nxt.items():
            for j in outs:
                groups[(T[i].src, T[j].dst)].append((i, j))
        found = []
        for (s, d), pairs in sorted(groups.items()):
            mids = {T[i].dst for i, _ in pairs}
            if len(mids) < p.sg_min:
                continue
            txns = sorted({k for pr in pairs for k in pr})
            if T[txns[-1]].t - T[txns[0]].t > self.window:
                continue
            roles = {m: "sg_mid" for m in mids}
            roles[s] = "sg_source"
            roles[d] = "sg_sink"
            found.append(Pattern("scatter_gather", txns, roles, {"intermediaries": len(mids)}))
        return found

    # -- layering chains ------------------------------------------------------
    def chains(self, cycle_txns: set[int]) -> list[Pattern]:
        T, p = self.T, self.p
        found = []
        seen: set[tuple[int, ...]] = set()
        for i in sorted(self.nxt):
            if self.prv.get(i):
                continue  # not a chain start
            results: list[list[int]] = []

            def dfs(path: list[int], nodes: list[str]):
                if len(results) >= 50:
                    return
                extended = False
                if len(path) < p.chain_max:
                    for j in self.nxt.get(path[-1], []):
                        if T[j].dst not in nodes:
                            extended = True
                            dfs(path + [j], nodes + [T[j].dst])
                if not extended and len(path) >= min(p.chain_min, p.short_chain_min):
                    results.append(path)

            dfs([i], [T[i].src, T[i].dst])
            for ch in results:
                key = tuple(ch)
                if key in seen or all(k in cycle_txns for k in ch):
                    continue
                seen.add(key)
                nodes = [T[ch[0]].src] + [T[k].dst for k in ch]
                pre = "" if len(ch) >= p.chain_min else "short_"
                roles = {n: pre + "chain_mid" for n in nodes[1:-1]}
                roles[nodes[0]] = pre + "chain_end"
                roles[nodes[-1]] = pre + "chain_end"
                found.append(Pattern("layering_chain", ch, roles, {"hops": len(ch)}))
        return found

    # -- fans (smurfing / structuring) ----------------------------------------
    def fans(self) -> list[Pattern]:
        T, p = self.T, self.p
        found = []
        span = p.fan_window_hours * HOUR
        pair_times: dict[tuple[str, str], list[int]] = defaultdict(list)
        for x in T:
            pair_times[(x.src, x.dst)].append(x.t)

        def recurring(center: str, leaf: str, kind: str, t0: int, t1: int) -> bool:
            """Leaf is a regular counterparty (e.g. payroll, rent) if they also transact outside this window."""
            key = (center, leaf) if kind == "fan_out" else (leaf, center)
            return any(t < t0 - span or t > t1 + span for t in pair_times[key])

        for kind, index, other in (("fan_out", self.out, "dst"), ("fan_in", self.inn, "src")):
            for acct in sorted(index):
                lst = [i for i in index[acct] if T[i].amount >= p.min_amount]
                if len(lst) < p.fan_min:
                    continue
                hit: set[int] = set()
                r = 0
                for l in range(len(lst)):
                    r = max(r, l)
                    while r + 1 < len(lst) and T[lst[r + 1]].t - T[lst[l]].t <= span:
                        r += 1
                    win = lst[l:r + 1]
                    leaves = {getattr(T[i], other) for i in win}
                    if len(leaves) < p.fan_min or _cv([T[i].amount for i in win]) > p.fan_max_cv:
                        continue
                    t0, t1 = T[win[0]].t, T[win[-1]].t
                    if sum(recurring(acct, lf, kind, t0, t1) for lf in leaves) >= 0.5 * len(leaves):
                        continue
                    hit.update(win)
                if not hit:
                    continue
                txns = sorted(hit)
                amts = [T[i].amount for i in txns]
                th = p.structuring_threshold
                structuring = sum(0.8 * th <= a < th for a in amts) >= 0.6 * len(amts)
                roles = {getattr(T[i], other): "fan_leaf" for i in txns}
                roles[acct] = "fan_center"
                found.append(Pattern(kind, txns, roles, {"center": acct, "counterparties": len(roles) - 1,
                                                          "structuring": structuring, "cv": _cv(amts)}))
        return found

    # -- run everything -------------------------------------------------------
    def run(self) -> list[Pattern]:
        self.forwarding_pairs()
        cyc = self.cycles()
        cyc_tx = {i for pt in cyc for i in pt.txns}
        return cyc + self.scatter_gather() + self.chains(cyc_tx) + self.fans()


# ---------------------------------------------------------------------------
# Scoring, cases, evaluation
# ---------------------------------------------------------------------------
REASON_TEXT = {
    "cycle": "Part of a money cycle: funds returned to their origin through {n} accounts",
    "sg_source": "Source of a scatter-gather: split money across {n} intermediaries that all paid one collector",
    "sg_sink": "Collector in a scatter-gather: received money relayed through {n} intermediaries from one source",
    "sg_mid": "Intermediary in a scatter-gather: passed on money from a shared source to a shared collector",
    "chain_end": "Start or end of a layering chain of {n} hops",
    "chain_mid": "Pass-through hop in a layering chain of {n} hops",
    "short_chain_end": "Start or end of a short {n}-hop pass-through chain",
    "short_chain_mid": "Pass-through hop in a short {n}-hop chain",
    "fan_center": "{kind} {n} counterparties with near-identical amounts within {h} h",
    "fan_leaf": "One of several accounts in a fan of near-identical transfers",
    "structuring": "Amounts kept just under the {th:,.0f} reporting threshold",
    "passthrough": "Forwards {pct:.0f}% of incoming money within hours (mule-like behaviour)",
}


def _noisy_or(weights: list[float]) -> float:
    prod = 1.0
    for w in weights:
        prod *= 1 - w / 100
    return round(100 * (1 - prod), 1)


@dataclass
class FraudResult:
    params: Params
    stats: dict
    accounts: list[dict]
    cases: list[dict]
    patterns: list[Pattern]
    metrics: dict | None

    def flagged(self) -> list[dict]:
        return [a for a in self.accounts if a["score"] >= self.params.risk_threshold]

    def to_dict(self) -> dict:
        return {"params": asdict(self.params), "stats": self.stats, "metrics": self.metrics,
                "accounts": self.flagged(), "cases": self.cases}


def analyze_transactions(txns: list[Transaction], params: Params | None = None) -> FraudResult:
    p = params or Params()
    det = Detector(txns, p)
    patterns = det.run()
    T = txns

    # evidence per account, kept per pattern so cases can be scored on their own evidence
    pat_reasons: list[dict[str, dict[str, str]]] = []
    for pt in patterns:
        n = pt.detail.get("length") or pt.detail.get("intermediaries") or pt.detail.get("hops") or pt.detail.get("counterparties")
        rs: dict[str, dict[str, str]] = defaultdict(dict)
        for acct, role in pt.roles.items():
            if role == "fan_center":
                kind = "Sent money to" if pt.type == "fan_out" else "Received money from"
                rs[acct][role] = REASON_TEXT[role].format(kind=kind, n=n, h=int(p.fan_window_hours))
            else:
                rs[acct][role] = REASON_TEXT[role].format(n=n)
            if role in ("fan_center", "fan_leaf") and pt.detail.get("structuring"):
                rs[acct]["structuring"] = REASON_TEXT["structuring"].format(th=p.structuring_threshold)
        pat_reasons.append(rs)

    # pass-through profile (account-level behaviour)
    in_vol: dict[str, float] = defaultdict(float)
    out_vol: dict[str, float] = defaultdict(float)
    n_tx: dict[str, int] = defaultdict(int)
    for x in T:
        out_vol[x.src] += x.amount
        in_vol[x.dst] += x.amount
        n_tx[x.src] += 1
        n_tx[x.dst] += 1
    fwd_out: dict[str, set[int]] = defaultdict(set)
    for j in det.prv:
        fwd_out[T[j].src].add(j)
    passthrough: dict[str, str] = {}
    for acct, outs in fwd_out.items():
        forwarded = sum(T[j].amount for j in outs)
        if in_vol[acct] >= p.passthrough_min_in and forwarded >= p.passthrough_ratio * in_vol[acct]:
            passthrough[acct] = REASON_TEXT["passthrough"].format(pct=100 * forwarded / in_vol[acct])

    def score_accounts(pat_ids) -> dict[str, list[dict]]:
        merged: dict[str, dict[str, str]] = defaultdict(dict)
        for k in pat_ids:
            for acct, rs in pat_reasons[k].items():
                for key, text in rs.items():
                    merged[acct].setdefault(key, text)
        for acct in list(merged):
            if acct in passthrough:
                merged[acct].setdefault("passthrough", passthrough[acct])
        return {a: sorted(({"key": k, "weight": WEIGHTS[k], "text": t} for k, t in rs.items()),
                          key=lambda r: -r["weight"]) for a, rs in merged.items()}

    global_reasons = score_accounts(range(len(patterns)))
    accounts = []
    for acct, rs in global_reasons.items():
        accounts.append({
            "account": acct, "score": _noisy_or([r["weight"] for r in rs]), "reasons": rs,
            "in_volume": round(in_vol[acct], 2), "out_volume": round(out_vol[acct], 2), "transactions": n_tx[acct],
        })
    accounts.sort(key=lambda a: (-a["score"], a["account"]))
    score = {a["account"]: a["score"] for a in accounts}

    # cases: patterns merge when they share a transaction or at least two accounts
    parent = list(range(len(patterns)))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[max(ra, rb)] = min(ra, rb)

    by_tx: dict[int, list[int]] = defaultdict(list)
    by_acct: dict[str, list[int]] = defaultdict(list)
    for k, pt in enumerate(patterns):
        for i in pt.txns:
            by_tx[i].append(k)
        for a in pt.roles:
            by_acct[a].append(k)
    for ks in by_tx.values():
        for k in ks[1:]:
            union(ks[0], k)
    shared: dict[tuple[int, int], int] = defaultdict(int)
    for ks in by_acct.values():
        if len(ks) > 40:          # very busy account: don't let it glue everything together
            continue
        for x in range(len(ks)):
            for y in range(x + 1, len(ks)):
                shared[(ks[x], ks[y])] += 1
    for (a, b), n in shared.items():
        if n >= 2:
            union(a, b)
    groups: dict[int, list[int]] = defaultdict(list)
    for k in range(len(patterns)):
        groups[find(k)].append(k)

    cases = []
    for ks in groups.values():
        local = score_accounts(ks)
        local_score = {a: _noisy_or([r["weight"] for r in rs]) for a, rs in local.items()}
        risk = max(local_score.values())
        if risk < p.risk_threshold:
            continue
        txs = sorted({i for k in ks for i in patterns[k].txns})
        accts = sorted({T[i].src for i in txs} | {T[i].dst for i in txs}, key=lambda a: (-local_score.get(a, 0), a))
        cases.append({
            "accounts": accts, "transactions": [T[i].id for i in txs], "tx_index": txs,
            "typologies": sorted({patterns[k].type for k in ks}), "total_amount": round(sum(T[i].amount for i in txs), 2),
            "start": T[txs[0]].t, "end": T[txs[-1]].t, "risk": risk,
            "account_scores": {a: local_score.get(a, 0) for a in accts},
            "account_reasons": {a: local.get(a, []) for a in accts},
            "flagged_accounts": sum(local_score.get(a, 0) >= p.risk_threshold for a in accts),
            "patterns": len(ks),
        })
    cases.sort(key=lambda c: (-c["risk"], -c["total_amount"], c["start"]))
    for k, c in enumerate(cases, start=1):
        c["id"] = f"C{k:03d}"

    all_accts = {x.src for x in T} | {x.dst for x in T}
    stats = {"transactions": len(T), "accounts": len(all_accts), "volume": round(sum(x.amount for x in T), 2),
             "patterns": {t: sum(pt.type == t for pt in patterns) for t in
                          ("cycle", "fan_out", "fan_in", "scatter_gather", "layering_chain")},
             "flagged_accounts": sum(s >= p.risk_threshold for s in score.values()), "cases": len(cases),
             "flagged_volume": round(sum(c["total_amount"] for c in cases), 2),
             "start": T[0].t if T else 0, "end": T[-1].t if T else 0}
    metrics = evaluate(T, score, cases, p) if any(x.label is not None for x in T) else None
    return FraudResult(p, stats, accounts, cases, patterns, metrics)


def _prf(tp: int, fp: int, fn: int) -> dict:
    prec = tp / (tp + fp) if tp + fp else 0.0
    rec = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
    return {"tp": tp, "fp": fp, "fn": fn, "precision": round(prec, 4), "recall": round(rec, 4), "f1": round(f1, 4)}


def evaluate(T: list[Transaction], score: dict[str, float], cases: list[dict], p: Params) -> dict:
    """Compare detections with ground-truth labels."""
    bad_tx = {x.idx for x in T if x.label}
    bad_acct = {a for x in T if x.label for a in (x.src, x.dst)}
    flagged = {a for a, s in score.items() if s >= p.risk_threshold}
    case_tx = {i for c in cases for i in c["tx_index"]}
    rings: dict[str, set[str]] = defaultdict(set)
    for x in T:
        if x.label and x.ring:
            rings[x.ring].update((x.src, x.dst))
    detected = 0
    for accts in rings.values():
        detected += len(accts & flagged) >= 0.5 * len(accts)
    return {
        "accounts": _prf(len(bad_acct & flagged), len(flagged - bad_acct), len(bad_acct - flagged)),
        "transactions": _prf(len(bad_tx & case_tx), len(case_tx - bad_tx), len(bad_tx - case_tx)),
        "rings": {"total": len(rings), "detected": detected,
                  "recall": round(detected / len(rings), 4) if rings else 0.0},
    }


# ---------------------------------------------------------------------------
# Reports
# ---------------------------------------------------------------------------
TYPOLOGY_NAMES = {
    "cycle": "Round-tripping cycle", "fan_out": "Fan-out (smurfing)", "fan_in": "Fan-in (collection)",
    "scatter_gather": "Scatter-gather", "layering_chain": "Layering chain",
}


def _ts(t: int) -> str:
    return datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y-%m-%d %H:%M")


def markdown_report(result: FraudResult, txns: list[Transaction], max_cases: int = 50) -> str:
    """Investigator-style report: one section per case with reasons and the money trail."""
    acc = {a["account"]: a for a in result.accounts}
    s, p = result.stats, result.params
    lines = ["# Triad: money-laundering ring report", "",
             f"- Period: {_ts(s['start'])} to {_ts(s['end'])} UTC",
             f"- {s['transactions']:,} transactions · {s['accounts']:,} accounts · volume {s['volume']:,.2f}",
             f"- **{s['cases']} cases**, **{s['flagged_accounts']} accounts** at risk ≥ {p.risk_threshold:g}, "
             f"flagged volume {s['flagged_volume']:,.2f}", ""]
    if result.metrics:
        m = result.metrics
        lines += ["## Accuracy against ground-truth labels", "",
                  "| level | precision | recall | F1 |", "|---|---|---|---|",
                  f"| accounts | {m['accounts']['precision']:.1%} | {m['accounts']['recall']:.1%} | {m['accounts']['f1']:.1%} |",
                  f"| transactions | {m['transactions']['precision']:.1%} | {m['transactions']['recall']:.1%} | {m['transactions']['f1']:.1%} |",
                  "", f"Rings detected: {m['rings']['detected']} / {m['rings']['total']}", ""]
    for c in result.cases[:max_cases]:
        lines += [f"## {c['id']} · risk {c['risk']:.0f} · {', '.join(TYPOLOGY_NAMES[t] for t in c['typologies'])}", "",
                  f"{len(c['accounts'])} accounts · {len(c['tx_index'])} transactions · {c['total_amount']:,.2f} moved · "
                  f"{_ts(c['start'])} → {_ts(c['end'])}", "", "**Accounts**", ""]
        for a in c["accounts"]:
            rs = c["account_reasons"].get(a)
            if rs:
                lines.append(f"- `{a}` (risk {c['account_scores'][a]:.0f}): " + "; ".join(r["text"] for r in rs))
        lines += ["", "**Money trail**", "", "| time (UTC) | from | to | amount |", "|---|---|---|---:|"]
        for i in c["tx_index"]:
            x = txns[i]
            lines.append(f"| {_ts(x.t)} | `{x.src}` | `{x.dst}` | {x.amount:,.2f} |")
        lines.append("")
    return "\n".join(lines)
