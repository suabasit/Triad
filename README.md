<div align="center">

# Triad

### Graph-based money-laundering detection, built on discrete math

Designed and built by **[Ahmad Basit](https://github.com/suabasit)**

Triad is a network-motif engine with three apps on top. The name has a double meaning: in graph theory a *triad* is a 3-node pattern, the building block the engine counts. Triads are also famous crime syndicates, which is what it hunts.

- **Ring Detector** finds money-laundering rings in transaction data by their *shape*: round-tripping
  cycles, smurfing fans, scatter-gather and layering chains. Every alert comes with an
  explainable risk score and an investigation-ready case file.
- **Motif Explorer** counts every 3-node pattern in a network and tests it against
  degree-preserving random networks, to find which patterns are **motifs** (far more common than
  chance) or **anti-motifs** (far rarer).
- **Discrete Lab** is the math underneath, hands on: relations and their properties, closures,
  graph isomorphism, and why there are exactly 13 connected triads.

All three run in the browser (no install, no server) or as a Python library and CLI.

### [▶ Ring Detector demo](https://suabasit.github.io/Triad/) · [▶ Motif Explorer demo](https://suabasit.github.io/Triad/explorer.html) · [▶ Discrete Lab demo](https://suabasit.github.io/Triad/lab.html)

[![Tests](https://github.com/suabasit/Triad/actions/workflows/tests.yml/badge.svg)](https://github.com/suabasit/Triad/actions/workflows/tests.yml)
[![Deploy](https://github.com/suabasit/Triad/actions/workflows/pages.yml/badge.svg)](https://suabasit.github.io/Triad/)
![Python](https://img.shields.io/badge/python-3.9%2B-3776AB)
![License](https://img.shields.io/badge/license-MIT-green)

<img src=".github/screenshots/fraud-case.png" alt="Triad Ring Detector case view" width="900">

</div>

---

## Ring Detector: money-laundering ring detection

Launderers can disguise amounts, but to move money they have to wire accounts together in
recognisable ways. Triad turns each laundering typology into a **temporal motif**: a small
graph shape whose transfers must happen *in order*, *within hours*, and *pass on most of the money*.

| Typology | Shape | Static motif |
|---|---|---|
| **Round-tripping cycle** | A → B → C (→ D → E) → A, each hop keeping 85–100% | 030C |
| **Fan-out (smurfing)** | one account → many fresh accounts, near-identical amounts, often just under 10,000 | 021D |
| **Fan-in (collection)** | many accounts → one collector, near-identical amounts | 021U |
| **Scatter-gather** | source → mules → collector | 021D + 021U |
| **Layering chain** | money hops through 3+ pass-through accounts | 021C chains |

**What you get**

- **A risk score (0–100) for every account**, built from weighted evidence with a noisy-OR,
  and the plain-English sentences behind it, e.g. *“Forwards 96% of incoming money within hours
  (mule-like behaviour)”*.
- **Cases**: related patterns merged into one investigation, with a money-flow diagram, the full
  money trail and a downloadable Markdown case report.
- **False-positive controls**: recurring relationships (payroll, rent) aren't fans; amounts
  must actually flow on; each case is scored on its own evidence.
- **Bring your own CSV**: sender / receiver / amount / timestamp columns are auto-detected
  (IBM AML and PaySim formats work), with an optional label column for an accuracy report.

**Benchmark.** There's no public real-bank data with ground truth, so (like IBM's AMLworld) the
repo includes a generator for a synthetic bank: 35k transactions of shopping, payroll, rent,
friends and suppliers, 30 planted rings, **plus innocent look-alikes** (savings sweeps, group trip
payments, family house deposits) and **sloppy launderers** who sometimes skim too much or wait too
long. Averaged over 10 generated banks, the default settings reach:

| Account precision | Account recall | Rings caught |
|:---:|:---:|:---:|
| **88%** | **92%** | **89%** |

Reproduce it with `triad benchmark`. The average hides a real difference between typologies:

| Fan-out | Fan-in | Scatter-gather | Cycle | Layering chain |
|:---:|:---:|:---:|:---:|:---:|
| 50/50 | 50/50 | 70/70 | 55/70 | 42/60 |

Cycles and chains are the weak spot: a single hop that skims too much or waits too long breaks the whole
pattern, while a fan survives losing a leaf. The false alarms are mostly group payments that look like fan-ins.
These are synthetic banks, so expect lower numbers on real data.
Lower the risk threshold to catch more, raise it for fewer and more certain alerts.

<table>
<tr>
<td><img src=".github/screenshots/fraud-overview.png" alt="Ring Detector overview"></td>
<td><img src=".github/screenshots/fraud-accounts.png" alt="Flagged accounts"></td>
</tr>
<tr>
<td align="center"><sub>Overview with accuracy against ground truth</sub></td>
<td align="center"><sub>Flagged accounts with evidence</sub></td>
</tr>
</table>

```bash
triad synth -o transactions.csv                 # generate a synthetic bank with planted rings
triad fraud transactions.csv -o report/              # detect rings → report.md, cases.csv, accounts.csv
triad fraud my_bank.csv --threshold 70 --hop 24      # your own data, stricter settings
triad benchmark --banks 10                           # accuracy on freshly generated banks
```

```
■ Triad · transactions-demo.csv   34,947 transactions · 2,209 accounts · 0.09s
  Patterns found: Round-tripping cycle 6, Fan-out (smurfing) 12, Fan-in (collection) 28, Scatter-gather 7, Layering chain 14
  53 cases · 236 accounts at risk ≥ 50 · flagged volume 4,057,410

  case    risk  accounts  txns       amount  start (UTC)       typologies
  C001      81        12    20      172,546  2026-01-08 10:35  Fan-in (collection), Fan-out (smurfing), Scatter-gather
  ...
  Accuracy vs labels  accounts P 89.4% R 96.4% F1 92.8% · transactions P 65.9% R 97.1% · rings 29/30
```

---

## Motif Explorer

<img src=".github/screenshots/results.png" alt="Triad Motif Explorer" width="900">

### What it does

Any directed network, whether emails, followers, payments or gene regulation, can be broken into
groups of three nodes. Those triads can only be wired in **13 connected ways** (chains, stars,
feed-forward loops, cycles, cliques…). Some of them show up in real networks far more often than
you'd expect from the number of connections alone. Those over-represented patterns are
**network motifs**, and they reveal how a system is actually organised.

The Motif Explorer answers: *“Which wiring patterns does this network prefer or avoid, and how sure can we be?”*

| | |
|---|---|
| **Triad census** | Exact count of all 13 connected triad classes, using canonical 6-bit codes and an O(1) lookup table |
| **Null model** | Degree-preserving double-edge swaps: every node keeps its exact in- and out-degree |
| **Statistics** | Z-scores, empirical p-values and normalised significance profiles (Milo et al., 2004) |
| **Comparison** | Two networks side by side, profile correlation, shared and opposite motifs |
| **Fingerprints** | Significance-profile heatmap of every major group, with “most similar group” matching |
| **Network view** | Interactive force-directed graph that highlights real instances of any pattern |
| **Your data** | Upload or paste any edge list (CSV/TXT, optional group labels); files never leave your browser |
| **Exports** | CSV, JSON and PNG; shareable links that reproduce an exact analysis |

### Live demo

The demo runs **entirely in your browser** (a Web Worker does the heavy lifting), so there's
nothing to install and no server. It opens on the built-in
[SNAP email-Eu-core](https://snap.stanford.edu/data/email-Eu-core.html) network: 1,005 people at a
European research institution, 24,929 email links and 42 departments.

<table>
<tr>
<td><img src=".github/screenshots/patterns.png" alt="Pattern gallery"></td>
<td><img src=".github/screenshots/network.png" alt="Network view"></td>
</tr>
<tr>
<td align="center"><sub>Each pattern with its null distribution vs the real count</sub></td>
<td align="center"><sub>Real instances of a pattern highlighted in the graph</sub></td>
</tr>
<tr>
<td colspan="2"><img src=".github/screenshots/fingerprints.png" alt="Motif fingerprints"></td>
</tr>
<tr>
<td colspan="2" align="center"><sub>Motif fingerprints: which departments communicate alike</sub></td>
</tr>
</table>

### Example finding

In **Department 15** (55 people), the *Mutual hub* pattern, where one person has two-way
conversations with two people who don't talk to each other, appears **485 times vs ~220 expected**
(Z ≈ 8). Meanwhile one-way *chains* and *feed-forward loops* are strongly avoided. Communication there
runs through reciprocal relationships around central people rather than one-way forwarding.
The fingerprint view shows almost every department shares this “reciprocal hub + clique” signature.

---

## Discrete Lab

<img src=".github/screenshots/lab.png" alt="Triad Discrete Lab" width="900">

A directed graph is a binary relation, so the whole project rests on first-course discrete math. The lab
makes that part interactive:

- **Relations.** Edit a relation as a matrix and watch the graph. Each property (reflexive, symmetric,
  antisymmetric, transitive…) is checked live, with a counterexample when it fails. Shows closures
  (Warshall's algorithm), equivalence classes and Hasse diagram edges.
- **Why 13 triads?** Build any 3-node graph, see its canonical code over all 3! orderings, its symmetries
  and its class, then count the classes with Burnside's lemma: (64 + 24 + 8) / 6 = 16, minus 3 disconnected.

| Course topic | Where it is used |
|---|---|
| Relations and digraphs | transactions and emails as sets of ordered pairs (`io.py`) |
| Closures, orders, equivalence | `relations.py` |
| Graph isomorphism | canonical codes for triads (`triads.py`) |
| Counting | the triad census, C(d, 2) neighbour pairs per node (`triads.py`) |
| Permutations, Burnside's lemma | why there are 13 classes (`relations.py`) |
| Degree sequences, invariants | the null model (`null_model.py`) |
| Discrete probability | Z-scores and p-values (`analysis.py`), risk scores (`fraud.py`) |
| Paths, cycles, components | DFS for cycles and chains, union-find for cases (`fraud.py`) |

```bash
triad relation "1,1 2,2 3,3 1,2 1,3"     # properties, counterexamples, closure, Hasse edges
```

---

## Install

```bash
git clone https://github.com/suabasit/Triad.git
cd Triad
pip install -e ".[plot]"          # or: pip install -r requirements.txt
```

```bash
# Rank groups (departments) by internal edges
triad groups data/email-Eu-core.txt.gz -l data/email-Eu-core-department-labels.txt.gz

# Analyse and compare two departments, save CSV + JSON + chart
triad analyze data/email-Eu-core.txt.gz -l data/email-Eu-core-department-labels.txt.gz \
    -g 15 5 -n 50 --seed 42 -o results/

# Analyse any edge list as a whole network
triad analyze my_network.csv -n 100

# Significance-profile table for the top 10 groups
triad fingerprint data/email-Eu-core.txt.gz -l data/email-Eu-core-department-labels.txt.gz --top 10
```

<details>
<summary>Sample output</summary>

```
■ Group 15   55 nodes · 357 edges · density 0.120 · reciprocity 0.66
   #  MAN   Pattern                    Real         Random μ±σ        Z  Verdict
  ────────────────────────────────────────────────────────────────────────────
   1  021D  Out-star                    232      383.5 ± 28.9      -5.24  anti-motif
   2  021C  Chain                       176      520.5 ± 50.3      -6.85  anti-motif
   ...
   8  201   Mutual hub                  485      222.0 ± 30.8       8.53  motif
  13  300   Clique                      145       89.1 ± 11.6       4.82  motif
```
</details>

Use it as a library:

```python
from triad import analyze, triad_census
from triad.io import load_edges, all_nodes

edges = load_edges("my_network.txt")
result = analyze(all_nodes(edges), edges, n_random=100, seed=1)
for c in result.motifs():
    print(c.man, c.name, round(c.z, 2))
```

**Input format:** one directed edge per line, `source target`, separated by spaces, tabs, commas or
semicolons. Lines starting with `#` or `%` and a `source,target` header are ignored. Self-loops and
duplicate edges are removed. Group labels use the same format: `node group`.

## How it works

1. **Clean.** Directed edges with self-loops and duplicates removed. A group is analysed as its
   *induced subgraph*.
2. **Classify.** A triad's edges are encoded as a 6-bit number for each of the 3! orderings. The
   minimum is its *canonical code*, and there are exactly 13 for connected triads. All 64 raw masks
   are precomputed into a lookup table.
3. **Enumerate.** Every connected triad has a node adjacent to both others. Neighbour pairs are walked
   once per node: open triads are counted at their single centre, closed triads only from their
   smallest node. No dedup set is needed, so memory stays flat.
4. **Randomise.** Double-edge swaps (a→b, c→d) ⟶ (a→d, c→b), rejecting self-loops and duplicates.
   In/out degrees are asserted to be unchanged.
5. **Score.** `Z = (N_real − μ_rand) / σ_rand`, empirical p-values, and the significance profile
   `SP_i = Z_i / √ΣZ_j²` for size-independent comparison.

Correctness is checked in the test suite against **NetworkX's `triadic_census`**, a brute-force
enumeration of all 3-subsets, and relabelling invariance of every class. The JavaScript engine
produces identical counts to the Python one.

## Project structure

```
triad/               Python package
  fraud.py           ring detector: temporal-motif detectors, risk scoring, cases, evaluation, reports
  synth.py           synthetic bank generator with planted rings and decoys
  triads.py          13 triad classes, canonical codes, lookup table, census
  null_model.py      degree-preserving double-edge swap randomiser
  analysis.py        Z-scores, p-values, significance profile
  relations.py       binary relations, closures, Burnside's lemma
  io.py              edge-list / label loading, induced subgraphs, group ranking
  plotting.py        matplotlib charts
  cli.py             `triad` command
docs/                Web apps, served by GitHub Pages
  index.html         Ring Detector app
  assets/fraud.js    ring-detection engine in JavaScript (same results as fraud.py)
  assets/fraud-app.js
  explorer.html      Motif Explorer app
  lab.html           Discrete Lab app (assets/lab.js, assets/lab-app.js)
  assets/engine.js   same algorithms in JavaScript
  assets/worker.js   background computation
  assets/app.js      UI, charts, network view
  data/              preprocessed email-Eu-core network
tests/               pytest + Node suites (NetworkX cross-check, detector unit tests, JS/Python parity)
data/                SNAP email dataset + synthetic transactions demo
```

## Run the web app locally

```bash
cd docs && python -m http.server 8000
# open http://localhost:8000
```

## Run the tests

```bash
pip install -e ".[dev]" && pytest
node tests/engine.test.js && node tests/fraud.test.js && node tests/lab.test.js
```

## Background

Triad grew out of a network-motif assignment in my Discrete Structures course. I've since
rebuilt and extended it into a general-purpose tool: a reusable library and CLI, a faster census
algorithm, empirical p-values and significance profiles, the interactive Motif Explorer,
the Ring Detector, which applies temporal motifs to anti-money-laundering, and the Discrete Lab,
which ties it all back to the course.

## References

- R. Milo et al., *Network Motifs: Simple Building Blocks of Complex Networks*, Science 298 (2002)
- R. Milo et al., *Superfamilies of Evolved and Designed Networks*, Science 303 (2004)
- P. Holland & S. Leinhardt, *Local Structure in Social Networks*, Sociological Methodology (1976)
- A. Paranjape, A. Benson, J. Leskovec, *Motifs in Temporal Networks*, WSDM (2017)
- E. Altman et al., *Realistic Synthetic Financial Transactions for Anti-Money Laundering Models*, NeurIPS Datasets & Benchmarks (2023)
- FATF, *Money Laundering and Terrorist Financing Typologies* (reports on structuring, mules and layering)
- Dataset: J. Leskovec, J. Kleinberg, C. Faloutsos (2007); H. Yin, A. Benson, J. Leskovec, D. Gleich (2017). [SNAP](https://snap.stanford.edu/data/email-Eu-core.html)

## Author

**Ahmad Basit** · [github.com/suabasit](https://github.com/suabasit) · suabasit@gmail.com

Released under the [MIT License](LICENSE).
