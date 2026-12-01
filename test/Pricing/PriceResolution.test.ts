import {
  applyPriceResolution,
  isCounterpartyPriceFresh,
  isExtremeJumpAfterSuccess,
  isPriceRefreshDue,
} from "../../src/Pricing/PriceResolution";
import {
  COUNTERPARTY_FRESHNESS_MS,
  EXTREME_PRICE_JUMP,
  ONE_USD,
} from "../../src/Pricing/PricingConfig";
import {
  DAY_S,
  HOUR_S,
  HOUR_START_S,
  OP,
  OP_TOKEN_X,
  USD,
  makeToken,
} from "./pricingHarness";

const at = (s: number): Date => new Date(s * 1000);

describe("PriceResolution", () => {
  describe("isPriceRefreshDue (strict once-per-clock-hour throttle)", () => {
    it("is due for a token never refreshed", () => {
      expect(isPriceRefreshDue(undefined, HOUR_START_S * 1000)).toBe(true);
    });

    it("is not due again anywhere inside the same clock hour", () => {
      const last = at(HOUR_START_S + 60);
      expect(isPriceRefreshDue(last, (HOUR_START_S + 60) * 1000)).toBe(false);
      expect(isPriceRefreshDue(last, (HOUR_START_S + HOUR_S - 1) * 1000)).toBe(
        false,
      );
    });

    it("is due as soon as the block lands in the next clock hour", () => {
      const last = at(HOUR_START_S + HOUR_S - 1);
      expect(isPriceRefreshDue(last, (HOUR_START_S + HOUR_S) * 1000)).toBe(
        true,
      );
    });

    it("is never due for a block older than the last attempt (deferred replay)", () => {
      const last = at(HOUR_START_S + 5 * HOUR_S);
      expect(isPriceRefreshDue(last, HOUR_START_S * 1000)).toBe(false);
    });
  });

  describe("applyPriceResolution", () => {
    const now = HOUR_START_S + 10 * DAY_S;
    const nowMs = now * 1000;
    const priced = makeToken(OP, OP_TOKEN_X, 18n, USD(3), now - 2 * DAY_S);

    describe("a collapsed price is dropped, not carried (ADR 0011)", () => {
      it("none + collapsed: 0 at once, success clock untouched", () => {
        const applied = applyPriceResolution(
          { ...priced, pricingDepthUSD: USD(9) },
          { kind: "none", collapsed: true },
          nowMs,
        );
        expect(applied.token.pricePerUSDNew).toBe(0n);
        expect(applied.token.pricingDepthUSD).toBeUndefined();
        expect(applied.token.lastUpdatedTimestamp).toEqual(at(now));
        expect(applied.token.lastSuccessfulPriceTimestamp).toEqual(
          at(now - 2 * DAY_S),
        );
        expect(applied.priceSource).toBe("unpriced");
      });

      it("none without the flag still carries inside the window", () => {
        const applied = applyPriceResolution(priced, { kind: "none" }, nowMs);
        expect(applied.token.pricePerUSDNew).toBe(USD(3));
        expect(applied.priceSource).toBe("carried");
      });
    });

    describe("an extreme rise is held back once (ADR 0011)", () => {
      // BNKR on Base, 2025-02-24: $0.00036007 at 12:04, $29,556.88 at 13:00
      // from one extreme pool state, $0.00032356 at 14:00.
      const BNKR_BEFORE = 360_070_000_000_000n;
      const BNKR_SPIKE = 29_556_881_700_000_000_000_000n;
      const BNKR_AFTER = 323_560_000_000_000n;
      const justPriced = makeToken(
        OP,
        OP_TOKEN_X,
        18n,
        BNKR_BEFORE,
        now - HOUR_S,
        { pricingDepthUSD: USD(10_075) },
      );
      const pool = (priceUSD: bigint) =>
        ({
          kind: "pool",
          priceUSD,
          sourceId: "8453-0xPool",
          depthUSD: USD(10_052),
        }) as const;

      it("keeps the stored price for that refresh and leaves the success clock behind", () => {
        const held = applyPriceResolution(justPriced, pool(BNKR_SPIKE), nowMs);
        expect(held.token.pricePerUSDNew).toBe(BNKR_BEFORE);
        expect(held.token.pricingDepthUSD).toBe(USD(10_075));
        expect(held.token.lastUpdatedTimestamp).toEqual(at(now));
        expect(held.token.lastSuccessfulPriceTimestamp).toEqual(
          at(now - HOUR_S),
        );
        expect(held.priceSource).toBe("carried");
        expect(held.pricingPoolId).toBeUndefined();
      });

      it("the next refresh takes the normal price again (the spike never lands)", () => {
        const held = applyPriceResolution(justPriced, pool(BNKR_SPIKE), nowMs);
        const next = applyPriceResolution(
          held.token,
          pool(BNKR_AFTER),
          nowMs + HOUR_S * 1000,
        );
        expect(next.token.pricePerUSDNew).toBe(BNKR_AFTER);
        expect(next.priceSource).toBe("pool");
      });

      it("a rise that is still there at the next refresh is accepted then", () => {
        const held = applyPriceResolution(justPriced, pool(BNKR_SPIKE), nowMs);
        const next = applyPriceResolution(
          held.token,
          pool(BNKR_SPIKE),
          nowMs + HOUR_S * 1000,
        );
        expect(next.token.pricePerUSDNew).toBe(BNKR_SPIKE);
        expect(next.priceSource).toBe("pool");
        expect(next.token.lastSuccessfulPriceTimestamp).toEqual(
          at(now + HOUR_S),
        );
      });

      it("accepts the largest genuine one-hour rise of the 2026-11 sync at once (10,204x)", () => {
        // A launch token leaving its placeholder price: $0.00000001 -> $0.000102041.
        const launch = makeToken(
          OP,
          OP_TOKEN_X,
          18n,
          10_000_000_000n,
          now - HOUR_S,
        );
        const applied = applyPriceResolution(
          launch,
          pool(102_041_000_000_000n),
          nowMs,
        );
        expect(applied.token.pricePerUSDNew).toBe(102_041_000_000_000n);
        expect(applied.priceSource).toBe("pool");
      });

      it("is exact at the threshold and upward only", () => {
        const base = makeToken(OP, OP_TOKEN_X, 18n, USD(1), now - HOUR_S);
        expect(
          isExtremeJumpAfterSuccess(base, USD(1) * EXTREME_PRICE_JUMP - 1n),
        ).toBe(false);
        expect(
          isExtremeJumpAfterSuccess(base, USD(1) * EXTREME_PRICE_JUMP),
        ).toBe(true);
        // A fall of any size is taken at once.
        const fallen = applyPriceResolution(base, pool(1n), nowMs);
        expect(fallen.token.pricePerUSDNew).toBe(1n);
        expect(fallen.priceSource).toBe("pool");
      });

      it("does not hold when the previous refresh was not a success, or there is no stored price", () => {
        // Carrying: the success clock is behind the refresh clock.
        const carrying = {
          ...justPriced,
          lastSuccessfulPriceTimestamp: at(now - 3 * HOUR_S),
        };
        expect(isExtremeJumpAfterSuccess(carrying, BNKR_SPIKE)).toBe(false);
        const unpriced = makeToken(OP, OP_TOKEN_X, 18n, 0n, now - HOUR_S);
        expect(isExtremeJumpAfterSuccess(unpriced, BNKR_SPIKE)).toBe(false);
        expect(
          applyPriceResolution(unpriced, pool(BNKR_SPIKE), nowMs).token
            .pricePerUSDNew,
        ).toBe(BNKR_SPIKE);
      });

      it("applies to the canonical kinds as well, never to a pinned token", () => {
        const seedHourMs = (now - HOUR_S) * 1000;
        const held = applyPriceResolution(
          justPriced,
          {
            kind: "seed",
            priceUSD: BNKR_SPIKE,
            sourceId: "10-0xSRC",
            seedHourMs,
          },
          nowMs,
        );
        expect(held.priceSource).toBe("carried");
        expect(held.token.pricePerUSDNew).toBe(BNKR_BEFORE);

        const dust = makeToken(OP, OP_TOKEN_X, 6n, 1n, now - HOUR_S);
        const pinned = applyPriceResolution(dust, { kind: "pinned" }, nowMs);
        expect(pinned.token.pricePerUSDNew).toBe(ONE_USD);
        expect(pinned.priceSource).toBe("pinned");
      });
    });

    it("pinned: $1 and both clocks advance", () => {
      const { token, priceSource } = applyPriceResolution(
        { ...priced, pricePerUSDNew: 0n },
        { kind: "pinned" },
        nowMs,
      );
      expect(token.pricePerUSDNew).toBe(ONE_USD);
      expect(token.lastUpdatedTimestamp).toEqual(at(now));
      expect(token.lastSuccessfulPriceTimestamp).toEqual(at(now));
      expect(priceSource).toBe("pinned");
    });

    it("pool: takes the price and records pool + depth", () => {
      const applied = applyPriceResolution(
        priced,
        {
          kind: "pool",
          priceUSD: USD(4),
          sourceId: "10-0xPool",
          depthUSD: USD(9),
        },
        nowMs,
      );
      expect(applied.token.pricePerUSDNew).toBe(USD(4));
      expect(applied.token.lastSuccessfulPriceTimestamp).toEqual(at(now));
      expect(applied.priceSource).toBe("pool");
      expect(applied.pricingPoolId).toBe("10-0xPool");
      expect(applied.pricingDepthUSD).toBe(USD(9));
    });

    it("pool stores the winning depth on the token", () => {
      const pool = applyPriceResolution(
        priced,
        {
          kind: "pool",
          priceUSD: USD(4),
          sourceId: "10-0xPool",
          depthUSD: USD(9),
        },
        nowMs,
      );
      expect(pool.token.pricingDepthUSD).toBe(USD(9));
    });

    it("seed and snapshot: take the source price, record the source token and hour, no depth", () => {
      const seedHourMs = (now - HOUR_S) * 1000;
      for (const [kind, source] of [
        ["seed", "canonical-seed"],
        ["snapshot", "canonical-snapshot"],
      ] as const) {
        const applied = applyPriceResolution(
          { ...priced, pricingDepthUSD: USD(9) },
          { kind, priceUSD: USD(5), sourceId: "10-0xWETH", seedHourMs },
          nowMs,
        );
        expect(applied.token.pricePerUSDNew).toBe(USD(5));
        expect(applied.token.pricingDepthUSD).toBeUndefined();
        expect(applied.token.lastSuccessfulPriceTimestamp).toEqual(at(now));
        expect(applied.priceSource).toBe(source);
        expect(applied.pricingSourceTokenId).toBe("10-0xWETH");
        expect(applied.pricingSeedHour).toEqual(new Date(seedHourMs));
        expect(applied.pricingPoolId).toBeUndefined();
      }
    });

    it("rpc: takes the source price and records the source's pool, its depth and the source block's time", () => {
      const sourceBlockMs = (now - 700) * 1000;
      const applied = applyPriceResolution(
        { ...priced, pricingDepthUSD: USD(9) },
        {
          kind: "rpc",
          priceUSD: USD(5),
          sourceId: "10-0xWETH",
          seedHourMs: sourceBlockMs,
          poolId: "10-0xPOOL",
          depthUSD: USD(3_000_000),
        },
        nowMs,
      );
      expect(applied.token.pricePerUSDNew).toBe(USD(5));
      // The depth is the source chain's: not stored on this chain's token.
      expect(applied.token.pricingDepthUSD).toBeUndefined();
      expect(applied.token.lastSuccessfulPriceTimestamp).toEqual(at(now));
      expect(applied).toMatchObject({
        priceSource: "canonical-rpc",
        pricingSourceTokenId: "10-0xWETH",
        pricingSeedHour: new Date(sourceBlockMs),
        pricingPoolId: "10-0xPOOL",
        pricingDepthUSD: USD(3_000_000),
      });
      expect(applied.pricingHops).toBeUndefined();
    });

    it("keeps the depth while carrying and clears it when pinned, overridden or unpriced", () => {
      const withDepth = { ...priced, pricingDepthUSD: USD(9) };
      expect(
        applyPriceResolution(withDepth, { kind: "none" }, nowMs).token
          .pricingDepthUSD,
      ).toBe(USD(9));
      expect(
        applyPriceResolution(withDepth, { kind: "pinned" }, nowMs).token
          .pricingDepthUSD,
      ).toBeUndefined();
      expect(
        applyPriceResolution(withDepth, { kind: "override" }, nowMs).token
          .pricingDepthUSD,
      ).toBeUndefined();
      expect(
        applyPriceResolution(
          { ...withDepth, lastSuccessfulPriceTimestamp: at(now - 8 * DAY_S) },
          { kind: "none" },
          nowMs,
        ).token.pricingDepthUSD,
      ).toBeUndefined();
    });

    it("override: zeroes the price without touching the success clock", () => {
      const applied = applyPriceResolution(priced, { kind: "override" }, nowMs);
      expect(applied.token.pricePerUSDNew).toBe(0n);
      expect(applied.token.lastUpdatedTimestamp).toEqual(at(now));
      expect(applied.token.lastSuccessfulPriceTimestamp).toEqual(
        priced.lastSuccessfulPriceTimestamp,
      );
      expect(applied.priceSource).toBe("override");
    });

    it("none: carries a price whose last success is under 7 days old", () => {
      const lastSuccess = now - 7 * DAY_S + 1;
      const token = makeToken(OP, OP_TOKEN_X, 18n, USD(3), lastSuccess);
      const applied = applyPriceResolution(token, { kind: "none" }, nowMs);
      expect(applied.token.pricePerUSDNew).toBe(USD(3));
      expect(applied.token.lastUpdatedTimestamp).toEqual(at(now));
      expect(applied.token.lastSuccessfulPriceTimestamp).toEqual(
        at(lastSuccess),
      );
      expect(applied.priceSource).toBe("carried");
    });

    it("none: drops to 0 once the last success is 7 days old", () => {
      const lastSuccess = now - 7 * DAY_S;
      const token = makeToken(OP, OP_TOKEN_X, 18n, USD(3), lastSuccess);
      const applied = applyPriceResolution(token, { kind: "none" }, nowMs);
      expect(applied.token.pricePerUSDNew).toBe(0n);
      expect(applied.token.lastSuccessfulPriceTimestamp).toEqual(
        at(lastSuccess),
      );
      expect(applied.priceSource).toBe("unpriced");
    });

    it("none: a token never priced stays at 0", () => {
      const token = makeToken(OP, OP_TOKEN_X, 18n, 0n, now - HOUR_S);
      const applied = applyPriceResolution(token, { kind: "none" }, nowMs);
      expect(applied.token.pricePerUSDNew).toBe(0n);
      expect(applied.token.lastSuccessfulPriceTimestamp).toBeUndefined();
      expect(applied.priceSource).toBe("unpriced");
    });

    it("none: a positive price with no success stamp is not carried", () => {
      const token = {
        ...priced,
        lastSuccessfulPriceTimestamp: undefined,
      };
      const applied = applyPriceResolution(token, { kind: "none" }, nowMs);
      expect(applied.token.pricePerUSDNew).toBe(0n);
      expect(applied.priceSource).toBe("unpriced");
    });

    it("none: every tier's carry ends after 7 days (no exemption for WETH or connectors)", () => {
      const token = {
        ...makeToken(OP, OP_TOKEN_X, 18n, USD(2400), now - 7 * DAY_S),
        pricingDepthUSD: USD(2150),
      };
      const applied = applyPriceResolution(token, { kind: "none" }, nowMs);
      expect(applied.token.pricePerUSDNew).toBe(0n);
      expect(applied.token.pricingDepthUSD).toBeUndefined();
      expect(applied.priceSource).toBe("unpriced");
    });
  });

  describe("isCounterpartyPriceFresh (a route is only as fresh as its base)", () => {
    const now = HOUR_START_S + 10 * DAY_S;
    const nowMs = now * 1000;

    it(`accepts a counterparty whose last success is at most ${COUNTERPARTY_FRESHNESS_MS / (HOUR_S * 1000)} h old`, () => {
      expect(isCounterpartyPriceFresh(at(now), nowMs)).toBe(true);
      expect(
        isCounterpartyPriceFresh(
          new Date(nowMs - COUNTERPARTY_FRESHNESS_MS),
          nowMs,
        ),
      ).toBe(true);
    });

    it("rejects one that is older, or was never priced", () => {
      expect(
        isCounterpartyPriceFresh(
          new Date(nowMs - COUNTERPARTY_FRESHNESS_MS - 1000),
          nowMs,
        ),
      ).toBe(false);
      expect(isCounterpartyPriceFresh(at(now - 120 * DAY_S), nowMs)).toBe(
        false,
      );
      expect(isCounterpartyPriceFresh(undefined, nowMs)).toBe(false);
    });

    it("accepts a success later than the block (a deferred replay)", () => {
      expect(isCounterpartyPriceFresh(at(now + HOUR_S), nowMs)).toBe(true);
    });
  });
});
