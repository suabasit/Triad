/* Triad discrete-math engine: binary relations, closures, triad isomorphism, Burnside.
 * Plain JS, no dependencies. Mirrors triad/relations.py. A relation on {0..n-1} is an
 * n x n boolean matrix M, with M[i][j] = true when (i, j) is in R.
 */
(function (root) {
  "use strict";

  const range = (n) => Array.from({ length: n }, (_, i) => i);
  const make = (n, keep) => range(n).map((i) => range(n).map((j) => !!keep(i, j)));
  const copy = (M) => M.map((row) => row.slice());

  /** {property: {holds, why, cells}}: `why` is a counterexample, `cells` the matrix cells involved. */
  function properties(M, names) {
    const n = M.length, N = names || range(n).map(String);
    const pair = (i, j) => `(${N[i]},${N[j]})`;
    const out = {};
    const check = (name, find) => {
      const bad = find();
      out[name] = bad ? { holds: false, why: bad[0], cells: bad[1] } : { holds: true, why: "", cells: [] };
    };
    const each = (f) => {
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const r = f(i, j); if (r) return r; }
      return null;
    };

    check("reflexive", () => each((i, j) => i === j && !M[i][i] && [`${pair(i, i)} is missing`, [[i, i]]]));
    check("irreflexive", () => each((i, j) => i === j && M[i][i] && [`${pair(i, i)} is present`, [[i, i]]]));
    check("symmetric", () => each((i, j) => M[i][j] && !M[j][i] && [`${pair(i, j)} is present but ${pair(j, i)} is not`, [[i, j], [j, i]]]));
    check("antisymmetric", () => each((i, j) => i !== j && M[i][j] && M[j][i] && [`${pair(i, j)} and ${pair(j, i)} are both present`, [[i, j], [j, i]]]));
    check("transitive", () => each((a, b) => {
      if (!M[a][b]) return null;
      for (let c = 0; c < n; c++) {
        if (M[b][c] && !M[a][c]) return [`${pair(a, b)} and ${pair(b, c)} are present but ${pair(a, c)} is not`, [[a, b], [b, c], [a, c]]];
      }
      return null;
    }));
    check("total", () => each((i, j) => i < j && !M[i][j] && !M[j][i] && [`${N[i]} and ${N[j]} are not comparable`, [[i, j], [j, i]]]));
    return out;
  }

  function kinds(M) {
    const p = properties(M), has = (...ks) => ks.every((k) => p[k].holds), out = [];
    if (has("reflexive", "symmetric", "transitive")) out.push("equivalence relation");
    if (has("reflexive", "antisymmetric", "transitive")) out.push(p.total.holds ? "total order" : "partial order");
    if (has("irreflexive", "transitive")) out.push("strict partial order");
    if (M.every((row) => row.filter(Boolean).length === 1)) out.push("function");
    return out;
  }

  const reflexiveClosure = (M) => make(M.length, (i, j) => M[i][j] || i === j);
  const symmetricClosure = (M) => make(M.length, (i, j) => M[i][j] || M[j][i]);

  /** Warshall, O(n^3): allow paths through one more element k each round. */
  function transitiveClosure(M) {
    const R = copy(M), n = R.length;
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) if (R[i][k]) for (let j = 0; j < n; j++) if (R[k][j]) R[i][j] = true;
    return R;
  }

  function equivalenceClasses(M) {
    const seen = new Set(), out = [];
    M.forEach((row, i) => {
      if (seen.has(i)) return;
      const cls = range(M.length).filter((j) => row[j]);
      cls.forEach((j) => seen.add(j));
      out.push(cls);
    });
    return out;
  }

  /** Hasse diagram edges of a partial order: i < j with nothing strictly in between. */
  function covers(M) {
    const n = M.length, less = (i, j) => i !== j && M[i][j], out = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (less(i, j) && !range(n).some((k) => less(i, k) && less(k, j))) out.push([i, j]);
    }
    return out;
  }

  /* ------------------------------------------------ triads and Burnside */
  const BIT_PAIRS = [[0, 1], [0, 2], [1, 0], [1, 2], [2, 0], [2, 1]];

  function permutations(items) {
    if (!items.length) return [[]];
    return items.flatMap((x, i) => permutations(items.filter((_, k) => k !== i)).map((p) => [x, ...p]));
  }

  /** Everything about one 3-node digraph given as a 6-bit mask. */
  function anatomy(mask) {
    const has = (i, j) => BIT_PAIRS.some(([a, b], k) => a === i && b === j && (mask >> k) & 1);
    const orderings = permutations([0, 1, 2]).map((perm) => {
      const bits = BIT_PAIRS.map(([i, j]) => (has(perm[i], perm[j]) ? 1 : 0));
      return { perm, bits, code: bits.reduce((s, b, k) => s + (b << k), 0) };
    });
    const code = Math.min(...orderings.map((o) => o.code));
    const automorphisms = orderings.filter((o) => o.code === mask).length;
    // i + j is 1, 2 or 3 and so identifies the node pair, whatever the direction
    const linked = new Set(BIT_PAIRS.filter((_, k) => (mask >> k) & 1).map(([i, j]) => i + j));
    return { orderings, code, automorphisms, labellings: 6 / automorphisms, connected: linked.size >= 2 };
  }

  function cycleCount(items, step) {
    const seen = new Set();
    let cycles = 0;
    for (const start of items) {
      if (seen.has(String(start))) continue;
      cycles++;
      for (let x = start; !seen.has(String(x)); x = step(x)) seen.add(String(x));
    }
    return cycles;
  }

  /** Burnside's lemma: digraphs on n nodes up to isomorphism. */
  function countDigraphs(n) {
    const edges = range(n).flatMap((i) => range(n).filter((j) => j !== i).map((j) => [i, j]));
    const perms = permutations(range(n));
    return perms.reduce((s, p) => s + 2 ** cycleCount(edges, ([i, j]) => [p[i], p[j]]), 0) / perms.length;
  }

  const api = { BIT_PAIRS, range, make, copy, properties, kinds, reflexiveClosure, symmetricClosure, transitiveClosure,
                equivalenceClasses, covers, anatomy, countDigraphs };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.LabEngine = api;
})(typeof self !== "undefined" ? self : this);
