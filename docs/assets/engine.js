/* Triad motif engine: triad census, degree-preserving null model, Z-scores.
 * Plain JS, no dependencies. Loaded by the page and by worker.js (importScripts).
 * Mirrors triad/triads.py + null_model.py + analysis.py.
 */
(function (root) {
  "use strict";

  // bit -> (i, j) for ordering (x0, x1, x2)
  const BIT_PAIRS = [[0, 1], [0, 2], [1, 0], [1, 2], [2, 0], [2, 1]];
  const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

  const CLASSES = [
    { id: 1, code: 3, man: "021D", name: "Out-star", desc: "One node sends to two others that don't talk to each other." },
    { id: 2, code: 6, man: "021C", name: "Chain", desc: "A message relays along a path: A → B → C." },
    { id: 3, code: 7, man: "111U", name: "Mutual + out", desc: "A mutual pair, where one member also sends to an outsider." },
    { id: 4, code: 10, man: "021U", name: "In-star", desc: "Two unconnected nodes both send to the same third node." },
    { id: 5, code: 11, man: "030T", name: "Feed-forward loop", desc: "A → B → C plus the shortcut A → C." },
    { id: 6, code: 15, man: "120U", name: "Mutual pair → target", desc: "A mutual pair that both send to the same third node." },
    { id: 7, code: 21, man: "111D", name: "In → mutual", desc: "An outsider sends to one member of a mutual pair." },
    { id: 8, code: 23, man: "201", name: "Mutual hub", desc: "One node in two mutual relationships; the other two don't talk." },
    { id: 9, code: 25, man: "030C", name: "Cycle", desc: "A → B → C → A: a directed 3-cycle." },
    { id: 10, code: 27, man: "120C", name: "Mutual + cycle", desc: "A mutual pair closed into a cycle through the third node." },
    { id: 11, code: 30, man: "120D", name: "Source → mutual pair", desc: "One node sends to both members of a mutual pair." },
    { id: 12, code: 31, man: "210", name: "Near-clique", desc: "Two mutual pairs plus one one-way edge." },
    { id: 13, code: 63, man: "300", name: "Clique", desc: "All three pairs are mutual: everyone talks to everyone." },
  ];
  CLASSES.forEach(c => { c.edges = BIT_PAIRS.filter((_, b) => (c.code >> b) & 1); });

  // raw 6-bit mask (fixed order) -> class id, 0 = disconnected
  const MASK_TO_CLASS = new Int8Array(64);
  (function build() {
    const codeToClass = {};
    CLASSES.forEach(c => { codeToClass[c.code] = c.id; });
    for (let mask = 0; mask < 64; mask++) {
      const present = new Set();
      const und = new Set();
      for (let b = 0; b < 6; b++) if ((mask >> b) & 1) {
        const [i, j] = BIT_PAIRS[b];
        present.add(i * 3 + j);
        und.add(Math.min(i, j) * 3 + Math.max(i, j));
      }
      if (und.size < 2) { MASK_TO_CLASS[mask] = 0; continue; }
      let best = 64;
      for (const p of PERMS) {
        let code = 0;
        for (let b = 0; b < 6; b++) {
          const [i, j] = BIT_PAIRS[b];
          if (present.has(p[i] * 3 + p[j])) code |= 1 << b;
        }
        if (code < best) best = code;
      }
      MASK_TO_CLASS[mask] = codeToClass[best];
    }
  })();

  // Seeded PRNG (mulberry32)
  function rng32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Build a compact graph from node ids and a flat edge list [u0, v0, u1, v1, ...]
   * (original ids). Only edges with both ends in `nodeIds` are kept.
   */
  function buildGraph(nodeIds, flatEdges) {
    const index = new Map();
    nodeIds.forEach((id, i) => index.set(id, i));
    const k = nodeIds.length;
    const src = [], dst = [];
    const seen = new Set();
    for (let e = 0; e < flatEdges.length; e += 2) {
      const a = index.get(flatEdges[e]), b = index.get(flatEdges[e + 1]);
      if (a === undefined || b === undefined || a === b) continue;
      const key = a * k + b;
      if (seen.has(key)) continue;
      seen.add(key);
      src.push(a); dst.push(b);
    }
    return { ids: nodeIds.slice(), k, src: Int32Array.from(src), dst: Int32Array.from(dst) };
  }

  function edgeKeySet(k, src, dst) {
    const s = new Set();
    for (let i = 0; i < src.length; i++) s.add(src[i] * k + dst[i]);
    return s;
  }

  function undirectedAdj(k, src, dst) {
    const sets = Array.from({ length: k }, () => new Set());
    for (let i = 0; i < src.length; i++) { sets[src[i]].add(dst[i]); sets[dst[i]].add(src[i]); }
    return sets;
  }

  function mask(a, b, c, k, E) {
    let m = 0;
    if (E.has(a * k + b)) m |= 1;
    if (E.has(a * k + c)) m |= 2;
    if (E.has(b * k + a)) m |= 4;
    if (E.has(b * k + c)) m |= 8;
    if (E.has(c * k + a)) m |= 16;
    if (E.has(c * k + b)) m |= 32;
    return m;
  }

  /** Triad census [N1..N13]. Open triads counted at their unique center,
   *  closed triads only from their smallest node: no dedup set needed. */
  function census(k, src, dst, onEach) {
    const E = edgeKeySet(k, src, dst);
    const adjSets = undirectedAdj(k, src, dst);
    const adj = adjSets.map(s => Int32Array.from(s));
    const counts = new Array(13).fill(0);
    for (let v = 0; v < k; v++) {
      const nb = adj[v];
      const n = nb.length;
      for (let i = 0; i < n; i++) {
        const u = nb[i];
        const au = adjSets[u];
        for (let j = i + 1; j < n; j++) {
          const w = nb[j];
          if (au.has(w) && (v > u || v > w)) continue;
          const cls = MASK_TO_CLASS[mask(v, u, w, k, E)];
          counts[cls - 1]++;
          if (onEach) onEach(cls, v, u, w);
        }
      }
    }
    return counts;
  }

  /** Work estimate (number of neighbour pairs), used to warn about slow runs. */
  function workEstimate(k, src, dst) {
    const adj = undirectedAdj(k, src, dst);
    let s = 0;
    for (const a of adj) s += a.size * (a.size - 1) / 2;
    return s;
  }

  /** Degree-preserving double-edge swaps. Returns new {src, dst} and accepted count. */
  function randomize(k, src0, dst0, attempts, rnd) {
    const m = src0.length;
    const src = Int32Array.from(src0), dst = Int32Array.from(dst0);
    const E = edgeKeySet(k, src, dst);
    let accepted = 0;
    if (m >= 2) {
      for (let t = 0; t < attempts; t++) {
        const i = (rnd() * m) | 0, j = (rnd() * m) | 0;
        if (i === j) continue;
        const a = src[i], b = dst[i], c = src[j], d = dst[j];
        if (a === d || c === b) continue;
        const ad = a * k + d, cb = c * k + b;
        if (E.has(ad) || E.has(cb)) continue;
        E.delete(a * k + b); E.delete(c * k + d);
        E.add(ad); E.add(cb);
        dst[i] = d; dst[j] = b;
        accepted++;
      }
    }
    return { src, dst, accepted };
  }

  function summary(g, counts) {
    const k = g.k, m = g.src.length;
    const E = edgeKeySet(k, g.src, g.dst);
    let mutual = 0;
    for (let i = 0; i < m; i++) if (E.has(g.dst[i] * k + g.src[i])) mutual++;
    return {
      nodes: k, edges: m,
      density: k > 1 ? m / (k * (k - 1)) : 0,
      reciprocity: m ? mutual / m : 0,
      triads: counts.reduce((a, b) => a + b, 0),
    };
  }

  /** Full analysis of one graph. progress(done, total) is optional. */
  function analyze(g, opts, progress) {
    const { nRandom = 50, swapMultiplier = 6, seed = 42, threshold = 2 } = opts || {};
    const real = census(g.k, g.src, g.dst);
    const attempts = Math.round(swapMultiplier * g.src.length);
    const rnd = rng32(seed);
    const samples = [];
    let accepted = 0;
    for (let r = 0; r < nRandom; r++) {
      const R = randomize(g.k, g.src, g.dst, attempts, rnd);
      accepted += R.accepted;
      samples.push(census(g.k, R.src, R.dst));
      if (progress) progress(r + 1, nRandom);
    }
    const classes = CLASSES.map((c, i) => {
      const vals = samples.map(s => s[i]);
      const n = vals.length;
      const mean = n ? vals.reduce((a, b) => a + b, 0) / n : real[i];
      const std = n ? Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / n) : 0;
      const z = std > 0 ? (real[i] - mean) / std : null;
      const pOver = (1 + vals.filter(v => v >= real[i]).length) / (n + 1);
      const pUnder = (1 + vals.filter(v => v <= real[i]).length) / (n + 1);
      const verdict = z === null ? "neutral" : z > threshold ? "motif" : z < -threshold ? "anti-motif" : "neutral";
      return { id: c.id, man: c.man, name: c.name, real: real[i], mean, std, z, pOver, pUnder, verdict, samples: vals };
    });
    const norm = Math.sqrt(classes.reduce((a, c) => a + (c.z || 0) ** 2, 0));
    classes.forEach(c => { c.sp = norm > 0 ? (c.z || 0) / norm : 0; });
    const total = attempts * nRandom;
    return {
      summary: summary(g, real), classes,
      params: { nRandom, swapMultiplier, seed, threshold },
      acceptanceRate: total ? accepted / total : 0,
    };
  }

  /** Up to `limit` node-index triples whose triad is of class `cls`. */
  function findInstances(g, cls, limit) {
    const out = [];
    try {
      census(g.k, g.src, g.dst, (c, v, u, w) => {
        if (c === cls) { out.push([v, u, w]); if (out.length >= limit) throw out; }
      });
    } catch (e) { if (e !== out) throw e; }
    return out;
  }

  /** Parse an edge list (space/tab/comma/semicolon). Returns {edges:[[u,v],...], stats}. */
  function parseEdgeText(text) {
    const edges = [];
    const seen = new Set();
    const stats = { rows: 0, selfLoops: 0, duplicates: 0, skipped: 0 };
    const lines = text.split(/\r?\n/);
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li].trim();
      if (!line || line[0] === "#" || line[0] === "%") continue;
      const parts = line.split(/[\s,;]+/).filter(Boolean);
      if (parts.length < 2) { stats.skipped++; continue; }
      const [u, v] = parts;
      if (stats.rows === 0 && /^(source|from|src|u|node1|sender)$/i.test(u)) continue;
      stats.rows++;
      if (u === v) { stats.selfLoops++; continue; }
      const key = u + "\u0000" + v;
      if (seen.has(key)) { stats.duplicates++; continue; }
      seen.add(key);
      edges.push([u, v]);
    }
    return { edges, stats };
  }

  function parseLabelText(text) {
    const labels = new Map();
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line[0] === "#" || line[0] === "%") continue;
      const parts = line.split(/[\s,;]+/).filter(Boolean);
      if (parts.length >= 2 && !/^(node|id)$/i.test(parts[0])) labels.set(parts[0], parts[1]);
    }
    return labels;
  }

  const api = { CLASSES, MASK_TO_CLASS, rng32, buildGraph, census, randomize, analyze, summary,
                findInstances, workEstimate, parseEdgeText, parseLabelText };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.MotifEngine = api;
})(typeof self !== "undefined" ? self : this);
