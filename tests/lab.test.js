// Discrete Lab engine: relation properties, closures, triad canonical codes, Burnside.
const assert = require("assert");
const path = require("path");
const L = require(path.join(__dirname, "..", "docs", "assets", "lab.js"));
const M = require(path.join(__dirname, "..", "docs", "assets", "engine.js"));

// matrix index i stands for the number i + 1
const divides = L.make(6, (i, j) => (j + 1) % (i + 1) === 0);
assert.deepStrictEqual(L.kinds(divides), ["partial order"]);
assert.deepStrictEqual(L.covers(divides).map(([i, j]) => `${i + 1}${j + 1}`), ["12", "13", "15", "24", "26", "36"]);

const mod3 = L.make(6, (i, j) => i % 3 === j % 3);
assert.deepStrictEqual(L.kinds(mod3), ["equivalence relation"]);
assert.deepStrictEqual(L.equivalenceClasses(mod3), [[0, 3], [1, 4], [2, 5]]);

const path3 = L.make(3, (i, j) => j === i + 1);
assert.strictEqual(L.properties(path3, ["a", "b", "c"]).transitive.why, "(a,b) and (b,c) are present but (a,c) is not");
assert.deepStrictEqual(L.transitiveClosure(path3), L.make(3, (i, j) => i < j));
assert.ok(!L.properties(path3).symmetric.holds && L.properties(L.symmetricClosure(path3)).symmetric.holds);
assert.ok(L.properties(L.reflexiveClosure(path3)).reflexive.holds);

// canonical codes agree with the motif engine for all 64 digraphs
const codes = M.CLASSES.map((c) => c.code);
const labellings = new Map();
for (let mask = 0; mask < 64; mask++) {
  const a = L.anatomy(mask);
  assert.strictEqual(a.connected, M.MASK_TO_CLASS[mask] > 0);
  if (a.connected) assert.strictEqual(a.code, codes[M.MASK_TO_CLASS[mask] - 1]);
  labellings.set(a.code, (labellings.get(a.code) || 0) + 1);
}
// orbit-stabiliser: each class really has 6 / |Aut| labelled versions
for (const [code, n] of labellings) assert.strictEqual(L.anatomy(code).labellings, n);
assert.strictEqual(labellings.size, 16);
assert.deepStrictEqual([1, 2, 3, 4].map(L.countDigraphs), [1, 3, 16, 218]);
console.log("lab engine tests passed");
