// JS engine checks: canonical table, census vs known Python results, degree preservation.
const assert = require("assert");
const path = require("path");
const M = require(path.join(__dirname, "..", "docs", "assets", "engine.js"));
const data = require(path.join(__dirname, "..", "docs", "data", "email-eu-core.json"));

assert.deepStrictEqual(M.CLASSES.map((c) => c.code), [3, 6, 7, 10, 11, 15, 21, 23, 25, 27, 30, 31, 63]);

const dept = (d) => data.labels.map((l, i) => (l === d ? i : -1)).filter((i) => i >= 0);
const census = (nodes) => { const g = M.buildGraph(nodes, data.edges); return M.census(g.k, g.src, g.dst); };
// Expected values produced by the Python implementation (cross-checked with NetworkX)
assert.deepStrictEqual(census(dept(15)), [232, 176, 602, 200, 45, 52, 434, 485, 1, 73, 52, 242, 145]);
assert.deepStrictEqual(census(dept(5)), [8, 20, 61, 12, 11, 22, 39, 62, 0, 28, 29, 105, 78]);
assert.strictEqual(census([...Array(data.n).keys()]).reduce((a, b) => a + b, 0), 972294);

// randomisation keeps degrees and simplicity
const g = M.buildGraph(dept(14), data.edges);
const r = M.randomize(g.k, g.src, g.dst, 6 * g.src.length, M.rng32(1));
const deg = (s, d) => { const i = new Array(g.k).fill(0), o = new Array(g.k).fill(0); s.forEach((u, k) => { o[u]++; i[d[k]]++; }); return [i, o]; };
assert.deepStrictEqual(deg(r.src, r.dst), deg(g.src, g.dst));
assert.ok(r.accepted > 0);
const keys = new Set(); for (let k = 0; k < r.src.length; k++) { assert.notStrictEqual(r.src[k], r.dst[k]); keys.add(r.src[k] * g.k + r.dst[k]); }
assert.strictEqual(keys.size, r.src.length);

// analysis output shape
const res = M.analyze(M.buildGraph(dept(5), data.edges), { nRandom: 10, seed: 3 });
assert.strictEqual(res.classes.length, 13);
assert.ok(Math.abs(res.classes.reduce((a, c) => a + c.sp ** 2, 0) - 1) < 1e-9);

// parser
const p = M.parseEdgeText("# c\nsource,target\na,b\na,b\nb,b\nb c\n");
assert.deepStrictEqual(p.edges, [["a", "b"], ["b", "c"]]);
console.log("engine tests passed");
