// Fraud engine (JS) must reproduce the Python results on the demo dataset.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const F = require(path.join(__dirname, "..", "docs", "assets", "fraud.js"));

const rows = F.parseCSV(fs.readFileSync(path.join(__dirname, "..", "docs", "data", "transactions-demo.csv"), "utf8"));
const T = F.toTransactions(rows, F.detectColumns(rows[0]));
const r = F.analyze(T);
// expected values produced by `triad fraud data/transactions-demo.csv`
assert.deepStrictEqual(r.stats.patterns, { cycle: 6, fan_out: 12, fan_in: 28, scatter_gather: 7, layering_chain: 14 });
assert.strictEqual(r.stats.flagged_accounts, 236);
assert.strictEqual(r.stats.cases, 53);
assert.strictEqual(r.metrics.accounts.tp, 211);
assert.strictEqual(r.metrics.rings.detected, 29);

// tiny hand-made cycle
const mk = (rowsArr) => F.prepare(rowsArr.map(([h, s, d, a], k) => ({ idx: 0, id: "t" + k, t: h * 3600, src: s, dst: d, amount: a, label: null, ring: "" })));
const c = F.analyze(mk([[0, "A", "B", 10000], [3, "B", "C", 9600], [8, "C", "A", 9300]]));
assert.strictEqual(c.stats.patterns.cycle, 1);
assert.strictEqual(c.cases.length, 1);
assert.deepStrictEqual(new Set(c.cases[0].accounts), new Set(["A", "B", "C"]));
assert.strictEqual(F.parseTime("2022/09/01 00:20"), F.parseTime("2022-09-01T00:20:00Z"));
console.log("fraud engine tests passed");
