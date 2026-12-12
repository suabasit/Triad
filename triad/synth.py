"""
Synthetic bank-transaction generator with planted money-laundering rings.

Real transaction data with ground truth is not public, so (like IBM's AMLworld
benchmark) we simulate it. Normal activity: card purchases at merchants,
transfers between friends (often paid back), payroll, rent and supplier
payments. On top of that we plant laundering rings of five typologies:

* ``cycle``           money goes round A -> B -> C (-> D -> E) -> A
* ``fan_out``         one account splits money across many mule accounts
* ``fan_in``          many mule accounts pay into one collector
* ``scatter_gather``  source -> many mules -> collector
* ``layering_chain``  money hops through a chain of pass-through accounts

Each planted hop keeps 93-99% of the amount (fees/skimming), happens within
hours, and fan patterns often use "structured" amounts just under the 10,000
reporting threshold.
"""

from __future__ import annotations

import csv
import math
import random
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

START = datetime(2026, 1, 1, tzinfo=timezone.utc)
HOUR = 3600
DAY = 24 * HOUR


@dataclass
class Txn:
    t: int            # seconds since START
    src: str
    dst: str
    amount: float
    ring: str = ""
    typology: str = ""

    @property
    def is_laundering(self) -> int:
        return 1 if self.ring else 0


@dataclass
class World:
    txns: list[Txn] = field(default_factory=list)
    rings: dict[str, dict] = field(default_factory=dict)


def _lognormal(rng: random.Random, mean: float, sigma: float) -> float:
    mu = math.log(mean) - sigma ** 2 / 2
    return rng.lognormvariate(mu, sigma)


def generate(seed: int = 7, n_people: int = 1800, n_merchants: int = 150, n_employers: int = 50,
             days: int = 30, n_rings: dict[str, int] | None = None, realistic: bool = True) -> World:
    """
    realistic=True adds what makes real detection hard:
      * innocent look-alikes: savings sweeps (salary -> savings -> investment within hours),
        group payments (friends each sending the same amount to an organiser),
        property deposits split across family members;
      * imperfect laundering: ~15% of hops skim more than 15% or wait longer than two days.
    """
    rng = random.Random(seed)
    w = World()
    acct = iter(f"AC{n:05d}" for n in range(1, 10 ** 6))
    people = [next(acct) for _ in range(n_people)]
    merchants = [next(acct) for _ in range(n_merchants)]
    employers = [next(acct) for _ in range(n_employers)]
    landlords = rng.sample(people, 60)
    span = days * DAY

    def add(t, s, d, a, ring="", typ=""):
        if s != d and 0 <= t < span:
            w.txns.append(Txn(int(t), s, d, round(a, 2), ring, typ))

    # ---- payroll: twice a month, salary varies per employee ----
    for p in people:
        if rng.random() < 0.7:
            emp = rng.choice(employers)
            salary = _lognormal(rng, 3000, 0.45)
            for day in (0, 15):
                add(day * DAY + 9 * HOUR + rng.randint(0, 3600), emp, p, salary)

    # ---- rent: monthly to a landlord ----
    for p in people:
        if p not in landlords and rng.random() < 0.4:
            add(rng.randint(0, 3) * DAY + rng.randint(8, 20) * HOUR, p, rng.choice(landlords), rng.uniform(700, 1500))

    # ---- shopping: Zipf-popular merchants ----
    weights = [1 / (i + 1) ** 0.9 for i in range(n_merchants)]
    for p in people:
        for _ in range(_poisson(rng, 12)):
            m = rng.choices(merchants, weights)[0]
            add(rng.uniform(0, span), p, m, _lognormal(rng, 55, 0.9))

    # ---- friends: small-world social graph, transfers often paid back ----
    friends = {p: set() for p in people}
    for i, p in enumerate(people):
        for k in (1, 2):
            q = people[(i + k) % n_people] if rng.random() > 0.3 else rng.choice(people)
            if q != p:
                friends[p].add(q); friends[q].add(p)
    for p in people:
        for _ in range(_poisson(rng, 3)):
            q = rng.choice(sorted(friends[p]))
            t = rng.uniform(0, span)
            a = _lognormal(rng, 70, 1.0)
            add(t, p, q, a)
            if rng.random() < 0.4:
                add(t + rng.uniform(2 * HOUR, 5 * DAY), q, p, a * rng.choice([1, 1, 0.5]))

    # ---- businesses: suppliers weekly, owner draws ----
    owners = {m: rng.choice(people) for m in merchants}
    for m in merchants:
        sup = rng.sample(merchants, 2)
        for week in range(days // 7 + 1):
            for s in sup:
                if s != m:
                    add(week * 7 * DAY + rng.uniform(0, 2 * DAY), m, s, _lognormal(rng, 2200, 0.6))
            add(week * 7 * DAY + rng.uniform(3 * DAY, 5 * DAY), m, owners[m], _lognormal(rng, 1500, 0.5))

    # ---- innocent look-alikes (decoys) ----
    if realistic:
        savers = rng.sample(people, 60)
        for p in savers:                      # salary -> own savings -> broker, same day
            sav, brk = next(acct), rng.choice(merchants[:10])
            for day in (0, 15):
                a = rng.uniform(2600, 6000)
                t = day * DAY + 10 * HOUR + rng.uniform(0, 6 * HOUR)
                add(t, p, sav, a)
                add(t + rng.uniform(1 * HOUR, 30 * HOUR), sav, brk, a * rng.uniform(0.9, 1.0))
        for _ in range(14):                   # group trip / wedding gift: same amount to one organiser
            org = rng.choice(people)
            share = rng.uniform(2600, 4500)
            t = rng.uniform(0, span - 2 * DAY)
            for q in rng.sample(people, rng.randint(5, 8)):
                add(t + rng.uniform(0, 30 * HOUR), q, org, share * rng.uniform(0.97, 1.03))
        for _ in range(8):                    # family pools a house deposit, then pays the agent
            buyer, agent = rng.choice(people), rng.choice(merchants)
            fam = rng.sample(people, rng.randint(3, 5))
            t = rng.uniform(0, span - 4 * DAY)
            total = 0.0
            for q in fam:
                a = rng.uniform(4000, 12000); total += a
                add(t + rng.uniform(0, 24 * HOUR), q, buyer, a)
            add(t + rng.uniform(26 * HOUR, 60 * HOUR), buyer, agent, total * rng.uniform(0.95, 1.0))

    # ---- laundering rings ----
    counts = n_rings or {"cycle": 7, "fan_out": 5, "fan_in": 5, "scatter_gather": 7, "layering_chain": 6}
    ring_no = 0

    def mule():
        """70% fresh mule accounts (some with a bit of normal activity), 30% compromised customers."""
        if rng.random() < 0.3:
            return rng.choice(people)
        a = next(acct)
        if rng.random() < 0.5:
            for _ in range(rng.randint(1, 4)):
                add(rng.uniform(0, span), a, rng.choice(merchants), _lognormal(rng, 50, 0.8))
        return a

    sloppy = 0.15 if realistic else 0.0
    hop = lambda: rng.uniform(50 * HOUR, 90 * HOUR) if rng.random() < sloppy / 2 else rng.uniform(1 * HOUR, 20 * HOUR)
    keep = lambda: rng.uniform(0.6, 0.84) if rng.random() < sloppy / 2 else rng.uniform(0.93, 0.99)
    structured = lambda: rng.uniform(8000, 9950)

    for typ, n in counts.items():
        for _ in range(n):
            ring_no += 1
            rid = f"R{ring_no:02d}"
            members: set[str] = set()
            t0 = rng.uniform(1 * DAY, span - 6 * DAY)

            def put(t, s, d, a):
                members.update((s, d)); add(t, s, d, a, rid, typ)

            if typ == "cycle":
                k = rng.randint(3, 5)
                nodes = [mule() for _ in range(k)]
                while len(set(nodes)) < k:
                    nodes = [mule() for _ in range(k)]
                a, t = rng.uniform(8000, 40000), t0
                for rep in range(rng.choice([1, 1, 2])):
                    for i in range(k):
                        put(t, nodes[i], nodes[(i + 1) % k], a)
                        t += hop(); a *= keep()
                    t += rng.uniform(1 * DAY, 3 * DAY); a = rng.uniform(8000, 40000)
            elif typ in ("fan_out", "scatter_gather"):
                src, k = mule(), rng.randint(5, 10)
                # dict.fromkeys, not a set: set order changes between runs and would break seeding
                mules = [m for m in dict.fromkeys(mule() for _ in range(k)) if m != src]
                dst = mule() if typ == "scatter_gather" else None
                for m in mules:
                    a = structured()
                    t = t0 + rng.uniform(0, 30 * HOUR)
                    put(t, src, m, a)
                    if dst and dst != m:
                        put(t + rng.uniform(2 * HOUR, 40 * HOUR), m, dst, a * keep())
            elif typ == "fan_in":
                dst, k = mule(), rng.randint(5, 10)
                for m in [m for m in dict.fromkeys(mule() for _ in range(k)) if m != dst]:
                    put(t0 + rng.uniform(0, 36 * HOUR), m, dst, structured())
            elif typ == "layering_chain":
                k = rng.randint(4, 7)
                nodes = []
                while len(nodes) < k + 1:
                    x = mule()
                    if x not in nodes:
                        nodes.append(x)
                a, t = rng.uniform(10000, 60000), t0
                for i in range(k):
                    put(t, nodes[i], nodes[i + 1], a)
                    t += hop(); a *= keep()
            w.rings[rid] = {"typology": typ, "accounts": sorted(members)}

    w.txns.sort(key=lambda x: (x.t, x.src, x.dst))
    return w


def _poisson(rng: random.Random, lam: float) -> int:
    l, k, p = math.exp(-lam), 0, 1.0
    while True:
        p *= rng.random()
        if p <= l:
            return k
        k += 1


def iso(t: int) -> str:
    return (START + timedelta(seconds=t)).strftime("%Y-%m-%dT%H:%M:%SZ")


def write_csv(world: World, path: str) -> None:
    with open(path, "w", newline="", encoding="utf-8") as f:
        wr = csv.writer(f, lineterminator="\n")
        wr.writerow(["tx_id", "timestamp", "from_account", "to_account", "amount", "is_laundering", "ring_id", "typology"])
        for i, x in enumerate(world.txns, start=1):
            wr.writerow([f"T{i:06d}", iso(x.t), x.src, x.dst, f"{x.amount:.2f}", x.is_laundering, x.ring, x.typology])
