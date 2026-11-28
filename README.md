# Token Radar — Build the best token launch radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/irfanfauzy/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/irfanfauzy/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Every pre-token protocol DefiLlama tracks, ranked by what its launch would be worth —
priced off the market caps of tokens that already trade, not off a hand-picked list.

## What it is

`main.ts` (Node 22, standard library only) reads the sealed snapshot
(`/input/snapshot.json`), scores every rankable pre-token protocol with the
peer-multiple model in `lib/model.ts`, and writes:

- `board.json` — the ranked board (198 rows: all 40 watchlist protocols plus every
  other rankable pre-token protocol), each with an implied value and a 7-step farm plan
- `data.js` + `dashboard/` — a static, no-network page: sortable/filterable board,
  detail view per protocol with per-row drivers, Live-token and Set-aside views,
  peer-multiple bar strip and the out-of-sample validation numbers
- `screenshots/` — board, detail and filtered views
- `dossier.json` — built with the kit's `vendor/makefun-board.ts`

## The model (radar-3-peer)

```
ratio          = mcap_usd / tvl_usd of a token-bearing protocol, winsorized to [0.01, 5]
peer multiple  = (n × median_cat + 3 × global) / (n + 3), clamped to 0.05–1.50
implied value  = round(TVL × peer multiple
                 × (1 + clamp(change_7d, −60, 120) / 100 × 0.25)
                 × (0.6 + min(age_days, 1095) / 1095 × 0.4)
                 × min(1 + 0.03 × (chains − 1), 1.25))
```

Wrapped, staked, bridged and exchange products are set aside, not ranked — WBTC is
Bitcoin on Ethereum, not a protocol waiting on a launch. Token-bearing protocols are
shown in the Live view with their market caps as facts. The board says a protocol
*records* no token, never that it has none.

### What changed from v1 (radar-2-peer)

- **Shrunk peer multiples.** v1 used a hard cliff: a category with ≥3 peers got its
  own median, anything smaller fell back to the global median. v3 shrinks the
  category median toward the global with 3 pseudo-peers, so a 1-peer category keeps
  some of its own signal (e.g. Risk Curators: 1 peer, api3 at 2.97x, shrunk to
  0.90x instead of the 0.21x global). 180 of 198 rows use a shrunk category
  multiple; 18 use the global (no peers in their category).
- **Winsorized ratios.** Individual mcap/TVL ratios are capped to [0.01, 5] before
  the median: a few reach 400, and an unwinsorized median lets them drag a whole
  category.
- **Fitted weights.** Growth weight 0.5 → 0.25 and chain step 0.05 → 0.03, from a
  grid search (see below). Maturity stays monotonic: the hump shape (peak ~540
  days, declining after) was tested and the data cannot tell it apart from
  monotonic, so the simpler shape is kept.
- **Farm plans v2.** Five of the seven steps are now protocol-specific: the main
  and second actions follow the category, the weekly rhythm follows the category
  and the age (young protocols get twice-weekly touches), the hold names the
  protocol's age band, TVL band and the model's own implied value, and the log
  step names the hold and the capital. The scam warning and the fresh-wallet step
  stay deliberately uniform. Working capital is $50 for protocols under $50M of
  TVL and $100 at or above it. The hold runs 3 months for protocols under six
  months old, 6 months up to two years old, and 12 months beyond that; protocols
  under six months old get visited twice a week, older ones once a week.
- **Dashboard v2.** Peer-multiples-by-category bar strip, the validation numbers
  in the model panel, per-row drivers in the detail view (which factor lifts or
  drags this row, in % and $), a "Multiple" sort option, and a wider detail
  dialog with cost/time as one compact meta line per farm step.

## Out-of-sample validation

The 128 token-bearing protocols were split 80/20 by slug hash, stratified by
category (train 106, test 22). Peer multiples were fitted on train only; the
models predict log market cap. Metric: median absolute log error
(`tools/validate.mjs` reproduces every number).

| Model | Train | Test |
| --- | --- | --- |
| v1 approach (category median ≥3 peers, else global; weights 0.5 / 0.05) | 1.257 | 1.818 |
| Shrunk multiples (k=3, winsorized), v1 weights | 1.144 | 1.662 |
| **v3 final (shrunk, growth 0.25, chain 0.03, monotonic)** | **1.133** | **1.636** |
| Plain TVL × shrunk multiple (no adjustment factors) | 1.114 | 1.543 |

Reading the table honestly: the peer-multiple core is what the data validates —
shrinkage plus winsorization cuts test error from 1.818 to 1.662. The adjustment
factors (growth, maturity, chain) do not improve out-of-sample prediction of a
launched token's market cap; the plain multiple-only model scores best on test
(1.543). They are kept small as priors for ranking *pre-token* protocols, where
age with no token and recent growth are the radar's subject, not something a
launched-token test can measure directly — the grid's train-optimal point is
growth 0 / chain 0.03, but the surface is flat within ~0.02 and 0.25 keeps 7d
growth a live input, with test error unchanged within noise (1.636 vs 1.628).
A median log error of 1.64 is roughly a 5x median miss: this is a rough pricing,
not a price target, and the dashboard says so.

One cell prints a hair below the table: running `tools/validate.mjs` gives the
v1 test error as 1.817, not 1.818 — the unrounded value is 1.8174949, a whisker
under the 1.8175 rounding line. The grid search runs growth {0, 0.25, 0.5}
against chain {0, 0.03, 0.05} on train; its best point is growth 0, chain 0.03
(train 1.111, test 1.628). The hump shape peaks near 540 days and falls back
to 0.8 by 1,095 days: at the final weights it scores train 1.137, test 1.697,
against 1.133 / 1.636 for the monotonic shape.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Then open `out/dashboard/index.html` in a browser (it reads `out/data.js` beside it).
Two runs into different directories write byte-identical output.

## License

MIT — see `LICENSE`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
