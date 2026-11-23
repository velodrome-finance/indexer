import type { EvmEvent, Token } from "envio";
import {
  TEN_TO_THE_18_BI,
  TokenId,
  toChecksumAddress,
} from "../../../src/Constants";
import type { Pool, handlerContext } from "../../../src/EntityTypes";
import { processPoolSync } from "../../../src/EventHandlers/Pool/PoolSyncLogic";
import {
  deriveV2PriceRatios,
  deriveV2StablePriceRatios,
} from "../../../src/PoolPriceRatio";
import { setupCommon } from "./common";

describe("PoolSyncLogic", () => {
  const { mockLiquidityPoolData } = setupCommon();

  const mockEvent = {
    chainId: 10,
    block: {
      number: 123456,
      timestamp: 1000000,
      hash: "0x5555555555555555555555555555555555555555555555555555555555555555",
    },
    logIndex: 1,
    srcAddress: toChecksumAddress("0x3333333333333333333333333333333333333333"),
    transaction: {
      hash: "0x4444444444444444444444444444444444444444444444444444444444444444",
    },
    params: {
      reserve0: 1000n,
      reserve1: 2000n,
    },
  } as unknown as EvmEvent<"Pool", "Sync">;

  const mockPool = {
    ...mockLiquidityPoolData,
    reserve0: 500n,
    reserve1: 1000n,
    totalLiquidityUSD: 2000n,
    token0Price: 1000000000000000000n, // 1 USD
    token1Price: 2000000000000000000n, // 2 USD
    numberOfSwaps: 10n,
    totalVolume0: 5000n,
    totalVolume1: 10000n,
    totalVolumeUSD: 15000n,
    totalUnstakedFeesCollected0: 100n,
    totalUnstakedFeesCollected1: 200n,
    totalUnstakedFeesCollectedUSD: 300n,
    totalEmissions: 1000n,
    totalEmissionsUSD: 2000n,
    totalVotesDeposited: 5000n,
    totalVotesDepositedUSD: 10000n,
    gaugeAddress: toChecksumAddress(
      "0x4444444444444444444444444444444444444444",
    ),
    gaugeIsAlive: true,
    lastUpdatedTimestamp: new Date(1000000 * 1000),
  } as Pool;

  const mockToken0 = {
    id: toChecksumAddress("0x2222222222222222222222222222222222222222"),
    address: toChecksumAddress("0x2222222222222222222222222222222222222222"),
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6n,
    pricePerUSDNew: 1000000000000000000n, // 1 USD
    isWhitelisted: true,
    lastUpdatedTimestamp: new Date(1000000 * 1000),
  } as Token;

  const mockToken1 = {
    id: toChecksumAddress("0x3333333333333333333333333333333333333333"),
    address: toChecksumAddress("0x3333333333333333333333333333333333333333"),
    symbol: "WETH",
    name: "Wrapped Ether",
    decimals: 18n,
    pricePerUSDNew: 2000000000000000000n, // 2 USD
    isWhitelisted: true,
    lastUpdatedTimestamp: new Date(1000000 * 1000),
  } as Token;

  const mockContext = {
    log: {
      error: () => {},
      warn: () => {},
      info: () => {},
    },
  } as unknown as handlerContext;

  describe("processPoolSync", () => {
    it("should create entity and calculate sync updates for successful sync", () => {
      const result = processPoolSync(
        mockEvent,
        mockPool,
        mockToken0,
        mockToken1,
      );

      expect(result.liquidityPoolDiff).toBeDefined();

      expect(result.liquidityPoolDiff).toMatchObject({
        incrementalReserve0: 500n, // 1000n - 500n (incremental change)
        incrementalReserve1: 1000n, // 2000n - 1000n (incremental change)
        // Derived from reserves (reserve0=1000 @6dp, reserve1=2000 @18dp), #783.
        token0Price: 2000000n,
        token1Price: 500000000000000000000000000000n,
      });
      expect(result.liquidityPoolDiff?.lastUpdatedTimestamp).toEqual(
        new Date(1000000 * 1000),
      );
    });

    it("should calculate total liquidity USD correctly with both tokens", () => {
      // 1000 units of token0 (6 decimals, $1) = 1e15; 5e14 wei of token1
      // (18 decimals, $2) = 1e15. Balanced, as a V2 pool is: the default
      // event's 2000 wei of token1 would be 2.5e11 times smaller than the
      // token0 side and the V2 leg bound (ADR 0011) would apply.
      const balanced = {
        ...mockEvent,
        params: { reserve0: 1000n, reserve1: 500_000_000_000_000n },
      } as unknown as EvmEvent<"Pool", "Sync">;
      const result = processPoolSync(
        balanced,
        mockPool,
        mockToken0,
        mockToken1,
      );

      expect(result.liquidityPoolDiff?.currentTotalLiquidityUSD).toBe(
        2000000000000000n,
      );
    });

    it("bounds the default event's lopsided reserves (ADR 0011)", () => {
      // token0 side 1e15, token1 side 4000: counted as 10 x 4000 + 4000.
      const result = processPoolSync(
        mockEvent,
        mockPool,
        mockToken0,
        mockToken1,
      );
      expect(result.liquidityPoolDiff?.currentTotalLiquidityUSD).toBe(44000n);
    });

    it("should calculate total liquidity USD correctly with only token0", () => {
      const result = processPoolSync(
        mockEvent,
        mockPool,
        mockToken0,
        undefined,
      );

      expect(result.liquidityPoolDiff?.currentTotalLiquidityUSD).toBe(
        1000000000000000n,
      );
    });

    it("should calculate total liquidity USD correctly with only token1", () => {
      const result = processPoolSync(
        mockEvent,
        mockPool,
        undefined,
        mockToken1,
      );

      expect(result.liquidityPoolDiff?.currentTotalLiquidityUSD).toBe(4000n);
    });

    it("should leave totalLiquidityUSD unchanged when no tokens are available", () => {
      const result = processPoolSync(mockEvent, mockPool, undefined, undefined);

      // No tokens available: keep existing values (no change)
      expect(result.liquidityPoolDiff.currentTotalLiquidityUSD).toBeUndefined();
    });

    it("should handle different token decimals correctly", () => {
      const mockToken0WithDifferentDecimals = {
        ...mockToken0,
        decimals: 8n, // Different decimals
      };

      // 1000 units at 8 decimals and $1 = 1e13; 5e12 wei of token1 at $2 = 1e13.
      const balanced = {
        ...mockEvent,
        params: { reserve0: 1000n, reserve1: 5_000_000_000_000n },
      } as unknown as EvmEvent<"Pool", "Sync">;
      const result = processPoolSync(
        balanced,
        mockPool,
        mockToken0WithDifferentDecimals,
        mockToken1,
      );

      expect(result.liquidityPoolDiff?.currentTotalLiquidityUSD).toBe(
        20000000000000n,
      );
    });

    it("should handle zero amounts correctly", () => {
      const mockEventWithZeroAmounts = {
        ...mockEvent,
        params: {
          reserve0: 0n,
          reserve1: 0n,
        },
      } as unknown as EvmEvent<"Pool", "Sync">;

      const result = processPoolSync(
        mockEventWithZeroAmounts,
        mockPool,
        mockToken0,
        mockToken1,
      );

      expect(result.liquidityPoolDiff).toMatchObject({
        incrementalReserve0: -500n, // Set to zero: subtract current reserves
        incrementalReserve1: -1000n, // Set to zero: subtract current reserves
      });
      expect(result.liquidityPoolDiff?.currentTotalLiquidityUSD).toBe(0n);
    });

    it("should handle missing token instances gracefully", () => {
      const result = processPoolSync(mockEvent, mockPool, undefined, undefined);

      expect(result.liquidityPoolDiff).toBeDefined();

      // Should use existing prices from aggregator
      expect(result.liquidityPoolDiff).toMatchObject({
        token0Price: mockPool.token0Price,
        token1Price: mockPool.token1Price,
      });
    });

    it("derives a stable pool's ratios from the sAMM curve, not the reserve ratio (ADR 0003)", () => {
      const stablePool = { ...mockPool, isStable: true } as Pool;
      const expected = deriveV2StablePriceRatios(
        mockEvent.params.reserve0,
        mockEvent.params.reserve1,
        mockToken0.decimals,
        mockToken1.decimals,
      );
      const result = processPoolSync(
        mockEvent,
        stablePool,
        mockToken0,
        mockToken1,
      );
      expect(result.liquidityPoolDiff.token0Price).toBe(expected.token0Price);
      expect(result.liquidityPoolDiff.token1Price).toBe(expected.token1Price);
      expect(result.liquidityPoolDiff.token0Price).not.toBe(
        deriveV2PriceRatios(
          mockEvent.params.reserve0,
          mockEvent.params.reserve1,
          mockToken0.decimals,
          mockToken1.decimals,
        ).token0Price,
      );
    });

    it("derives token0Price/token1Price from reserves, ignoring token oracle prices (#783)", () => {
      // The ratios must equal the pure derivation from the synced reserves,
      // not either token's oracle price.
      const expected = deriveV2PriceRatios(
        mockEvent.params.reserve0,
        mockEvent.params.reserve1,
        mockToken0.decimals,
        mockToken1.decimals,
      );

      const baseline = processPoolSync(
        mockEvent,
        mockPool,
        mockToken0,
        mockToken1,
      );
      expect(baseline.liquidityPoolDiff.token0Price).toBe(expected.token0Price);
      expect(baseline.liquidityPoolDiff.token1Price).toBe(expected.token1Price);

      // An arbitrarily mispriced token (EARN-style oracle inflation) must not
      // move the pool-internal ratio.
      const mispricedResult = processPoolSync(
        mockEvent,
        mockPool,
        { ...mockToken0, pricePerUSDNew: 10n ** 40n },
        mockToken1,
      );
      expect(mispricedResult.liquidityPoolDiff.token0Price).toBe(
        expected.token0Price,
      );
      expect(mispricedResult.liquidityPoolDiff.token1Price).toBe(
        expected.token1Price,
      );
    });

    it("caps TVL against a stablecoin anchor using the freshly-derived V2 ratio (issue #892)", () => {
      const BASE = 8453;
      const LFI = toChecksumAddress(
        "0x3722264aB15a1dfCe5a5af89e6547F7949A8ABA3",
      );
      const USDC = toChecksumAddress(
        "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      );

      const lfiToken = {
        ...mockToken0,
        id: TokenId(BASE, LFI),
        address: LFI,
        symbol: "LFI",
        name: "LFI",
        decimals: 18n,
        pricePerUSDNew: 24n * TEN_TO_THE_18_BI, // poisoned oracle ~$24
      } as Token;
      const usdcToken = {
        ...mockToken1,
        id: TokenId(BASE, USDC),
        address: USDC,
        symbol: "USDC",
        name: "USD Coin",
        decimals: 6n,
        pricePerUSDNew: 1n * TEN_TO_THE_18_BI,
      } as Token;

      const basePool = {
        ...mockPool,
        isCL: false,
        token0_id: TokenId(BASE, LFI),
        token1_id: TokenId(BASE, USDC),
      } as Pool;

      // Sync sets absolute reserves: 1e9 LFI vs $60,000 USDC. The derived V2
      // ratio implies LFI ≈ $0.00006 against the $1 USDC anchor.
      const syncEvent = {
        ...mockEvent,
        chainId: BASE,
        params: {
          reserve0: 1_000_000_000n * TEN_TO_THE_18_BI, // 1e9 LFI
          reserve1: 60_000n * 1_000_000n, // $60,000 USDC (≥ floor)
        },
      } as unknown as EvmEvent<"Pool", "Sync">;

      const result = processPoolSync(syncEvent, basePool, lfiToken, usdcToken);

      // LFI leg capped to implied $60,000; USDC leg $60,000 → $120,000 total.
      expect(result.liquidityPoolDiff.currentTotalLiquidityUSD).toBe(
        120_000n * TEN_TO_THE_18_BI,
      );
    });

    it("counts each side of a V2 pool at no more than 10x the other (ADR 0011)", () => {
      // A drained pool between two trusted, non-anchor tokens: 20 A at $0.05
      // ($1) against 10,000 B at $1,500 ($15M at the stored price). No anchor,
      // so the #892 cap does not apply; the leg bound does.
      const BASE = 8453;
      const A = toChecksumAddress("0x5aB3D4c385B400F3aBB49e80DE2fAF6a88A7B691");
      const B = toChecksumAddress("0xd02f50E1017F493ffFFa70c8fCf09e349e11d6c9");
      const tokenA = {
        ...mockToken0,
        id: TokenId(BASE, A),
        address: A,
        decimals: 18n,
        pricePerUSDNew: TEN_TO_THE_18_BI / 20n,
        isWhitelisted: true,
      } as Token;
      const tokenB = {
        ...mockToken1,
        id: TokenId(BASE, B),
        address: B,
        decimals: 18n,
        pricePerUSDNew: 1_500n * TEN_TO_THE_18_BI,
        isWhitelisted: true,
      } as Token;
      const pool = {
        ...mockPool,
        isCL: false,
        isStable: false,
        token0_id: TokenId(BASE, A),
        token1_id: TokenId(BASE, B),
      } as Pool;
      const syncEvent = {
        ...mockEvent,
        chainId: BASE,
        params: {
          reserve0: 20n * TEN_TO_THE_18_BI,
          reserve1: 10_000n * TEN_TO_THE_18_BI,
        },
      } as unknown as EvmEvent<"Pool", "Sync">;

      const result = processPoolSync(syncEvent, pool, tokenA, tokenB);
      // A leg $1; B leg bounded to $10 → $11, not $15,000,001.
      expect(result.liquidityPoolDiff.currentTotalLiquidityUSD).toBe(
        11n * TEN_TO_THE_18_BI,
      );

      // A stable pool gets 100x before the bound applies: $1 + $100.
      const stable = processPoolSync(
        syncEvent,
        { ...pool, isStable: true } as Pool,
        tokenA,
        tokenB,
      );
      expect(stable.liquidityPoolDiff.currentTotalLiquidityUSD).toBe(
        101n * TEN_TO_THE_18_BI,
      );
    });
  });
});
