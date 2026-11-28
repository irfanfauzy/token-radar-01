// Token Radar — main program.
//
// Reads the sealed snapshot, scores every rankable pre-token protocol
// with the radar-3-peer model, and writes the board, the dashboard data,
// the dashboard and screenshot copies, and the dossier into the output
// directory named by MAKEFUN_OUTPUT_DIR.
//
//   MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
//
// Node 22 standard library only. The run is deterministic: two runs
// into different directories write byte-identical output.

import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildDossier } from "./vendor/makefun-board.ts";
import {
  MODEL,
  ageInDays,
  fitPeers,
  peerMultipleFor,
  impliedValue,
  isRankable,
  setAsideReason,
  modelDetail,
  buildFarmPlan,
  money,
  type Snapshot,
  type SnapshotProtocol,
} from "./lib/model.ts";

const TEXT_MAX_BYTES = 65536;

interface BoardRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: string;
  age_days: number | null;
  rank: number;
  implied_value_usd: number;
  model: {
    peer_multiple: number;
    peer_count: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

function parseArgs(argv: string[]): { input: string } {
  let input = "";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--input" && i + 1 < argv.length) input = argv[i + 1];
  }
  if (input === "") {
    throw new Error("usage: node main.ts --input <snapshot.json>");
  }
  return { input };
}

function scoreBoard(snapshot: Snapshot): {
  rows: BoardRow[];
  live: SnapshotProtocol[];
  setAside: { protocol: SnapshotProtocol; reason: string }[];
} {
  const peers = fitPeers(snapshot.protocols, MODEL);
  const watchlist = new Set(snapshot.watchlist);
  const ranked: BoardRow[] = [];
  const live: SnapshotProtocol[] = [];
  const setAside: { protocol: SnapshotProtocol; reason: string }[] = [];

  for (const p of snapshot.protocols) {
    if (p.mcap_usd !== null) {
      live.push(p);
      continue;
    }
    if (!isRankable(p)) {
      setAside.push({ protocol: p, reason: setAsideReason(p) });
      continue;
    }
    const detail = modelDetail(p, peers, snapshot.as_of, MODEL);
    const peer = peerMultipleFor(p.category, peers);
    const implied = impliedValue(
      p.tvl_usd,
      peer.multiple,
      p.change_7d,
      detail.ageDays,
      p.chains.length,
      MODEL,
    );
    ranked.push({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: [...p.chains],
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id,
      symbol: p.symbol,
      token_status: "pre-token",
      age_days: detail.ageDays,
      rank: 0,
      implied_value_usd: implied,
      model: {
        peer_multiple: detail.peerMultiple,
        peer_count: detail.peerCount,
        growth_pct: detail.growthPct,
        growth_multiplier: detail.growthMultiplier,
        maturity_multiplier: detail.maturityMultiplier,
        chain_multiplier: detail.chainMultiplier,
        age_days: detail.ageDays,
      },
      farm_steps: buildFarmPlan({
        name: p.name,
        category: p.category,
        chains: p.chains,
        tvlUsd: p.tvl_usd,
        ageDays: detail.ageDays,
        impliedUsd: implied,
      }),
    });
  }

  ranked.sort((a, b) => {
    if (b.implied_value_usd !== a.implied_value_usd) {
      return b.implied_value_usd - a.implied_value_usd;
    }
    return a.slug < b.slug ? -1 : 1;
  });
  ranked.forEach((row, index) => {
    row.rank = index + 1;
  });

  // The watchlist is the floor: every one of its protocols must be ranked.
  const rankedSlugs = new Set(ranked.map((r) => r.slug));
  for (const slug of watchlist) {
    if (!rankedSlugs.has(slug)) {
      throw new Error(`watchlist protocol not ranked: ${slug}`);
    }
  }

  live.sort((a, b) => {
    const ma = a.mcap_usd ?? 0;
    const mb = b.mcap_usd ?? 0;
    if (mb !== ma) return mb - ma;
    return a.slug < b.slug ? -1 : 1;
  });
  setAside.sort((a, b) =>
    a.protocol.slug < b.protocol.slug ? -1 : 1,
  );
  return { rows: ranked, live, setAside };
}

/* ------------------------------------------------------------------ */
/* Dashboard data                                                      */
/* ------------------------------------------------------------------ */

/** Out-of-sample validation, median |log error|, from tools/validate.mjs.
 *  The plain multiple-only model scores best on the test split; the
 *  adjustment factors are kept small as priors, not as predictors. */
const VALIDATION = [
  { label: "v1 approach", train: 1.257, test: 1.817 },
  { label: "Shrunk multiples, v1 weights", train: 1.144, test: 1.662 },
  { label: "Final (shrunk, growth 0.25, chain 0.03)", train: 1.133, test: 1.636 },
  { label: "Plain TVL x shrunk multiple", train: 1.114, test: 1.543 },
];

function buildDataJs(
  snapshot: Snapshot,
  board: ReturnType<typeof scoreBoard>,
  peers: ReturnType<typeof fitPeers>,
): string {
  const payload = {
    asOf: snapshot.as_of,
    watchlist: [...snapshot.watchlist],
    model: {
      name: MODEL.name,
      growth_cap: MODEL.growthCap,
      growth_floor: MODEL.growthFloor,
      growth_weight: MODEL.growthWeight,
      unknown_age_days: MODEL.unknownAgeDays,
      maturity_floor: MODEL.maturityFloor,
      maturity_days: MODEL.maturityDays,
      maturity_range: MODEL.maturityRange,
      chain_step: MODEL.chainStep,
      chain_cap: MODEL.chainCap,
      global_multiple: peers.globalMultiple,
    },
    stats: {
      watchlist_total: snapshot.watchlist.length,
      watchlist_covered: board.rows.filter((r) =>
        snapshot.watchlist.includes(r.slug),
      ).length,
      ranked: board.rows.length,
      set_aside: board.setAside.length,
      live: board.live.length,
      peer_categories: peers.categories.length,
    },
    validation: VALIDATION,
    peers: [...peers.byCategory.entries()]
      .map(([category, entry]) => ({
        category,
        count: entry.count,
        multiple: entry.multiple,
      }))
      .sort((a, b) => b.multiple - a.multiple),
    rows: board.rows.map((r) => ({
      ...r,
      peer_multiple: r.model.peer_multiple,
    })),
    live: board.live.map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: [...p.chains],
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      age_days: ageInDays(p.listed_at, snapshot.as_of),
      symbol: p.symbol,
      ratio:
        p.mcap_usd !== null && p.mcap_usd > 0
          ? p.mcap_usd / p.tvl_usd
          : null,
    })),
    setAside: board.setAside.map(({ protocol: p, reason }) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: [...p.chains],
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      age_days: ageInDays(p.listed_at, snapshot.as_of),
      symbol: p.symbol,
      reason,
    })),
  };
  return "window.RADAR = " + JSON.stringify(payload, null, 2) + ";\n";
}

function main(): void {
  const { input } = parseArgs(process.argv.slice(2));
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "out";
  const root = resolve(new URL(".", import.meta.url).pathname);

  const snapshot = JSON.parse(
    readFileSync(resolve(input), "utf-8"),
  ) as Snapshot;
  const peers = fitPeers(snapshot.protocols, MODEL);
  const board = scoreBoard(snapshot);

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "dashboard"), { recursive: true });
  mkdirSync(join(outDir, "screenshots"), { recursive: true });

  writeFileSync(
    join(outDir, "board.json"),
    JSON.stringify({ rows: board.rows }, null, 2) + "\n",
    "utf-8",
  );
  writeFileSync(
    join(outDir, "data.js"),
    buildDataJs(snapshot, board, peers),
    "utf-8",
  );

  cpSync(join(root, "dashboard"), join(outDir, "dashboard"), {
    recursive: true,
  });
  cpSync(join(root, "screenshots"), join(outDir, "screenshots"), {
    recursive: true,
  });

  const dossier = buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES });
  writeFileSync(join(outDir, "dossier.json"), dossier);

  const top = board.rows[0];
  console.log(
    `Token Radar: ${board.rows.length} ranked rows, ` +
      `${board.setAside.length} set aside, ${board.live.length} live-token, ` +
      `top ${top.slug} at ${money(top.implied_value_usd)}.`,
  );
}

main();
