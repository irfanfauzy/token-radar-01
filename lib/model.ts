// Token Radar model — radar-3-peer.
//
// Scores every pre-token protocol in a DefiLlama snapshot by the implied
// value its launch would carry, priced off the market caps of tokens that
// already trade. The pricing core is a peer multiple: for each category,
// the median market-cap-to-TVL ratio of its launched peers, shrunk toward
// the global median, then adjusted for recent growth, for how long the
// protocol has run without a token, and for how many chains it spans.
//
// Nothing here names a protocol. Every number comes from the snapshot:
// the model reads TVL, seven-day change, listing date, chains and the
// launched peers' market caps, and nothing else.

export interface SnapshotProtocol {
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
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelParams {
  name: string;
  /** Pseudo-peers pulling each category median toward the global one. */
  shrinkK: number;
  /** Individual ratios are clipped into this band before any median. */
  winsorLow: number;
  winsorHigh: number;
  /** Peer multiples are clipped into this band after shrinkage. */
  peerLow: number;
  peerHigh: number;
  /** Seven-day growth is clipped into this band (per cent) before use. */
  growthFloor: number;
  growthCap: number;
  /** Weight on clipped seven-day growth. */
  growthWeight: number;
  /** Maturity factor at age zero, and how much of it age can add. */
  maturityFloor: number;
  maturityRange: number;
  /** Age in days at which the maturity factor stops rising. */
  maturityDays: number;
  /** Age assumed when DefiLlama reports no listing date. */
  unknownAgeDays: number;
  /** Extra multiple per chain past the first, and its ceiling. */
  chainStep: number;
  chainCap: number;
}

export const MODEL: ModelParams = {
  name: "radar-3-peer",
  shrinkK: 3,
  winsorLow: 0.01,
  winsorHigh: 5,
  peerLow: 0.05,
  peerHigh: 1.5,
  growthFloor: -60,
  growthCap: 120,
  growthWeight: 0.25,
  maturityFloor: 0.6,
  maturityRange: 0.4,
  maturityDays: 1095,
  unknownAgeDays: 365,
  chainStep: 0.03,
  chainCap: 1.25,
};

/** Categories whose products are not launches waiting to happen. */
export const SET_ASIDE_CATEGORIES = new Set([
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
  "CEX",
]);

/** Exchange names a rankable protocol's name must not start with. */
const EXCHANGE_PREFIXES = [
  "Binance",
  "Coinbase",
  "Bybit",
  "Kraken",
  "Bitget",
  "OKX",
  "Bitfinex",
  "Gemini",
];

const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Whole days between the snapshot date and a listing date. */
export function ageInDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null) return null;
  const start = Date.parse(listedAt + "T00:00:00Z");
  const end = Date.parse(asOf + "T00:00:00Z");
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, Math.round((end - start) / 86400000));
}

/** Seven-day growth as the model sees it: missing reads as flat, then clipped. */
export function growthPct(change7d: number | null, params: ModelParams): number {
  const raw = change7d === null ? 0 : change7d;
  return clamp(raw, params.growthFloor, params.growthCap);
}

export function growthFactor(change7d: number | null, params: ModelParams): number {
  return 1 + (growthPct(change7d, params) / 100) * params.growthWeight;
}

/** Maturity rises steadily with age and never falls: older with no token, higher. */
export function maturityFactor(ageDays: number | null, params: ModelParams): number {
  const age = ageDays === null ? params.unknownAgeDays : ageDays;
  return (
    params.maturityFloor +
    (Math.min(Math.max(age, 0), params.maturityDays) / params.maturityDays) *
      params.maturityRange
  );
}

export function chainFactor(chainCount: number, params: ModelParams): number {
  return Math.min(
    1 + params.chainStep * Math.max(0, chainCount - 1),
    params.chainCap,
  );
}

/** The implied value of a launch, in whole dollars, never below a dollar. */
export function impliedValue(
  tvlUsd: number,
  peerMultiple: number,
  change7d: number | null,
  ageDays: number | null,
  chainCount: number,
  params: ModelParams,
): number {
  const value =
    tvlUsd *
    peerMultiple *
    growthFactor(change7d, params) *
    maturityFactor(ageDays, params) *
    chainFactor(chainCount, params);
  return Math.max(1, Math.round(value));
}

export interface PeerTable {
  /** Median winsorized ratio across every launched peer. */
  globalMultiple: number;
  /** Per-category peer counts and shrunk multiples. */
  byCategory: Map<string, { count: number; multiple: number }>;
  /** Distinct categories that carry at least one launched peer. */
  categories: string[];
}

/** Fit peer multiples on launched protocols only (market cap above zero). */
export function fitPeers(
  protocols: SnapshotProtocol[],
  params: ModelParams,
): PeerTable {
  const launched = protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0,
  );
  const ratiosByCategory = new Map<string, number[]>();
  const allRatios: number[] = [];
  for (const p of launched) {
    if (p.category === null) continue;
    const ratio = clamp(
      (p.mcap_usd as number) / p.tvl_usd,
      params.winsorLow,
      params.winsorHigh,
    );
    allRatios.push(ratio);
    const bucket = ratiosByCategory.get(p.category);
    if (bucket) bucket.push(ratio);
    else ratiosByCategory.set(p.category, [ratio]);
  }
  const globalMultiple = median(allRatios);
  const byCategory = new Map<string, { count: number; multiple: number }>();
  for (const [category, ratios] of [...ratiosByCategory.entries()].sort()) {
    const own = median(ratios);
    const shrunk =
      (ratios.length * own + params.shrinkK * globalMultiple) /
      (ratios.length + params.shrinkK);
    byCategory.set(category, {
      count: ratios.length,
      multiple: clamp(shrunk, params.peerLow, params.peerHigh),
    });
  }
  return {
    globalMultiple,
    byCategory,
    categories: [...ratiosByCategory.keys()].sort(),
  };
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function peerMultipleFor(
  category: string | null,
  peers: PeerTable,
): { multiple: number; count: number } {
  if (category === null) return { multiple: peers.globalMultiple, count: 0 };
  const entry = peers.byCategory.get(category);
  if (!entry) return { multiple: peers.globalMultiple, count: 0 };
  return { multiple: entry.multiple, count: entry.count };
}

/** A protocol is rankable when it records no token and is not a wrapped,
 *  staked, bridged or exchange product of a token that already trades. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (p.mcap_usd !== null) return false;
  if (p.symbol !== null || p.gecko_id !== null) return false;
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  for (const prefix of EXCHANGE_PREFIXES) {
    if (p.name.startsWith(prefix)) return false;
  }
  return true;
}

/** Why a pre-token protocol is set aside instead of ranked. */
export function setAsideReason(p: SnapshotProtocol): string {
  if (p.symbol !== null || p.gecko_id !== null) return "records-a-token";
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) {
    return "bridged-staked-exchange";
  }
  if (VERSION_SUFFIX.test(p.name)) return "versioned-product";
  if (WRAPPED_WORD.test(p.name)) return "wrapped-or-staked";
  for (const prefix of EXCHANGE_PREFIXES) {
    if (p.name.startsWith(prefix)) return "exchange-product";
  }
  return "set-aside";
}

export interface ModelDetail {
  peerMultiple: number;
  peerCount: number;
  growthPct: number;
  growthMultiplier: number;
  maturityMultiplier: number;
  chainMultiplier: number;
  ageDays: number | null;
}

export function modelDetail(
  p: SnapshotProtocol,
  peers: PeerTable,
  asOf: string,
  params: ModelParams,
): ModelDetail {
  const age = ageInDays(p.listed_at, asOf);
  const peer = peerMultipleFor(p.category, peers);
  return {
    peerMultiple: peer.multiple,
    peerCount: peer.count,
    growthPct: growthPct(p.change_7d, params),
    growthMultiplier: round4(growthFactor(p.change_7d, params)),
    maturityMultiplier: round4(maturityFactor(age, params)),
    chainMultiplier: round4(chainFactor(p.chains.length, params)),
    ageDays: age,
  };
}

/* ------------------------------------------------------------------ */
/* Farm plans                                                          */
/*                                                                     */
/* Seven steps per ranked protocol. The wallet setup and the scam      */
/* check are the same for everyone; the two working steps follow the   */
/* protocol's category, the rhythm follows its category and its age,   */
/* and the hold and the log name the protocol's own figures. Every     */
/* step ends with one compact line naming what it costs and how long   */
/* it takes.                                                           */
/* ------------------------------------------------------------------ */

/** Working capital for a farm: $50 below the $50M TVL line, $100 at it. */
export function capitalFor(tvlUsd: number): number {
  return tvlUsd < 50_000_000 ? 50 : 100;
}

export function ageBand(ageDays: number | null): string {
  const age = ageDays === null ? MODEL.unknownAgeDays : ageDays;
  if (age < 180) return "under six months old";
  if (age < 730) return "between six months and two years old";
  return "over two years old";
}

export function tvlBand(tvlUsd: number): string {
  if (tvlUsd < 10_000_000) return "under $10M of TVL";
  if (tvlUsd < 50_000_000) return "between $10M and $50M of TVL";
  if (tvlUsd < 250_000_000) return "between $50M and $250M of TVL";
  return "over $250M of TVL";
}

/** How long to leave the position alone, in whole months, by age. */
export function holdMonths(ageDays: number | null): number {
  const age = ageDays === null ? MODEL.unknownAgeDays : ageDays;
  if (age < 180) return 3;
  if (age < 730) return 6;
  return 12;
}

export function money(n: number): string {
  return "$" + Math.round(n).toLocaleString("en-US");
}

interface Playbook {
  /** The first working step: what the capital actually does. */
  first: string;
  /** The second working step: a different touch on the same protocol. */
  second: string;
  /** What the weekly return visit checks. */
  revisit: string;
}

/**
 * One playbook per category the board ranks. The wording is deliberately
 * plain: what to do, with what, and where the money sits afterwards.
 * Categories outside this list fall back to the generic entry at the end.
 */
const PLAYBOOKS: Record<string, Playbook> = {
  "Risk Curators": {
    first: "place the capital in one of its curated vaults and keep the vault shares for the whole hold",
    second: "open a second, smaller position in a vault run by a different curator, so the farm does not rest on one manager",
    revisit: "compare the two vaults and note which curator is earning",
  },
  Lending: {
    first: "supply the capital to its lending market and leave it earning while the position is open",
    second: "borrow a small amount against the supply, then repay it, so the account shows both sides of the market",
    revisit: "check the supply rate and whether the market is still paying",
  },
  Dexs: {
    first: "add the capital to one of its liquidity pools as a paired deposit and keep the LP tokens",
    second: "run a small swap through the same pool, so the wallet has traded as well as provided liquidity",
    revisit: "check the pool's fees and whether the pair is still balanced",
  },
  Yield: {
    first: "deposit the capital in its yield strategy and leave it compounding for the whole hold",
    second: "claim whatever the strategy has paid out and put the claim straight back in",
    revisit: "check the strategy's yield and whether it is still live",
  },
  "Yield Aggregator": {
    first: "deposit the capital in the aggregator's vault and let it route across its strategies",
    second: "move a slice of the deposit into a second strategy the aggregator offers",
    revisit: "compare the strategies the aggregator is routing to",
  },
  RWA: {
    first: "buy into its tokenised asset offering with the capital and hold the receipt tokens",
    second: "check the offering's backing documents and keep a copy of the receipt with the wallet records",
    revisit: "check the underlying asset and whether new offerings have opened",
  },
  "Prediction Market": {
    first: "provide liquidity to one of its open markets with the capital, or take a small position on an outcome",
    second: "trade a second market on the opposite side of the book, so the wallet has touched two markets",
    revisit: "look at which markets are still open and where the volume sits",
  },
  Derivatives: {
    first: "open a small hedged position on its derivatives market and keep the margin posted",
    second: "close the position and open a fresh one at the new price, so the account stays active",
    revisit: "check funding and whether the market is still liquid",
  },
  "Basis Trading": {
    first: "deposit the capital in its basis strategy and leave it running through the funding cycle",
    second: "check the funding rate the strategy is capturing and note it in the log",
    revisit: "check the funding rate and whether the basis is still paying",
  },
  CDP: {
    first: "lock collateral in its vault, mint a modest amount of its stablecoin, and keep the position safely collateralised",
    second: "repay part of the minted debt, then mint it back, so the vault shows real use",
    revisit: "check the collateral ratio and the stability fee",
  },
  "CDP Manager": {
    first: "deposit collateral through the manager and open a managed vault position",
    second: "adjust the vault's collateral ratio once, then leave the new setting alone",
    revisit: "check the managed vault's ratio and fees",
  },
  CeDeFi: {
    first: "deposit the capital in its CeDeFi vault and keep the receipt token in the farm wallet",
    second: "check the vault's custodian note and confirm the deposit is showing on the dashboard",
    revisit: "check the vault's reported yield and its custodian statement",
  },
  Chain: {
    first: "bridge the capital onto the chain and use it in one of the chain's flagship apps",
    second: "try a second app on the same chain, so the wallet's history is not a single transaction",
    revisit: "look for a new app or upgrade on the chain worth touching",
  },
  "Collateral Markets": {
    first: "supply the capital as collateral in its market and leave it posted",
    second: "borrow a small amount against the posted collateral and repay it within the week",
    revisit: "check the collateral factors and whether the market is still open",
  },
  "Cross Chain Bridge": {
    first: "bridge the capital to a second chain through the protocol and keep the receipt",
    second: "bridge a smaller amount back, or onward to a third chain, so the wallet has used the route twice",
    revisit: "check the bridge's fees and whether the route is still fast",
  },
  "Crypto Card Issuer": {
    first: "order the card, top it up with the capital, and keep it as the wallet's spending card",
    second: "spend a small amount on the card, then top it back up",
    revisit: "check the card's rewards and whether the top-up is still showing",
  },
  "Decentralized BTC": {
    first: "mint the protocol's decentralised BTC form with the capital and hold it",
    second: "supply the minted BTC to one of its pools or vaults",
    revisit: "check the peg and whether the mint window is still open",
  },
  "Dual-Token Stablecoin": {
    first: "mint its stablecoin with the capital as collateral and keep the position over-collateralised",
    second: "stake a little of the protocol's second token, if the dashboard offers it, to show both halves",
    revisit: "check the stablecoin's peg and the second token's rate",
  },
  Farm: {
    first: "stake the capital as LP tokens in its farm and keep the stake for the whole hold",
    second: "harvest the farm's rewards once and stake the harvest again",
    revisit: "check the farm's emission rate and whether the pool is still boosted",
  },
  "Governance Incentives": {
    first: "lock the capital where the protocol pays governance incentives and keep it locked",
    second: "vote on one live proposal with the locked position",
    revisit: "check for new proposals and whether incentives are still flowing",
  },
  Indexes: {
    first: "buy the capital's worth of its index token and hold it through the next rebalance",
    second: "read the index's next rebalance note and note which assets it adds or drops",
    revisit: "check the index's composition after each rebalance",
  },
  Insurance: {
    first: "buy cover for the capital's position and keep the policy for the whole hold",
    second: "provide a small amount of capital to its cover pool, if the dashboard allows it",
    revisit: "check the cover pool's capacity and whether claims have been paid",
  },
  "Interest Rate Derivatives": {
    first: "take a small fixed-rate position with the capital and hold it to its term",
    second: "open a matching floating-rate leg so the wallet shows both sides of the rate market",
    revisit: "check the fixed rate on offer and whether the curve has moved",
  },
  "Leveraged Farming": {
    first: "open a modest leveraged farm position with the capital and keep the leverage low",
    second: "trim the leverage back a notch once the position is running, then leave it alone",
    revisit: "check the position's health factor and the borrow rate",
  },
  "Liquidity Manager": {
    first: "deposit the capital in its managed liquidity vault and let it set the range",
    second: "move a slice into a second range the manager offers, so the deposit is not on one band",
    revisit: "check whether the manager has moved the range and what it earned",
  },
  "OTC Marketplace": {
    first: "place a small OTC order through its marketplace and settle it in full",
    second: "place a second, smaller order on the other side of the book",
    revisit: "check the marketplace's open orders and whether settlement is still smooth",
  },
  "Onchain Capital Allocator": {
    first: "allocate the capital to one of its onchain strategies and keep the allocation for the whole hold",
    second: "allocate a smaller slice to a second strategy run by a different manager",
    revisit: "compare the two allocations and note which manager is ahead",
  },
  Payments: {
    first: "send a payment through the protocol with the capital and keep the receipt",
    second: "set up a small recurring payment through the same rails",
    revisit: "check that the recurring payment is still running and the fees are unchanged",
  },
  Restaking: {
    first: "restake the capital through the protocol and delegate it to one operator",
    second: "delegate a smaller amount to a second operator, so the stake is not on one party",
    revisit: "check the operators' performance and whether rewards are accruing",
  },
  "Stablecoin Wrapper": {
    first: "wrap the capital's worth of the underlying stablecoin and hold the wrapped token",
    second: "supply the wrapped token to a pool or vault that accepts it",
    revisit: "check the wrapper's backing and whether the peg still holds",
  },
  "Staking Pool": {
    first: "stake the capital in its pool and keep the stake for the whole hold",
    second: "add a smaller stake to a second pool the protocol runs",
    revisit: "check the pool's rate and whether withdrawals are still working",
  },
  "Uncollateralized Lending": {
    first: "open a small credit line with the protocol and draw only part of it",
    second: "repay the draw in full, then draw a smaller amount again",
    revisit: "check the credit terms and whether the line is still open",
  },
  "Anchor BTC": {
    first: "mint the protocol's anchored BTC with the capital and hold it in the farm wallet",
    second: "supply the anchored BTC to a pool that accepts it as collateral",
    revisit: "check the anchor's backing and whether minting is still open",
  },
};

const GENERIC_PLAYBOOK: Playbook = {
  first: "deposit the capital in the protocol's main product and keep the position open for the whole hold",
  second: "use a second feature of the same protocol with a smaller amount, so the wallet shows more than one touch",
  revisit: "check the protocol's dashboard and note any change in TVL or rewards",
};

function playbookFor(category: string | null): Playbook {
  if (category === null) return GENERIC_PLAYBOOK;
  return PLAYBOOKS[category] ?? GENERIC_PLAYBOOK;
}

/** Young protocols get touched twice a week; older ones once a week. */
export function visitCadence(ageDays: number | null): string {
  const age = ageDays === null ? MODEL.unknownAgeDays : ageDays;
  return age < 180 ? "twice a week" : "once a week";
}

function closingLine(hold: number, capital: number): string {
  if (hold >= 12 && capital >= 100) {
    return "Review the position every three months; if the protocol's TVL has halved or its growth has turned negative for two reviews in a row, close the position and write down why.";
  }
  if (hold >= 12) {
    return "Review the position every three months and keep the log current; a year-long hold only counts if the record shows it was watched.";
  }
  if (hold >= 6 && capital >= 100) {
    return "Review the position every two months; with the larger stake, close it early if the protocol's TVL falls by a third from where it started.";
  }
  if (hold >= 6) {
    return "Review the position every two months and note any change in TVL or growth; close it early only if the protocol stops publishing figures.";
  }
  if (capital >= 100) {
    return "Check the position every month; the short hold and the larger stake mean a quick exit if the protocol's growth turns sharply negative.";
  }
  return "Check the position every month and keep the log to one line per visit; at the end of the hold, close the position and record what it returned.";
}

export interface FarmSubject {
  name: string;
  category: string | null;
  chains: string[];
  tvlUsd: number;
  ageDays: number | null;
  impliedUsd: number;
}

/** Build the seven-step farm plan for one ranked protocol. */
export function buildFarmPlan(subject: FarmSubject): string[] {
  const capital = capitalFor(subject.tvlUsd);
  const chain = subject.chains.length > 0 ? subject.chains[0] : "Ethereum";
  const gas = chain === "Ethereum" ? "about $5 of gas" : "about $2 of gas";
  const book = playbookFor(subject.category);
  const hold = holdMonths(subject.ageDays);
  const cadence = visitCadence(subject.ageDays);
  const capitalText = money(capital);
  const steps: string[] = [];

  steps.push(
    `Set up a wallet that has never touched ${subject.name}, fund it with ${gas} for the first transaction on ${chain}, and keep its recovery phrase offline.` +
      `\nCost: ${gas} for the first transaction on ${chain}. Time: 5 minutes.`,
  );
  steps.push(
    `Before connecting, check the protocol's name and address against its official listing, never follow a link from a reply or a direct message, and never sign a transaction you cannot read.` +
      `\nCost: $0. Time: 5 minutes.`,
  );
  steps.push(
    `With ${capitalText} from the farm wallet, ${book.first}.` +
      `\nCost: ${capitalText} of capital and about $4 of gas. Time: 15 minutes to set up.`,
  );
  steps.push(
    `Then ${book.second}.` +
      `\nCost: about $1 of gas. Time: 10 minutes.`,
  );
  steps.push(
    `Come back ${cadence} and ${book.revisit}; write one line in the log each visit, with the date and the protocol's TVL.` +
      `\nCost: $0. Time: 5 minutes per visit.`,
  );
  steps.push(
    `Leave the position untouched for ${hold} ${hold === 1 ? "month" : "months"}: ${subject.name} is ${ageBand(subject.ageDays)}, holds ${tvlBand(subject.tvlUsd)}, and the model prices its launch at ${money(subject.impliedUsd)}.` +
      `\nCost: $0 while holding. Time: ${hold} ${hold === 1 ? "month" : "months"}.`,
  );
  steps.push(
    `Keep a log that names the ${hold}-month hold and the ${capitalText} put in, and record each visit against it. ${closingLine(hold, capital)}` +
      `\nCost: $0. Time: 5 minutes per review.`,
  );
  return steps;
}
