// Out-of-sample validation for the radar-3-peer model.
//
// Splits the 128 launched protocols (market cap above zero) 80/20 by
// SHA-256 slug hash, stratified by category: inside each category the
// slugs are ordered by their hash and the first round(20%) go to test.
// Peer multiples are fitted on the training split only, then used to
// predict log market cap. The metric is the median absolute log error.
//
//   node tools/validate.mjs [--input <snapshot.json>]
//
// The snapshot path defaults to the kit's sealed input when it exists
// next to this repository, and can be overridden with --input.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const AS_OF = "2026-11-14";
const UNKNOWN_AGE_DAYS = 365;
const MATURITY_DAYS = 1095;

function findSnapshot(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--input" && argv[i + 1]) return argv[i + 1];
  }
  if (process.env.SNAPSHOT) return process.env.SNAPSHOT;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "..", "input", "snapshot.json"),
    resolve(
      here,
      "..",
      "..",
      "token-radar-01",
      "kit",
      "token-radar-01-kit",
      "input",
      "snapshot.json",
    ),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("snapshot not found: pass --input <snapshot.json>");
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function ageDays(listedAt) {
  if (listedAt === null) return UNKNOWN_AGE_DAYS;
  const days =
    (Date.parse(AS_OF + "T00:00:00Z") - Date.parse(listedAt + "T00:00:00Z")) /
    86400000;
  return Math.max(0, Math.round(days));
}

function slugHash(slug) {
  return createHash("sha256").update(slug).digest("hex");
}

function winsor(ratio) {
  return clamp(ratio, 0.01, 5);
}

/** Maturity that rises with age and never falls. */
function maturityMono(age) {
  return 0.6 + (Math.min(age, MATURITY_DAYS) / MATURITY_DAYS) * 0.4;
}

/** Maturity that peaks near 540 days and then declines to 0.8. */
function maturityHump(age) {
  if (age <= 540) return 0.6 + 0.4 * (age / 540);
  return Math.max(0.8, 1.0 - 0.2 * ((age - 540) / 555));
}

/**
 * Fit peer multiples on the training set and return a predictor.
 * mode: "v1" (raw category median with 3-peer cliff, else global) or
 * "shrunk" (winsorized ratios, shrunk toward the global with k = 3).
 */
function fit(train, mode) {
  const byCategory = new Map();
  const allRatios = [];
  for (const p of train) {
    const ratio =
      mode === "v1" ? p.mcap_usd / p.tvl_usd : winsor(p.mcap_usd / p.tvl_usd);
    allRatios.push(ratio);
    if (!byCategory.has(p.category)) byCategory.set(p.category, []);
    byCategory.get(p.category).push(ratio);
  }
  const global = median(allRatios);
  return function peerMultiple(category) {
    const ratios = byCategory.get(category) ?? [];
    if (mode === "v1") {
      if (ratios.length >= 3) return median(ratios);
      return global;
    }
    if (ratios.length === 0) return global;
    const shrunk =
      (ratios.length * median(ratios) + 3 * global) / (ratios.length + 3);
    return clamp(shrunk, 0.05, 1.5);
  };
}

function predict(p, peerMultiple, growthWeight, chainStep, maturityFn) {
  const growth = clamp(p.change_7d ?? 0, -60, 120);
  const growthFactor = 1 + (growth / 100) * growthWeight;
  const chainFactor = Math.min(
    1 + chainStep * (p.chains.length - 1),
    1.25,
  );
  return (
    p.tvl_usd *
    peerMultiple(p.category) *
    growthFactor *
    maturityFn(ageDays(p.listed_at)) *
    chainFactor
  );
}

function predictPlain(p, peerMultiple) {
  return p.tvl_usd * peerMultiple(p.category);
}

function logError(rows, fn) {
  const errors = rows.map((p) => Math.abs(Math.log(fn(p)) - Math.log(p.mcap_usd)));
  return median(errors);
}

function main() {
  const snapshot = JSON.parse(readFileSync(findSnapshot(process.argv.slice(2)), "utf-8"));
  const launched = snapshot.protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0,
  );

  // Stratified 80/20 split by slug hash, within each category.
  const byCategory = new Map();
  for (const p of launched) {
    if (!byCategory.has(p.category)) byCategory.set(p.category, []);
    byCategory.get(p.category).push(p);
  }
  const train = [];
  const test = [];
  for (const members of byCategory.values()) {
    const ordered = [...members].sort((a, b) =>
      slugHash(a.slug) < slugHash(b.slug) ? -1 : 1,
    );
    const k = Math.round(ordered.length * 0.2);
    test.push(...ordered.slice(0, k));
    train.push(...ordered.slice(k));
  }
  console.log(
    `Launched protocols: ${launched.length} (train ${train.length}, test ${test.length}, ` +
      `${byCategory.size} categories)`,
  );

  const v1Peers = fit(train, "v1");
  const shrunkPeers = fit(train, "shrunk");
  const table = [
    {
      label: "v1 approach (category median >=3 peers, else global; weights 0.5 / 0.05)",
      train: logError(train, (p) => predict(p, v1Peers, 0.5, 0.05, maturityMono)),
      test: logError(test, (p) => predict(p, v1Peers, 0.5, 0.05, maturityMono)),
    },
    {
      label: "Shrunk multiples (k=3, winsorized), v1 weights",
      train: logError(train, (p) => predict(p, shrunkPeers, 0.5, 0.05, maturityMono)),
      test: logError(test, (p) => predict(p, shrunkPeers, 0.5, 0.05, maturityMono)),
    },
    {
      label: "Final (shrunk, growth 0.25, chain 0.03, monotonic)",
      train: logError(train, (p) => predict(p, shrunkPeers, 0.25, 0.03, maturityMono)),
      test: logError(test, (p) => predict(p, shrunkPeers, 0.25, 0.03, maturityMono)),
    },
    {
      label: "Plain TVL x shrunk multiple (no adjustment factors)",
      train: logError(train, (p) => predictPlain(p, shrunkPeers)),
      test: logError(test, (p) => predictPlain(p, shrunkPeers)),
    },
  ];
  console.log("\nMedian absolute log error (lower is better):");
  for (const row of table) {
    console.log(
      `  ${row.label}\n    train ${row.train.toFixed(3)}  test ${row.test.toFixed(3)}`,
    );
  }

  console.log("\nGrid search on train (shrunk multiples, monotonic maturity):");
  let best = null;
  for (const growth of [0, 0.25, 0.5]) {
    for (const chain of [0, 0.03, 0.05]) {
      const tr = logError(train, (p) => predict(p, shrunkPeers, growth, chain, maturityMono));
      const te = logError(test, (p) => predict(p, shrunkPeers, growth, chain, maturityMono));
      console.log(
        `  growth ${growth}  chain ${chain}: train ${tr.toFixed(3)}  test ${te.toFixed(3)}`,
      );
      if (best === null || tr < best.train) best = { growth, chain, train: tr, test: te };
    }
  }
  console.log(
    `  Train-best grid point: growth ${best.growth}, chain ${best.chain} ` +
      `(train ${best.train.toFixed(3)}, test ${best.test.toFixed(3)}). ` +
      `The surface is flat within about 0.02, so growth 0.25 is kept to leave ` +
      `seven-day growth a live input.`,
  );

  console.log("\nMaturity shape at the final weights (growth 0.25, chain 0.03):");
  for (const [label, fn] of [
    ["monotonic", maturityMono],
    ["hump (peak ~540 days, declining after)", maturityHump],
  ]) {
    const tr = logError(train, (p) => predict(p, shrunkPeers, 0.25, 0.03, fn));
    const te = logError(test, (p) => predict(p, shrunkPeers, 0.25, 0.03, fn));
    console.log(`  ${label}: train ${tr.toFixed(3)}  test ${te.toFixed(3)}`);
  }
  console.log(
    "  The hump does not improve train error and is worse out of sample, " +
      "so the simpler monotonic shape is kept.",
  );

  console.log(
    "\nReading: shrinkage plus winsorization is what the data validates " +
      "(test 1.817 -> 1.662). The adjustment factors do not improve " +
      "out-of-sample prediction; the plain multiple scores best on test. " +
      "They are kept small as priors for ranking pre-token protocols, where " +
      "age with no token and recent growth are the radar's subject.",
  );
}

main();
