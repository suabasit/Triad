/* Triad ring-detection engine: JavaScript port of triad/fraud.py.
 * Detects laundering typologies as temporal motifs, scores accounts, builds cases.
 */
(function (root) {
  "use strict";
  const HOUR = 3600;

  const DEFAULTS = {
    window_hours: 96, hop_hours: 48, ratio_lo: 0.85, ratio_hi: 1.0, min_amount: 2500,
    cycle_max_len: 5, fan_min: 5, fan_window_hours: 48, fan_max_cv: 0.25, sg_min: 3,
    chain_min: 4, short_chain_min: 3, chain_max: 8, structuring_threshold: 10000,
    passthrough_min_in: 5000, passthrough_ratio: 0.7, risk_threshold: 50,
  };

  const WEIGHTS = {
    cycle: 50, sg_source: 50, sg_sink: 50, sg_mid: 50, chain_end: 50, chain_mid: 45,
    short_chain_end: 30, short_chain_mid: 40, fan_center: 50, fan_leaf: 35, structuring: 25, passthrough: 20,
  };

  const TYPOLOGY_NAMES = {
    cycle: "Round-tripping cycle", fan_out: "Fan-out (smurfing)", fan_in: "Fan-in (collection)",
    scatter_gather: "Scatter-gather", layering_chain: "Layering chain",
  };

  const fmt0 = (x) => Math.round(x).toLocaleString("en-US");
  const REASON_TEXT = {
    cycle: (o) => `Part of a money cycle: funds returned to their origin through ${o.n} accounts`,
    sg_source: (o) => `Source of a scatter-gather: split money across ${o.n} intermediaries that all paid one collector`,
    sg_sink: (o) => `Collector in a scatter-gather: received money relayed through ${o.n} intermediaries from one source`,
    sg_mid: () => "Intermediary in a scatter-gather: passed on money from a shared source to a shared collector",
    chain_end: (o) => `Start or end of a layering chain of ${o.n} hops`,
    chain_mid: (o) => `Pass-through hop in a layering chain of ${o.n} hops`,
    short_chain_end: (o) => `Start or end of a short ${o.n}-hop pass-through chain`,
    short_chain_mid: (o) => `Pass-through hop in a short ${o.n}-hop chain`,
    fan_center: (o) => `${o.kind} ${o.n} counterparties with near-identical amounts within ${o.h} h`,
    fan_leaf: () => "One of several accounts in a fan of near-identical transfers",
    structuring: (o) => `Amounts kept just under the ${fmt0(o.th)} reporting threshold`,
    passthrough: (o) => `Forwards ${Math.round(o.pct)}% of incoming money within hours (mule-like behaviour)`,
  };

  /* ---------------------------------------------------------------- CSV */
  function parseCSV(text) {
    const rows = [];
    let row = [], field = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
      } else if (c === '"') q = true;
      else if (c === "," || c === ";" || c === "\t") { row.push(field); field = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(field); field = "";
        if (row.length > 1 || row[0] !== "") rows.push(row);
        row = [];
      } else field += c;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  const ALIASES = {
    src: ["from_account", "from", "source", "src", "sender", "payer", "origin", "nameorig", "account"],
    dst: ["to_account", "to", "target", "dst", "receiver", "beneficiary", "payee", "namedest", "account.1", "account_1"],
    amount: ["amount", "amount_paid", "amount paid", "value", "amt", "amount_received", "amount received"],
    time: ["timestamp", "time", "datetime", "date", "ts", "step"],
    label: ["is_laundering", "is laundering", "label", "is_fraud", "isfraud", "fraud", "is_suspicious"],
    id: ["tx_id", "id", "transaction_id", "txn_id"],
    ring: ["ring_id", "ring", "case_id"],
    src_bank: ["from_bank", "from bank"],
    dst_bank: ["to_bank", "to bank"],
  };

  function detectColumns(header) {
    const names = header.map((h) => h.trim().toLowerCase().replace(/\s+/g, " "));
    const out = {};
    const used = new Set();
    for (const [f, aliases] of Object.entries(ALIASES)) {
      for (const a of aliases) {
        const k = names.indexOf(a);
        if (k >= 0 && !used.has(k)) { out[f] = k; used.add(k); break; }
      }
    }
    return out;
  }

  function parseTime(s) {
    s = String(s).trim();
    if (/^-?\d+(\.\d+)?$/.test(s)) { const v = parseFloat(s); return v < 1e6 ? Math.trunc(v * HOUR) : Math.trunc(v); }
    s = s.replace(/\//g, "-").replace("Z", "+00:00");
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) s += ":00";
    s = s.replace(" ", "T");
    if (!/[+-]\d{2}:\d{2}$/.test(s)) s += "+00:00";
    const ms = Date.parse(s);
    if (Number.isNaN(ms)) throw new Error("Unreadable timestamp: " + s);
    return Math.trunc(ms / 1000);
  }

  /** rows -> transactions. cols: field -> column index (from detectColumns, possibly user-edited) */
  function toTransactions(rows, cols) {
    for (const f of ["src", "dst", "amount"]) if (cols[f] === undefined) throw new Error(`Missing column for "${f}"`);
    const out = [];
    const need = Math.max(cols.src, cols.dst, cols.amount);
    for (let k = 1; k < rows.length; k++) {
      const r = rows[k];
      if (!r || r.length <= need) continue;
      let src = r[cols.src].trim(), dst = r[cols.dst].trim();
      if (cols.src_bank !== undefined && cols.dst_bank !== undefined) { src = `${r[cols.src_bank]}:${src}`; dst = `${r[cols.dst_bank]}:${dst}`; }
      const amount = parseFloat(String(r[cols.amount]).replace(/,/g, ""));
      if (Number.isNaN(amount)) continue;
      const t = cols.time !== undefined ? parseTime(r[cols.time]) : k - 1;
      const lab = cols.label !== undefined && String(r[cols.label]).trim() !== "" ? Math.trunc(parseFloat(r[cols.label])) : null;
      out.push({ idx: 0, id: cols.id !== undefined ? r[cols.id] : `T${k}`, t, src, dst, amount, label: lab,
                 ring: cols.ring !== undefined ? r[cols.ring] : "" });
    }
    return prepare(out);
  }

  function prepare(txns) {
    const keep = txns.filter((x) => x.src !== x.dst && x.amount > 0);
    const order = keep.map((_, i) => i).sort((a, b) => keep[a].t - keep[b].t || a - b);
    return order.map((i, n) => { const x = keep[i]; x.idx = n; return x; });
  }

  /* ---------------------------------------------------------- detection */
  const bisectRight = (arr, x) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= x) lo = m + 1; else hi = m; } return lo; };
  const ratioOk = (prev, nxt, p) => { const r = nxt / prev; return r >= p.ratio_lo && r <= p.ratio_hi + 1e-9; };
  function cv(vals) {
    const m = vals.reduce((a, b) => a + b, 0) / vals.length;
    if (m === 0) return Infinity;
    return Math.sqrt(vals.reduce((a, v) => a + (v - m) ** 2, 0) / vals.length) / m;
  }
  const pushMap = (m, k, v) => { let a = m.get(k); if (!a) { a = []; m.set(k, a); } a.push(v); };

  function detect(T, p) {
    const out = new Map(), inn = new Map();
    for (const x of T) { pushMap(out, x.src, x.idx); pushMap(inn, x.dst, x.idx); }
    const hop = p.hop_hours * HOUR, window = p.window_hours * HOUR;

    // forwarding pairs
    const nxt = new Map(), prv = new Map();
    for (const e of T) {
      if (e.amount < p.min_amount) continue;
      const outs = out.get(e.dst) || [];
      for (let q = bisectRight(outs, e.idx); q < outs.length; q++) {
        const f = T[outs[q]];
        if (f.t - e.t > hop) break;
        if (f.dst !== e.src && ratioOk(e.amount, f.amount, p)) { pushMap(nxt, e.idx, f.idx); pushMap(prv, f.idx, e.idx); }
      }
    }

    const patterns = [];
    // cycles
    for (const e of T) {
      if (e.amount < p.min_amount) continue;
      const start = e.src, t0 = e.t, results = [];
      const dfs = (path, nodes) => {
        if (results.length >= 20) return;
        const last = T[path[path.length - 1]];
        const outs = out.get(last.dst) || [];
        for (let q = bisectRight(outs, last.idx); q < outs.length; q++) {
          const f = T[outs[q]];
          if (f.t - last.t > hop || f.t - t0 > window) break;
          if (!ratioOk(last.amount, f.amount, p)) continue;
          if (f.dst === start && path.length + 1 >= 3) results.push(path.concat(f.idx));
          else if (!nodes.includes(f.dst) && path.length + 1 < p.cycle_max_len) dfs(path.concat(f.idx), nodes.concat(f.dst));
        }
      };
      dfs([e.idx], [e.src, e.dst]);
      for (const cyc of results) {
        const roles = {};
        cyc.forEach((i) => { roles[T[i].src] = "cycle"; });
        patterns.push({ type: "cycle", txns: cyc, roles, detail: { length: cyc.length, kept: T[cyc[cyc.length - 1]].amount / T[cyc[0]].amount } });
      }
    }
    const cycleTx = new Set(patterns.flatMap((pt) => pt.txns));

    // scatter-gather
    const groups = new Map();
    for (const [i, outs] of nxt) for (const j of outs) pushMap(groups, T[i].src + "\u0000" + T[j].dst, [i, j]);
    const sgKeys = [...groups.keys()].sort((a, b) => {
      const [as, ad] = a.split("\u0000"), [bs, bd] = b.split("\u0000");
      return as < bs ? -1 : as > bs ? 1 : ad < bd ? -1 : ad > bd ? 1 : 0;
    });
    for (const key of sgKeys) {
      const pairs = groups.get(key);
      const [s, d] = key.split("\u0000");
      const mids = new Set(pairs.map(([i]) => T[i].dst));
      if (mids.size < p.sg_min) continue;
      const txns = [...new Set(pairs.flat())].sort((a, b) => a - b);
      if (T[txns[txns.length - 1]].t - T[txns[0]].t > window) continue;
      const roles = {};
      mids.forEach((m) => { roles[m] = "sg_mid"; });
      roles[s] = "sg_source"; roles[d] = "sg_sink";
      patterns.push({ type: "scatter_gather", txns, roles, detail: { intermediaries: mids.size } });
    }

    // layering chains
    const seen = new Set();
    const minLen = Math.min(p.chain_min, p.short_chain_min);
    for (const i of [...nxt.keys()].sort((a, b) => a - b)) {
      if ((prv.get(i) || []).length) continue;
      const results = [];
      const dfs = (path, nodes) => {
        if (results.length >= 50) return;
        let extended = false;
        if (path.length < p.chain_max) {
          for (const j of nxt.get(path[path.length - 1]) || []) {
            if (!nodes.includes(T[j].dst)) { extended = true; dfs(path.concat(j), nodes.concat(T[j].dst)); }
          }
        }
        if (!extended && path.length >= minLen) results.push(path);
      };
      dfs([i], [T[i].src, T[i].dst]);
      for (const ch of results) {
        const key = ch.join(",");
        if (seen.has(key) || ch.every((k) => cycleTx.has(k))) continue;
        seen.add(key);
        const nodes = [T[ch[0]].src].concat(ch.map((k) => T[k].dst));
        const pre = ch.length >= p.chain_min ? "" : "short_";
        const roles = {};
        nodes.slice(1, -1).forEach((n) => { roles[n] = pre + "chain_mid"; });
        roles[nodes[0]] = pre + "chain_end"; roles[nodes[nodes.length - 1]] = pre + "chain_end";
        patterns.push({ type: "layering_chain", txns: ch, roles, detail: { hops: ch.length } });
      }
    }

    // fans
    const span = p.fan_window_hours * HOUR;
    const pairTimes = new Map();
    for (const x of T) pushMap(pairTimes, x.src + "\u0000" + x.dst, x.t);
    const recurring = (center, leaf, kind, t0, t1) => {
      const key = kind === "fan_out" ? center + "\u0000" + leaf : leaf + "\u0000" + center;
      return (pairTimes.get(key) || []).some((t) => t < t0 - span || t > t1 + span);
    };
    for (const [kind, index, other] of [["fan_out", out, "dst"], ["fan_in", inn, "src"]]) {
      for (const acct of [...index.keys()].sort()) {
        const lst = index.get(acct).filter((i) => T[i].amount >= p.min_amount);
        if (lst.length < p.fan_min) continue;
        const hit = new Set();
        let r = 0;
        for (let l = 0; l < lst.length; l++) {
          r = Math.max(r, l);
          while (r + 1 < lst.length && T[lst[r + 1]].t - T[lst[l]].t <= span) r++;
          const win = lst.slice(l, r + 1);
          const leaves = new Set(win.map((i) => T[i][other]));
          if (leaves.size < p.fan_min || cv(win.map((i) => T[i].amount)) > p.fan_max_cv) continue;
          const t0 = T[win[0]].t, t1 = T[win[win.length - 1]].t;
          let rec = 0;
          leaves.forEach((lf) => { if (recurring(acct, lf, kind, t0, t1)) rec++; });
          if (rec >= 0.5 * leaves.size) continue;
          win.forEach((i) => hit.add(i));
        }
        if (!hit.size) continue;
        const txns = [...hit].sort((a, b) => a - b);
        const amts = txns.map((i) => T[i].amount);
        const th = p.structuring_threshold;
        const structuring = amts.filter((a) => a >= 0.8 * th && a < th).length >= 0.6 * amts.length;
        const roles = {};
        txns.forEach((i) => { roles[T[i][other]] = "fan_leaf"; });
        roles[acct] = "fan_center";
        patterns.push({ type: kind, txns, roles, detail: { center: acct, counterparties: Object.keys(roles).length - 1, structuring, cv: cv(amts) } });
      }
    }
    // order like Python: cycles, scatter-gather, chains, fans
    const order = { cycle: 0, scatter_gather: 1, layering_chain: 2, fan_out: 3, fan_in: 3 };
    patterns.sort((a, b) => order[a.type] - order[b.type]);
    return { patterns, nxt, prv };
  }

  /* ------------------------------------------------------------ scoring */
  const noisyOr = (ws) => { let prod = 1; for (const w of ws) prod *= 1 - w / 100; return Math.round(1000 * (1 - prod)) / 10; };

  function analyze(T, params) {
    const p = Object.assign({}, DEFAULTS, params || {});
    const { patterns, prv } = detect(T, p);

    const patReasons = patterns.map((pt) => {
      const d = pt.detail;
      const n = d.length || d.intermediaries || d.hops || d.counterparties;
      const rs = {};
      for (const [acct, role] of Object.entries(pt.roles)) {
        rs[acct] = rs[acct] || {};
        if (role === "fan_center") {
          rs[acct][role] = REASON_TEXT[role]({ kind: pt.type === "fan_out" ? "Sent money to" : "Received money from", n, h: Math.trunc(p.fan_window_hours) });
        } else rs[acct][role] = REASON_TEXT[role]({ n });
        if ((role === "fan_center" || role === "fan_leaf") && d.structuring) rs[acct].structuring = REASON_TEXT.structuring({ th: p.structuring_threshold });
      }
      return rs;
    });

    const inVol = new Map(), outVol = new Map(), nTx = new Map();
    const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
    for (const x of T) { add(outVol, x.src, x.amount); add(inVol, x.dst, x.amount); add(nTx, x.src, 1); add(nTx, x.dst, 1); }
    const fwdOut = new Map();
    for (const j of prv.keys()) { const a = T[j].src; if (!fwdOut.has(a)) fwdOut.set(a, new Set()); fwdOut.get(a).add(j); }
    const passthrough = new Map();
    for (const [acct, outs] of fwdOut) {
      let fw = 0; outs.forEach((j) => { fw += T[j].amount; });
      const iv = inVol.get(acct) || 0;
      if (iv >= p.passthrough_min_in && fw >= p.passthrough_ratio * iv) passthrough.set(acct, REASON_TEXT.passthrough({ pct: 100 * fw / iv }));
    }

    const scoreAccounts = (ids) => {
      const merged = new Map();
      for (const k of ids) for (const [acct, rs] of Object.entries(patReasons[k])) {
        if (!merged.has(acct)) merged.set(acct, {});
        const m = merged.get(acct);
        for (const [key, text] of Object.entries(rs)) if (!(key in m)) m[key] = text;
      }
      for (const [acct, m] of merged) if (passthrough.has(acct) && !("passthrough" in m)) m.passthrough = passthrough.get(acct);
      const out = new Map();
      for (const [acct, m] of merged) out.set(acct, Object.entries(m).map(([key, text]) => ({ key, weight: WEIGHTS[key], text })).sort((a, b) => b.weight - a.weight));
      return out;
    };

    const global = scoreAccounts(patterns.map((_, k) => k));
    const accounts = [...global].map(([acct, rs]) => ({
      account: acct, score: noisyOr(rs.map((r) => r.weight)), reasons: rs,
      in_volume: inVol.get(acct) || 0, out_volume: outVol.get(acct) || 0, transactions: nTx.get(acct) || 0,
    })).sort((a, b) => b.score - a.score || (a.account < b.account ? -1 : 1));
    const score = new Map(accounts.map((a) => [a.account, a.score]));

    // cases
    const parent = patterns.map((_, k) => k);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
    const byTx = new Map(), byAcct = new Map();
    patterns.forEach((pt, k) => { pt.txns.forEach((i) => pushMap(byTx, i, k)); Object.keys(pt.roles).forEach((a) => pushMap(byAcct, a, k)); });
    for (const ks of byTx.values()) for (let q = 1; q < ks.length; q++) union(ks[0], ks[q]);
    const shared = new Map();
    for (const ks of byAcct.values()) {
      if (ks.length > 40) continue;
      for (let x = 0; x < ks.length; x++) for (let y = x + 1; y < ks.length; y++) { const key = ks[x] * 1e6 + ks[y]; shared.set(key, (shared.get(key) || 0) + 1); }
    }
    for (const [key, n] of shared) if (n >= 2) union(Math.floor(key / 1e6), key % 1e6);
    const grp = new Map();
    patterns.forEach((_, k) => pushMap(grp, find(k), k));

    let cases = [];
    for (const ks of grp.values()) {
      const local = scoreAccounts(ks);
      const ls = new Map([...local].map(([a, rs]) => [a, noisyOr(rs.map((r) => r.weight))]));
      const risk = Math.max(...ls.values());
      if (risk < p.risk_threshold) continue;
      const txs = [...new Set(ks.flatMap((k) => patterns[k].txns))].sort((a, b) => a - b);
      const acctSet = new Set(); txs.forEach((i) => { acctSet.add(T[i].src); acctSet.add(T[i].dst); });
      const accts = [...acctSet].sort((a, b) => (ls.get(b) || 0) - (ls.get(a) || 0) || (a < b ? -1 : 1));
      cases.push({
        accounts: accts, transactions: txs.map((i) => T[i].id), tx_index: txs,
        typologies: [...new Set(ks.map((k) => patterns[k].type))].sort(),
        total_amount: Math.round(txs.reduce((a, i) => a + T[i].amount, 0) * 100) / 100,
        start: T[txs[0]].t, end: T[txs[txs.length - 1]].t, risk,
        account_scores: Object.fromEntries(accts.map((a) => [a, ls.get(a) || 0])),
        account_reasons: Object.fromEntries(accts.map((a) => [a, local.get(a) || []])),
        flagged_accounts: accts.filter((a) => (ls.get(a) || 0) >= p.risk_threshold).length,
        patterns: ks.length,
      });
    }
    cases.sort((a, b) => b.risk - a.risk || b.total_amount - a.total_amount || a.start - b.start);
    cases.forEach((c, k) => { c.id = "C" + String(k + 1).padStart(3, "0"); });

    const allAccts = new Set(); T.forEach((x) => { allAccts.add(x.src); allAccts.add(x.dst); });
    const patCount = {};
    for (const t of ["cycle", "fan_out", "fan_in", "scatter_gather", "layering_chain"]) patCount[t] = patterns.filter((pt) => pt.type === t).length;
    const stats = {
      transactions: T.length, accounts: allAccts.size, volume: T.reduce((a, x) => a + x.amount, 0), patterns: patCount,
      flagged_accounts: [...score.values()].filter((s) => s >= p.risk_threshold).length, cases: cases.length,
      flagged_volume: cases.reduce((a, c) => a + c.total_amount, 0), start: T.length ? T[0].t : 0, end: T.length ? T[T.length - 1].t : 0,
    };
    const metrics = T.some((x) => x.label !== null && x.label !== undefined) ? evaluate(T, score, cases, p) : null;
    return { params: p, stats, accounts, cases, patterns, metrics };
  }

  function prf(tp, fp, fn) {
    const precision = tp + fp ? tp / (tp + fp) : 0, recall = tp + fn ? tp / (tp + fn) : 0;
    return { tp, fp, fn, precision, recall, f1: precision + recall ? 2 * precision * recall / (precision + recall) : 0 };
  }

  function evaluate(T, score, cases, p) {
    const badTx = new Set(), badAcct = new Set(), rings = new Map();
    for (const x of T) if (x.label) {
      badTx.add(x.idx); badAcct.add(x.src); badAcct.add(x.dst);
      if (x.ring) { if (!rings.has(x.ring)) rings.set(x.ring, new Set()); rings.get(x.ring).add(x.src).add(x.dst); }
    }
    const flagged = new Set([...score].filter(([, s]) => s >= p.risk_threshold).map(([a]) => a));
    const caseTx = new Set(cases.flatMap((c) => c.tx_index));
    const inter = (a, b) => [...a].filter((x) => b.has(x)).length;
    let detected = 0;
    for (const accts of rings.values()) if (inter(accts, flagged) >= 0.5 * accts.size) detected++;
    return {
      accounts: prf(inter(badAcct, flagged), flagged.size - inter(flagged, badAcct), badAcct.size - inter(badAcct, flagged)),
      transactions: prf(inter(badTx, caseTx), caseTx.size - inter(caseTx, badTx), badTx.size - inter(badTx, caseTx)),
      rings: { total: rings.size, detected, recall: rings.size ? detected / rings.size : 0 },
    };
  }

  const api = { DEFAULTS, WEIGHTS, TYPOLOGY_NAMES, parseCSV, detectColumns, parseTime, toTransactions, prepare, analyze };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.FraudEngine = api;
})(typeof self !== "undefined" ? self : this);
