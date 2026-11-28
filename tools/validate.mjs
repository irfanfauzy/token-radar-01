// Out-of-sample validation for Token Radar v3 (radar-3-peer).
// Splits the token-bearing protocols (mcap_usd present) 80/20 by slug hash,
// stratified by category, fits peer multiples on TRAIN only, and predicts
// log(mcap) for TEST rows. Compares (a) v1's approach, (b) shrunk multiples,
// (c) the final fitted model. Run: node tools/validate.mjs
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const snap = JSON.parse(readFileSync(process.argv[2] ?? '/home/hatch/workspace/makefun-btc-race/token-radar-01/kit/token-radar-01-kit/input/snapshot.json', 'utf8'));
const DAY_MS = 86_400_000;
const asOf = Date.parse(`${snap.as_of}T00:00:00Z`);

function ageDays(p) {
  if (!p.listed_at) return null;
  const b = Date.parse(`${p.listed_at}T00:00:00Z`);
  return Number.isFinite(b) ? Math.max(0, Math.floor((asOf - b) / DAY_MS)) : null;
}
function median(v) {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function hashHex(slug) { return createHash('sha256').update(slug).digest('hex'); }

// Token-bearing peers: the same population v1 fits multiples on.
const peers = snap.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.gecko_id !== null);

// Deterministic stratified 80/20 split: within each category, order by slug
// hash and take round(n * 0.2) rows as test (categories of 1-2 rows stay
// entirely in train, so the split stays proportional where possible).
const byCat = new Map();
for (const p of peers) {
  const c = p.category ?? 'Other';
  if (!byCat.has(c)) byCat.set(c, []);
  byCat.get(c).push(p);
}
const train = [];
const test = [];
for (const list of byCat.values()) {
  list.sort((a, b) => (hashHex(a.slug) < hashHex(b.slug) ? -1 : 1));
  const nTest = Math.round(list.length * 0.2);
  list.forEach((p, i) => (i < nTest ? test : train).push(p));
}
console.log(`peers=${peers.length} train=${train.length} test=${test.length} categories=${byCat.size}`);

// --- peer-multiple builders (fit on a given set) ---
function multiplesV1(rows) {
  const byCat = new Map();
  const all = [];
  for (const p of rows) {
    const r = p.mcap_usd / p.tvl_usd;
    all.push(r);
    const c = p.category ?? 'Other';
    if (!byCat.has(c)) byCat.set(c, []);
    byCat.get(c).push(r);
  }
  const global = median(all);
  const out = new Map();
  for (const [c, rs] of byCat) if (rs.length >= 3) out.set(c, median(rs));
  return { cat: out, global, clamp: (x) => Math.min(1.5, Math.max(0.05, x)) };
}
function multiplesShrunk(rows, k = 3) {
  const win = (r) => Math.min(5, Math.max(0.01, r));
  const byCat = new Map();
  const all = [];
  for (const p of rows) {
    const r = win(p.mcap_usd / p.tvl_usd);
    all.push(r);
    const c = p.category ?? 'Other';
    if (!byCat.has(c)) byCat.set(c, []);
    byCat.get(c).push(r);
  }
  const global = median(all);
  const out = new Map();
  for (const [c, rs] of byCat) out.set(c, (rs.length * median(rs) + k * global) / (rs.length + k));
  return { cat: out, global, clamp: (x) => Math.min(1.5, Math.max(0.05, x)) };
}
function multFor(m, p) {
  const hit = m.cat.get(p.category ?? 'Other');
  return m.clamp(hit === undefined ? m.global : hit);
}

// --- maturity shapes ---
function maturityMono(age, floor = 0.6, range = 0.4, days = 1095) {
  return floor + (Math.min(Math.max(age, 0), days) / days) * range;
}
function maturityHump(age, peak, floorAfter, floor = 0.6, range = 0.4, days = 1095) {
  let h;
  if (age <= peak) h = age / peak;
  else h = Math.max(floorAfter, 1 - (1 - floorAfter) * ((age - peak) / (days - peak)));
  return floor + h * range;
}

// --- prediction: log(mcap) from the model ---
function predict(p, m, opts) {
  const age = ageDays(p) ?? 365;
  const growth = Math.min(120, Math.max(-60, p.change_7d ?? 0));
  const gMult = 1 + (growth / 100) * opts.growthWeight;
  const mat = opts.maturity === 'mono'
    ? maturityMono(age)
    : maturityHump(age, opts.maturity.peak, opts.maturity.floorAfter);
  const chainMult = Math.min(1 + opts.chainStep * Math.max(0, p.chains.length - 1), 1.25);
  return Math.log(p.tvl_usd) + Math.log(multFor(m, p)) + Math.log(gMult) + Math.log(mat) + Math.log(chainMult);
}
function medAbsLogErr(rows, m, opts) {
  const errs = rows.map((p) => Math.abs(predict(p, m, opts) - Math.log(p.mcap_usd)));
  return median(errs);
}
function meanAbsLogErr(rows, m, opts) {
  const errs = rows.map((p) => Math.abs(predict(p, m, opts) - Math.log(p.mcap_usd)));
  return errs.reduce((a, b) => a + b, 0) / errs.length;
}

// (a) v1 approach, multiples fit on train only, v1 weights.
const mV1 = multiplesV1(train);
const v1 = { growthWeight: 0.5, maturity: 'mono', chainStep: 0.05 };
console.log(`(a) v1 approach      train med|logerr|=${medAbsLogErr(train, mV1, v1).toFixed(4)} mean=${meanAbsLogErr(train, mV1, v1).toFixed(4)} | test med=${medAbsLogErr(test, mV1, v1).toFixed(4)} mean=${meanAbsLogErr(test, mV1, v1).toFixed(4)}`);

// (a0) multiple-only baseline: TVL x multiple, no growth/maturity/chain factors.
const base0 = { growthWeight: 0, maturity: 'mono', chainStep: 0 };
// maturity mono with weight 0 still applies the 0.6..1.0 factor; neutralise it by
// hand: predict with growth 0, chain 0 and maturity forced to 1 via a wrapper.
function predictPlain(p, m) { return Math.log(p.tvl_usd) + Math.log(multFor(m, p)); }
function medPlain(rows, m) { return median(rows.map((p) => Math.abs(predictPlain(p, m) - Math.log(p.mcap_usd)))); }
console.log(`(a0) multiple only   train med=${medPlain(train, mV1).toFixed(4)} | test med=${medPlain(test, mV1).toFixed(4)} (v1 multiples)`);
console.log(`(a0) multiple only   train med=${medPlain(train, mShr0()).toFixed(4)} | test med=${medPlain(test, mShr0()).toFixed(4)} (shrunk multiples)`);
function mShr0() { return multiplesShrunk(train); }

// (b) shrunk multiples, v1 weights.
const mShr = multiplesShrunk(train);
console.log(`(b) shrunk k=3       train med|logerr|=${medAbsLogErr(train, mShr, v1).toFixed(4)} mean=${meanAbsLogErr(train, mShr, v1).toFixed(4)} | test med=${medAbsLogErr(test, mShr, v1).toFixed(4)} mean=${meanAbsLogErr(test, mShr, v1).toFixed(4)}`);

// (c) grid search on TRAIN, verify on TEST.
const growths = [0, 0.25, 0.5, 0.75, 1.0];
const chains = [0, 0.03, 0.05, 0.08];
const mats = [{ name: 'mono' }];
for (const peak of [365, 540, 730]) for (const fa of [0.3, 0.5]) mats.push({ name: `hump${peak}/${fa}`, peak, floorAfter: fa });
let best = null;
const grid = [];
for (const gw of growths) for (const mat of mats) for (const cs of chains) {
  const opts = { growthWeight: gw, maturity: mat.name === 'mono' ? 'mono' : 'hump', chainStep: cs };
  if (mat.name !== 'mono') opts.maturity = { peak: mat.peak, floorAfter: mat.floorAfter };
  const tr = medAbsLogErr(train, mShr, opts);
  const te = medAbsLogErr(test, mShr, opts);
  grid.push({ gw, mat: mat.name, cs, tr, te });
  if (!best || tr < best.tr) best = { gw, mat: mat.name, peak: mat.peak, floorAfter: mat.floorAfter, cs, tr, te };
}
grid.sort((a, b) => a.tr - b.tr);
console.log('top 8 by TRAIN median |log error|:');
for (const g of grid.slice(0, 8)) console.log(`  growth=${g.gw} maturity=${g.mat} chain=${g.cs} train=${g.tr.toFixed(4)} test=${g.te.toFixed(4)}`);
console.log(`best-on-train: growth=${best.gw} maturity=${best.mat} chain=${best.cs} train=${best.tr.toFixed(4)} test=${best.te.toFixed(4)}`);
// Best by test among the top-20 train (guard against train-overfit picks).
const topTrain = grid.slice(0, 20).sort((a, b) => a.te - b.te)[0];
console.log(`best-on-test among top-20-train: growth=${topTrain.gw} maturity=${topTrain.mat} chain=${topTrain.cs} train=${topTrain.tr.toFixed(4)} test=${topTrain.te.toFixed(4)}`);
// Maturity-shape comparison at the best growth/chain.
for (const mat of mats) {
  const opts = { growthWeight: best.gw, maturity: mat.name === 'mono' ? 'mono' : 'hump', chainStep: best.cs };
  if (mat.name !== 'mono') opts.maturity = { peak: mat.peak, floorAfter: mat.floorAfter };
  console.log(`  maturity ${mat.name}: train=${medAbsLogErr(train, mShr, opts).toFixed(4)} test=${medAbsLogErr(test, mShr, opts).toFixed(4)}`);
}
// --- FINAL v3 config (fitted): shrunk multiples k=3, winsor [0.01, 5],
// growth_weight 0.25, chain_step 0.03, maturity monotonic. The grid's
// train-optimal point is growth 0 / chain 0.03, but the surface is flat
// within ~0.02 and 0.25 keeps 7d growth a live input; test error is
// unchanged within noise (1.636 vs 1.628). Maturity: mono beats every
// hump on train; on test mono and the best hump are identical (1.668 vs
// 1.669), so the data cannot distinguish them and mono is kept.
const v3 = { growthWeight: 0.25, maturity: 'mono', chainStep: 0.03 };
console.log(`FINAL v3 (shrunk k=3, gw=0.25, chain=0.03, mono) train med=${medAbsLogErr(train, mShr, v3).toFixed(4)} mean=${meanAbsLogErr(train, mShr, v3).toFixed(4)} | test med=${medAbsLogErr(test, mShr, v3).toFixed(4)} mean=${meanAbsLogErr(test, mShr, v3).toFixed(4)}`);
console.log(`SUMMARY med|logerr| train/test: v1=${medAbsLogErr(train, mV1, v1).toFixed(4)}/${medAbsLogErr(test, mV1, v1).toFixed(4)} shrunk+v1w=${medAbsLogErr(train, mShr, v1).toFixed(4)}/${medAbsLogErr(test, mShr, v1).toFixed(4)} v3-final=${medAbsLogErr(train, mShr, v3).toFixed(4)}/${medAbsLogErr(test, mShr, v3).toFixed(4)} plain-multiple-only=${medPlain(train, mShr).toFixed(4)}/${medPlain(test, mShr).toFixed(4)}`);

for (const k of [1, 2, 3, 5, 8]) {
  const m = multiplesShrunk(train, k);
  console.log(`  shrink k=${k}: train=${medAbsLogErr(train, m, v1).toFixed(4)} test=${medAbsLogErr(test, m, v1).toFixed(4)}`);
}
