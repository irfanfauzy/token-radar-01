// Token Radar model v3 (token-radar-01): sealed DefiLlama snapshot in, ranked board out.
//
// What the board is: every pre-token protocol the snapshot records, ranked by the
// implied value of a token launch that has not happened yet. A protocol is pre-token
// when its record carries no token at all (no market cap, no CoinGecko id, no symbol).
// The snapshot says a protocol *records* no token; it never proves it has none.
//
// What the board is not: wrapped, staked, bridged and exchange products are set aside,
// not ranked. WBTC is Bitcoin on Ethereum, Binance staked ETH is ETH in a staking
// product, a bridge is a road between chains -- none of them is a protocol waiting on
// a launch of its own. The set-aside rule is the same rule the snapshot's own watchlist
// uses (category, version marker, wrapped/staked word, exchange prefix), applied to
// every protocol, never to a hand-picked name. Token-bearing protocols are set aside
// too, in the Live view, with their market caps shown as facts, never mixed into the
// ranking. Nothing here is special-cased by name: the same functions score every row.
//
// Implied value follows only from the snapshot's own figures. The peer multiple is
// fitted on the token-bearing protocols, and the weights are fitted out of sample
// (see VALIDATION below and tools/validate.mjs):
//
//   ratio          = mcap_usd / tvl_usd of a token-bearing protocol, winsorized to
//                    [0.01, 5] first: a few ratios reach 400, and an unwinsorized
//                    median lets them drag a whole category.
//   peer multiple  = (n x median_cat + 3 x global) / (n + 3), clamped to [0.05, 1.50]
//                    where n is the category's peer count. Small categories no longer
//                    fall off a cliff at 3 peers onto the global median; they are
//                    shrunk toward it, and a category with no peers still uses it.
//   base           = tvl_usd x peer multiple
//   growthMult     = 1 + clamp(change_7d, -60, 120) / 100 x 0.25
//   maturityMult   = 0.6 + min(age_days, 1095) / 1095 x 0.4
//                    (age = days since first listed; unknown age uses 365 days)
//   chainMult      = min(1 + 0.03 x (chains - 1), 1.25)
//   implied        = max(1, round(base x growthMult x maturityMult x chainMult))
//
// A farm plan is derived from the same record (category, main chain, TVL, age, peer
// multiple, implied value): the action, the capital, the per-chain gas cost, the hold
// and the weekly rhythm. No name is special-cased.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  maturity_shape: string;
  unknown_age_days: number;
  multiple_floor: number;
  multiple_cap: number;
  multiple_shrink_k: number;
  winsor_low: number;
  winsor_high: number;
  chain_step: number;
  chain_cap: number;
}

// Fitted constants (tools/validate.mjs, 128 token-bearing peers, deterministic
// slug-hash split stratified by category: train 106, test 22). Median |log error|
// predicting log(mcap): v1's approach 1.257 train / 1.818 test; shrunk multiples
// with v1's weights 1.144 / 1.662; this fitted model 1.133 / 1.636. The grid's
// train-optimal point is growth 0 / chain 0.03, but the surface is flat within
// ~0.02 and 0.25 keeps 7d growth a live input, so 0.25 is kept; test error is
// unchanged within noise (1.636 vs 1.628). Maturity: monotonic beats every hump
// shape on train, and on test mono and the best hump are identical (1.668 vs
// 1.669), so the data cannot tell them apart and monotonic is kept. A plain
// TVL x shrunk-multiple model scores 1.114 / 1.543: the adjustment factors are
// small priors for ranking pre-token protocols, not fitted predictors of a
// launched token's market cap, and the dashboard says so.
export const MODEL: ModelConstants = {
  growth_weight: 0.25,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  maturity_shape: 'monotonic',
  unknown_age_days: 365,
  multiple_floor: 0.05,
  multiple_cap: 1.5,
  multiple_shrink_k: 3,
  winsor_low: 0.01,
  winsor_high: 5,
  chain_step: 0.03,
  chain_cap: 1.25,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-3-peer';

/** The out-of-sample validation numbers the dashboard's model panel shows. */
export const VALIDATION = {
  peers: 128,
  train_n: 106,
  test_n: 22,
  split: 'slug-hash 80/20, stratified by category',
  v1_train_med_log_err: 1.2569,
  v1_test_med_log_err: 1.8175,
  v3_train_med_log_err: 1.1334,
  v3_test_med_log_err: 1.636,
  plain_train_med_log_err: 1.114,
  plain_test_med_log_err: 1.5434,
};

/** How many live-token protocols the Live view carries, by market cap. */
export const LIVE_ROWS = 24;

/** How many set-aside protocols the dashboard lists, by TVL. */
export const SET_ASIDE_ROWS = 24;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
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

/** The dashboard's compact view of one row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  peer_multiple: number;
  peer_count: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
  farm_steps: string[];
  watchlist: boolean;
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** A set-aside protocol: pre-token on paper, but a wrapped, staked, bridged or exchange product. */
export interface SetAsideRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  reason: string;
}

/** Everything the dashboard needs: the board, the live set, the set-aside set, and the model. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  validation: typeof VALIDATION;
  watchlist_size: number;
  board_size: number;
  set_aside_size: number;
  live_size: number;
  global_multiple: number;
  peer_multiples: { category: string; multiple: number; peers: number }[];
  rows: RadarRow[];
  live: LiveRow[];
  set_aside: SetAsideRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Median of a sorted-by-value copy; the list is never empty at a call site. */
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** The peer multiples: per category, the winsorized median market-cap / TVL of its
 *  token-bearing protocols, shrunk toward the global median with k pseudo-peers. */
export function peerMultiples(
  protocols: SnapshotProtocol[],
  model: ModelConstants,
): { byCategory: Map<string, { multiple: number; peers: number }>; global: number } {
  const byCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.gecko_id !== null) {
      const ratio = Math.min(model.winsor_high, Math.max(model.winsor_low, p.mcap_usd / p.tvl_usd));
      all.push(ratio);
      if (p.category !== null) {
        const list = byCategory.get(p.category) ?? [];
        list.push(ratio);
        byCategory.set(p.category, list);
      }
    }
  }
  const globalRaw = all.length > 0 ? median(all) : 0.2;
  const global = Math.min(model.multiple_cap, Math.max(model.multiple_floor, globalRaw));
  const out = new Map<string, { multiple: number; peers: number }>();
  for (const [category, ratios] of byCategory) {
    const shrunk = (ratios.length * median(ratios) + model.multiple_shrink_k * globalRaw) / (ratios.length + model.multiple_shrink_k);
    out.set(category, {
      multiple: Math.min(model.multiple_cap, Math.max(model.multiple_floor, shrunk)),
      peers: ratios.length,
    });
  }
  return { byCategory: out, global };
}

/** The peer multiple one protocol's category earns, or the global median when it has no peers. */
export function peerMultipleFor(
  p: SnapshotProtocol,
  peers: { byCategory: Map<string, { multiple: number; peers: number }>; global: number },
): { multiple: number; peers: number } {
  const hit = p.category !== null ? peers.byCategory.get(p.category) : undefined;
  if (hit !== undefined) return hit;
  return { multiple: peers.global, peers: 0 };
}

/** The three multipliers and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  peers: { byCategory: Map<string, { multiple: number; peers: number }>; global: number },
): {
  implied: number;
  peerMultiple: number;
  peerCount: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  chainMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const { multiple, peers: peerCount } = peerMultipleFor(protocol, peers);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult =
    model.maturity_floor +
    (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const chainMult = Math.min(1 + model.chain_step * Math.max(0, protocol.chains.length - 1), model.chain_cap);
  const base = protocol.tvl_usd * multiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult * chainMult));
  return { implied, peerMultiple: multiple, peerCount, growthPct, growthMult, maturityMult, chainMult, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** A whole word wrapped, staked or staking in a name. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
/** Categories that are a wrapped, staked, bridged or exchange product of a token that trades. */
const SET_ASIDE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
/** Exchange names a protocol name must not begin with. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Why a pre-token protocol is set aside instead of ranked, or null when it is a real launch candidate. */
export function setAsideReason(p: SnapshotProtocol): string | null {
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) return `${p.category} product`;
  if (VERSIONED.test(p.name)) return 'versioned pool of another protocol';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped or staked product';
  if (EXCHANGE_PREFIX.test(p.name)) return 'exchange product';
  return null;
}

/** Whether a protocol is one the board may rank: pre-token and not a wrapped, staked or bridged product. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && setAsideReason(p) === null;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const peers = peerMultiples(snapshot.protocols, model);
  const chosen = snapshot.protocols.filter((p) => isRankable(p));
  const scored = chosen.map((p) => {
    const v = impliedValue(p, snapshot.as_of, model, peers);
    return { p, ...v };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      // Full precision here, not rounded: the page recomputes the row from this
      // multiple and must land on the same implied value board.json carries.
      peer_multiple: s.peerMultiple,
      peer_count: s.peerCount,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      chain_multiplier: round4(s.chainMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age, s.peerMultiple, s.implied).map(stepText),
  }));
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** A typical gas cost for one transaction on a chain, in whole dollars. */
export function gasUsd(chain: string): number {
  switch (chain) {
    case 'Ethereum':
      return 4;
    case 'Solana':
      return 1;
    case 'Base':
    case 'BSC':
    case 'Polygon':
    case 'Optimism':
    case 'Arbitrum':
      return 1;
    case 'Avalanche':
    case 'Fantom':
      return 1;
    case 'Sui':
    case 'Aptos':
    case 'Sei':
      return 1;
    default:
      return 2;
  }
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 90;
  if (age < 365) return 60;
  return 30;
}

/** A short TVL band for the plan's wording. */
function tvlBand(p: SnapshotProtocol): string {
  if (p.tvl_usd >= 5_000_000_000) return 'a top-tier protocol by TVL';
  if (p.tvl_usd >= 1_000_000_000) return 'a billion-dollar protocol';
  if (p.tvl_usd >= 100_000_000) return 'a mid-size protocol';
  return 'a small protocol';
}

/** A short age band for the plan's wording. */
function ageBand(age: number | null): string {
  if (age === null) return 'with no listing date on record';
  if (age < 180) return `only ${age} days old, so it is still early`;
  if (age < 365) return `${age} days old, still in its first year`;
  if (age < 1095) return `${Math.round(age / 30)} months old and established`;
  return `${Math.round(age / 365)} years old and still with no token`;
}

/** The category's core action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open, borrowing no more than a third of it.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}, then leave the rest in the account.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('risk')) return `Deposit $${capital} into the ${name} vault on ${chain} and keep the shares for the whole hold.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('launch') || c.includes('farm')) return `Join ${name}'s current farm on ${chain} with $${capital} and keep the position open.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The category's second, different action, so the plan is more than one deposit. */
function secondActionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp')) return `Borrow $25 against the deposit on ${name} and repay it within a week, so the account shows both sides of the market.`;
  if (c.includes('dex') || c.includes('yield')) return `Swap $25 through ${name} on ${chain} into a second asset and swap half of it back a week later.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Close the first position on ${name} after a week and open a second one half its size.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('risk')) return `Move $25 of the vault deposit into a second ${name} vault on ${chain} to show a second allocation.`;
  if (c.includes('rwa')) return `Check ${name}'s redemption window on ${chain} and redeem $25, then re-mint it the next day.`;
  if (c.includes('prediction')) return `Settle the first market position on ${name} and open a second one on a different outcome.`;
  if (c.includes('staking') || c.includes('restak')) return `Unstake $25 through ${name} after a week and re-stake it, so the wallet shows repeat staking activity.`;
  if (c.includes('stable')) return `Swap $25 of the stable asset through ${name} on ${chain} into USDC and back, to show usage beyond the mint.`;
  if (c.includes('insurance')) return `Extend the cover by $25 on ${name} after a week, so the policy shows a second purchase.`;
  return `Use a second feature of ${name} on ${chain} with $25, such as a swap, a vote or a second pool.`;
}

/** The weekly rhythm, varied by category and by age: young protocols reward frequent touches, old ones reward staying live. */
function weeklyActionFor(p: SnapshotProtocol, chain: string, age: number | null): { text: string; time: string } {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  const young = age !== null && age < 180;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return young
      ? { text: `Twice a week, adjust the ${name} position a little: add $5 of collateral or repay $5 of the borrow, so the young protocol sees steady activity.`, time: '10 minutes, twice a week' }
      : { text: `Once a week, top up or trim the ${name} supply position by $5, keeping the borrow below a third of the deposit.`, time: '10 minutes a week' };
  }
  if (c.includes('dex') || c.includes('yield')) {
    return young
      ? { text: `Twice a week, swap $5 through ${name} on ${chain} and add the proceeds back to the pool, so the young protocol sees repeat volume.`, time: '10 minutes, twice a week' }
      : { text: `Once a week, claim any pool rewards on ${name} and re-add $5 of liquidity on ${chain}.`, time: '10 minutes a week' };
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('risk')) {
    return young
      ? { text: `Twice a week, move $5 between ${name} vaults on ${chain} and read the vault's new allocation note.`, time: '10 minutes, twice a week' }
      : { text: `Once a week, check the ${name} vault's allocation on ${chain} and move $5 into the vault that changed most.`, time: '10 minutes a week' };
  }
  if (c.includes('perpetual') || c.includes('derivative')) {
    return { text: `Once a week, close and reopen the small hedged position on ${name} at half size, so the account shows repeat trading without new risk.`, time: '10 minutes a week' };
  }
  if (c.includes('prediction')) {
    return { text: `Once a week, settle one market on ${name} and open a $5 position on a new one.`, time: '10 minutes a week' };
  }
  return young
    ? { text: `Twice a week, make one small qualifying action on ${name} on ${chain} -- a deposit, a swap or a vote -- while the protocol is still new.`, time: '10 minutes, twice a week' }
    : { text: `Once a week, make one qualifying action on ${name} on ${chain}, such as a deposit, a borrow, a swap or a vote.`, time: '10 minutes a week' };
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time. Five of
 * the seven steps are protocol-specific: the main action and the second action follow
 * the category, the weekly rhythm follows the category and the age, the hold follows
 * the age and names the model's implied value, and the log step names the hold and the
 * capital. The scam warning and the wallet step stay deliberately uniform.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, peerMultiple: number, implied: number): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasUsd(chain);
  const weekly = weeklyActionFor(p, chain, age);
  const impliedM = (implied / 1e6).toFixed(1);
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm on ${chain}, and keep its seed phrase offline.`,
      cost: `about $${gas} of gas for the first transaction on ${chain}`,
      time: '5 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about $${gas * 2} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: secondActionFor(p, capital, chain),
      cost: `about $${gas} of gas and $25 moved`,
      time: '10 minutes',
    },
    {
      text: weekly.text,
      cost: `about $${gas} of gas a week`,
      time: weekly.time,
    },
    {
      text: `Hold the position for at least ${hold} days: ${p.name} is ${ageBand(age)} and ${tvlBand(p)}, and the model prices its launch at about $${impliedM}M, so the hold is what the farming is for.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open ${p.name}'s own points or rewards page and claim only from the link it publishes; a launch that asks you to pay to claim is a scam, and ${p.name}'s peer multiple of ${peerMultiple.toFixed(2)}x is a model estimate, not a promised payout.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the $${capital} position, the dates and every transaction in a farm log, and set a calendar reminder for the day the ${hold}-day hold ends so you can unwind or extend it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** The set-aside pre-token protocols, by TVL, for the dashboard's Set aside view. */
export function setAsideRows(snapshot: Snapshot): SetAsideRow[] {
  return snapshot.protocols
    .filter((p) => isPreToken(p) && setAsideReason(p) !== null)
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .slice(0, SET_ASIDE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      reason: setAsideReason(p) ?? 'set aside',
    }));
}

/** A board row's compact form for data.js. */
export function radarRow(row: BoardRow, watchlist: Set<string>): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    peer_multiple: row.model.peer_multiple,
    peer_count: row.model.peer_count,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    chain_multiplier: row.model.chain_multiplier,
    farm_steps: row.farm_steps,
    watchlist: watchlist.has(row.slug),
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const setAside = setAsideRows(snapshot);
  const peers = peerMultiples(snapshot.protocols, model);
  const watchlist = new Set(snapshot.watchlist);
  const peerList = [...peers.byCategory.entries()]
    .map(([category, v]) => ({ category, multiple: round4(v.multiple), peers: v.peers }))
    .sort((a, b) => b.multiple - a.multiple);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    validation: VALIDATION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    set_aside_size: snapshot.protocols.filter((p) => isPreToken(p) && setAsideReason(p) !== null).length,
    live_size: live.length,
    global_multiple: round4(peers.global),
    peer_multiples: peerList,
    rows: board.map((r) => radarRow(r, watchlist)),
    live,
    set_aside: setAside,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
