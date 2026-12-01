# ADR 0011: Pricing guards and more canonical sources

- **Status:** Accepted (2026-11-23). Extends ADR 0003 (pool-derived prices),
  ADR 0004 / 0008 (canonical sources and their seed) and the TVL cap of issue
  #892.

## Context

The first full sync of all 16 chains (hosted, commit `815cbdd`, finished
2026-11-22: 6.74 billion events, 10.5 million hourly token prices, 19.3 million
hourly pool snapshots) was checked against DefiLlama and against the previous
indexer. Prices were accurate (median error 0.40% over 212,000 active
token-days) and USD volume matched month by month. Four gaps showed:

1. **A drained pool valued at a stale price.** FLOCK/DGLD on Base (V2) held
   16.67 FLOCK and 17,933 DGLD and showed $28.5M, the largest pool on the
   chain: its TVL was written while DGLD was whitelisted and priced at $1,592
   through another pool. Three SAND pools on Base (CL) showed up to $2.1
   trillion for four days in 2026-08: SAND's price was carried at $0.044 while
   the pools filled with SAND and lost their WETH and USDbC. The #892 cap did
   not fire in either case: it needs a stablecoin or WETH counterparty holding
   at least $1,000, and a drained pool has none.
2. **A one-hour price spike.** BNKR on Base read $29,557 at 13:00 on
   2025-02-24 against $0.00036 an hour before and after, from one extreme
   state of a pool with $10k of depth. Two BNKR pools showed $10.3 trillion and
   $15bn for that hour.
3. **A thin local pool beating the canonical price.** WETH on Mode was 5–11%
   off the other chains for 319 hours in 2026-07/08, priced by a local pool
   with a median depth of $1,336 that cleared the $1,000 floor. A local pool
   that qualifies wins over the source chain's price whatever its depth
   (ADR 0009 removed the depth comparison of ADR 0004 together with the live
   candidate).
4. **Bridged tokens unpriced once their local pools thinned.** ezETH on
   Fraxtal had no qualifying pool in 84% of its hours, wstETH on Fraxtal in
   89%, WBTC on Unichain in 69%, cbETH on Optimism in 62%, wrsETH on Optimism
   in 54%, while the same token traded in a deep pool on Base or Optimism.

Recorded USD volume and fees were not affected by 1 and 2 (the smaller-leg
rule held: BNKR pools $0.07M on the spike day as on the days around it); only
point-in-time TVL was. Prices are baked into cumulative fields, and a sync
takes three days, so the rules below were chosen and checked on the full
history before being applied.

## Decision

### 1. V2 leg bound (TVL only)

`calculateLiquidityUSD` takes an optional V2 argument and then counts each
side of the pool at no more than a fixed multiple of the other
(`boundV2LegsUSD`, `src/Helpers.ts`): **10x for a volatile pool, 100x for a
stable pool**. A V2 pool holds its two tokens at equal value at its own price,
so sides that differ by more mean one stored price is off the pool's price by
that factor. The bound is downward-only, needs no anchor token and no minimum
reserve, and is skipped when one side is worth 0 (untrusted or unpriced), as
before. `PoolSyncLogic` passes the pool's curve; CL pools are not bounded
(their sides are legitimately unequal). It applies after the #892 cap.

### 2. No carry after a collapse (price)

When nothing qualifies and the token would carry its last price, the refresh
first looks at the token's own direct pool candidates (`showsPriceCollapse`,
`src/Pricing/PoolRoute.ts`). If one of them values the token at **less than a
tenth** of the stored price while **holding at least the chain's depth floor
of the token at the stored price**, the price is dropped to 0 (`unpriced`)
instead of carried. The second condition makes the pool a witness: if the
stored price were right, that much of the token would be for sale at a tenth
of it. A dust pool with an old ratio holds too little; a pool that merely fell
under the depth floor prices the token near the stored price. The check uses
fresh counterparties only, never sets a price, and does not touch the success
clock.

### 3. Extreme rise held once (price)

A found price (`pool` or any canonical kind) of **100,000 times** the stored
price or more is not accepted at once when the previous refresh was a success
(`isExtremeJumpAfterSuccess`, `src/Pricing/PriceResolution.ts`): the refresh
keeps the stored price, is tagged `carried` and leaves the success clock
alone. The next refresh no longer follows a success and accepts what it finds.
A real rise of that size lands one refresh late; a single extreme pool state
never lands. Upward only: holding a fallen price would overstate value, and a
fall of that size is usually real. No new state: "the previous refresh was a
success" is `lastSuccessfulPriceTimestamp == lastUpdatedTimestamp`.

### 4. Canonical source over a thin local pool (price)

A token with a canonical source takes the source's price (seed, then snapshot
effect, then RPC effect, unchanged) when no local pool qualifies **or the best
local pool is under $10,000 deep** (`CANONICAL_OVER_LOCAL_BELOW_DEPTH_USD`).
When the source has no price for the hour, the thin local pool still prices
the token.

### 5. More canonical sources

Added to `CANONICAL_SOURCES` (`src/PriceOverrides.ts`). Each new pair was
accepted only with at least 250 common pool-priced hours, a median price ratio
within 0.7% of 1, 5th and 95th percentiles within 2%, and a source priced from
a pool in at least 95% of the hours since it first traded (the two marked *
are existing sources at 66%; Swell and Ink ezETH are existing targets):

| Source | Targets |
| --- | --- |
| Optimism wstETH | Fraxtal, Swell |
| Optimism WBTC | Unichain, Mode |
| Optimism SNX | Base |
| Base cbETH | Optimism |
| Base weETH | Optimism, Swell |
| Base EURC | Optimism |
| Base USD+ | Optimism |
| Base ezETH * | Optimism, Fraxtal, and Swell and Ink (moved from the Optimism source) |
| Base wrsETH * | Optimism, and Swell's rsETH as before |

ezETH's source moved from Optimism to Base: Base priced it from a pool in
every hour it traded (median depth $296k), Optimism had no qualifying pool in
27% of its hours, and the two agreed within −0.3% / +0.4% over 7,437 hours.

The committed seed now carries **every** configured source
(`scripts/build-canonical-price-seed.ts` takes its default list from
`listCanonicalSources()`), rebuilt from the hosted sync's pool-derived prices
for the whole history: 13 sources, 3.0 MB. Optimism WETH and VELO, which were
the old oracle's values up to 2026-11-03, are now pool-derived throughout and
start in 2023-06 instead of 2024-10. Sources other than Optimism WETH,
Optimism VELO and Base AERO have quiet hours; a target then finds no seed hour
and falls through to the snapshot effect, a thin local pool or its carried
price. Only those three have pools configured for the RPC effect.

Rejected for now, with their figures: STG on Base (median −0.9%, 5th
percentile −3.9% against Optimism), sfrxETH on Fraxtal (+3.2%), TAROT, MAI,
ION, AURA (different prices: not the same asset), and tokens with no common
hours to compare (ZRO, LINK on Optimism). Tokens such as FXS and COMP on
Optimism have no deeper pool on any indexed chain; pricing them would mean
lowering the depth floor, which was not done.

## Checked on the full history before the change

Replays of the hosted sync's data (local ClickHouse database `pricing_dd`):

| Rule | What the replay showed |
| --- | --- |
| V2 leg bound | Of 5.30M volatile pool-hours with both sides counted, 530 (33 pools) are beyond 10x; of 1.48M stable pool-hours, 89 beyond 100x. Every affected pool is a drained pool at a stale price or a spike: BNKR, FLOCK/DGLD and USDC/DGLD ($7.9M), WETH/MASA ($20.5M), rswETH/rUSDC on Swell ($3.7M), NORMIE/AERO ($2.8M), USDC/sUSD on Optimism, UNIDX. Stable pools sit legitimately up to about 12x (jEUR/EURA), hence 100x. |
| No carry after a collapse | Of 289,903 carried token-hours, 2,425 (85 tokens) would be dropped. 2,330 belong to 58 tokens never priced again (mEVM at $324 trillion at the carried price, SAND $2.2 trillion, SFUND $39bn, MASA, NORMIE, rUSDC, sUSD); 38 are followed by a price under a third of the carried one; 57 hours on 22 tokens are followed by a price near or above the carried one (the token is then unpriced for those hours instead of carried). |
| Extreme rise held once | All 10,483,579 hourly prices replayed through `applyPriceResolution`: 10,483,577 identical, 2 held (BNKR at 82,000,000x, AION at 544,000x). The largest genuine one-hour rise was 10,204x (launch tokens leaving a placeholder price); at a 100x threshold 13 other moves would have been delayed for the same 2 spikes caught. |
| Canonical over a thin local pool | Leaf-chain WETH against Base WETH in the same hour, by local depth: under $2k off by more than 3% in 7.5% of hours (99th percentile 9.7%, one hour at 5.9x); $2–5k 1.05%; $5–10k 0.71%; $10–25k 0.10%; seeded canonical price 0.28% (99th percentile 1.9%). |

## Checked in syncs of the changed code (2026-11-23)

Against a sync of the previous commit on the same machine, compared at the
same blocks:

**Nine legacy leaf chains to the head** (172.2M events). Event counts
identical on all nine. Of 1,193,428 token-hours, 996,693 identical; 71,435
moved from a local pool to the canonical source (XVELO, WETH, frxETH, WBTC,
the liquid-staking tokens); 22,797 newly priced (Fraxtal ezETH 8,584, Unichain
WBTC 4,207, Fraxtal wstETH 4,151, Mode WBTC 2,200, Swell's wstETH, weETH, rsETH
and ezETH); 75 carried hours dropped (Swell rUSDC after its depeg, one token on
Ink). Against DefiLlama over 41,230 token-days: priced 80.9% → 85.0% (Swell
78.7 → 90.6, Fraxtal 75.8 → 85.0, Unichain 89.5 → 96.8), median error 0.14% →
0.15%, days off by more than 10% 1.56% → 1.45%. Days that went from unpriced
or carried to the canonical price: median error 0.33%, 95th percentile 1.8%.
Days that went from a local pool to the canonical price: 99th percentile 8.0%
→ 2.4%. Verification harness on Swell, Metal and Fraxtal: 128 pass, 1 fail
(Metal against the old oracle, a known oracle error), 3 informational
warnings.

**Optimism to block 140,000,000 and Base to block 27,000,000** (310.4M and
444.7M events). Event and checkpoint counts identical. All 6,125,119 hourly
pool snapshots have the same reserves and swap counts; cumulative USD volume
is equal to four decimals ($25.9784bn and $168.1094bn) and fees within
0.0001%. Of 3,112,926 token-hours, 3,104,091 identical; the 8,835 others:
7,844 that now take the canonical price (four Optimism tokens, and SNX on
Base), 989 carried
hours dropped on 18 tokens (17 hours on one token, uniBTC, where carrying
would have been right; the others never priced again or next priced under a
third: NORMIE, MASA, UNIDX, RDMP among them), and the 2 held spikes: BNKR at
2025-02-24 13:00 (stays $0.00036, then $0.000324 an hour later) and AION at
2025-01-16 01:48. TVL: BNKR/wBLT that hour $10.27 trillion → $237,731;
WETH/MASA $20.5M → $36; NORMIE/AERO $2.76M → $7; no pool-hour above $1bn (2
before). After a dropped carry the token stays unpriced for the rest of what
would have been its carry window, so the dropped hours are more than the
replay's count of hours in which the condition held.

## Consequences

- TVL of a drained V2 pool is at most 11x (volatile) or 101x (stable) its
  smaller side. A V2 pool whose two prices disagree for an hour (a launch
  token moving 16x within the hour) is trimmed for that hour.
- A token whose pool was drained into it is unpriced from the first refresh
  after the drain, not seven days later.
- The moderate one-hour spikes that remain (six of 10x to 30x in the history,
  four up and two down, some in pools of $100k–$5M depth) still land for an
  hour; the V2 bound limits what they do to V2 TVL when both sides are priced.
- A CL pool drained of its counterparty while its token is still priced by
  another qualifying pool is not covered by any of the rules.
- Leaf-chain WETH, XVELO, xAERO and the new targets follow their source's
  hourly price whenever the local market is under $10k deep. At the head that
  is the snapshot effect (the source's last complete hour) or the RPC effect.
- The seed must be rebuilt from a synced deployment before a resync, as
  before; it now needs every source to be in that deployment.
