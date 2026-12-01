import type { Token, TokenPriceSnapshot, TokenPricingPools } from "envio";
import { PoolId, TokenId, toChecksumAddress } from "../../src/Constants";
import type { Pool, handlerContext } from "../../src/EntityTypes";
import { setupCommon } from "../EventHandlers/Pool/common";
import type { WithChain } from "../testHelpers";

/**
 * Real Optimism (chain 10) addresses, so tiers come from the live
 * CHAIN_CONSTANTS / price_connectors.json rather than test doubles.
 */
export const OP = 10;
export const OP_USDC = toChecksumAddress(
  "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
); // destinationToken → tier 0, 6 decimals
export const OP_DAI = toChecksumAddress(
  "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
); // stablecoin → tier 0, 18 decimals
export const OP_WETH = toChecksumAddress(
  "0x4200000000000000000000000000000000000006",
); // tier 1
export const OP_VELO = toChecksumAddress(
  "0x9560e827aF36c94D2Ac33a39bCE1Fe78631088Db",
); // reward token + connector → tier 2
export const OP_WBTC = toChecksumAddress(
  "0x68f180fcCe6836688e9084f035309E29Bf0A2095",
); // connector → tier 2, 8 decimals
export const OP_TOKEN_X = toChecksumAddress(
  "0x1111111111111111111111111111111111111111",
); // tier 3
export const OP_MANATEE = toChecksumAddress(
  "0x7909Bda52eAf7C3cc12745E727Eb527a485241D8",
); // blacklisted on Optimism

export const LISK = 1135;
export const XVELO = toChecksumAddress(
  "0x7f9AdFbd38b669F03d1d11000Bc76b9AaEA28A81",
); // reward token on leaf chains; rebinds to Optimism VELO
export const LISK_USDT = toChecksumAddress(
  "0x05D032ac25d322df992303dCa074EE7392C117b9",
); // Lisk stablecoin → tier 0

export const E18 = 10n ** 18n;
export const USD = (n: number | bigint): bigint => BigInt(n) * E18;

/**
 * A fixed reference time: 2023-01-01T00:00:00Z, the start of a clock hour, and
 * before the first hour of the committed canonical price seed (2023-06-22), so
 * a test at this time sees no seed price unless it sets one up.
 */
export const HOUR_START_S = 1_672_531_200;
export const HOUR_S = 3600;
export const DAY_S = 24 * HOUR_S;

const common = setupCommon();

/**
 * Builds a Token at `address` on `chainId`, last refreshed (and successfully
 * priced) at `refreshedAt` seconds.
 *
 * @param chainId - Chain the token lives on
 * @param address - Token address (checksummed)
 * @param decimals - Token decimals
 * @param price - Stored pricePerUSDNew (1e18-base)
 * @param refreshedAt - Unix seconds of the last refresh / success
 * @param overrides - Any other field overrides
 * @returns The token
 */
export function makeToken(
  chainId: number,
  address: string,
  decimals: bigint,
  price: bigint,
  refreshedAt: number,
  overrides: Partial<Token> = {},
): WithChain<Token> {
  return common.createMockToken({
    id: TokenId(chainId, address),
    address,
    chainId,
    decimals,
    symbol: "TKN",
    name: "Token",
    pricePerUSDNew: price,
    isWhitelisted: true,
    lastUpdatedTimestamp: new Date(refreshedAt * 1000),
    lastSuccessfulPriceTimestamp:
      price > 0n ? new Date(refreshedAt * 1000) : undefined,
    ...overrides,
  });
}

/**
 * Builds a pool between two tokens with the given state.
 *
 * @param chainId - Chain the pool lives on
 * @param poolAddress - Pool address (checksummed)
 * @param token0 - token0 address
 * @param token1 - token1 address
 * @param state - Pool kind + reserves / sqrtPriceX96
 * @returns The pool
 */
export function makePool(
  chainId: number,
  poolAddress: string,
  token0: string,
  token1: string,
  state: Partial<Pool>,
): WithChain<Pool> {
  return common.createMockPool({
    chainId,
    poolAddress,
    id: PoolId(chainId, poolAddress),
    token0_id: TokenId(chainId, token0),
    token1_id: TokenId(chainId, token1),
    token0_address: token0,
    token1_address: token1,
    isCL: false,
    isStable: false,
    sqrtPriceX96: 0n,
    ...state,
  }) as unknown as WithChain<Pool>;
}

/** 2^96, the Q64.96 unit of `sqrtPriceX96`. */
export const Q96 = 2n ** 96n;

export interface PricingStore {
  context: handlerContext;
  tokens: Map<string, Token>;
  pools: Map<string, Pool>;
  pricingPools: Map<string, TokenPricingPools>;
  snapshots: TokenPriceSnapshot[];
  effectCalls: string[];
  /** Inputs of every `getCanonicalSourcePrice` call, in order. */
  canonicalSourcePriceCalls: CanonicalSourcePriceInput[];
  /** Inputs of every `getCanonicalSourceRpcPrice` call, in order. */
  canonicalSourceRpcPriceCalls: CanonicalSourceRpcPriceInput[];
}

/** Input of the `getCanonicalSourcePrice` effect. */
export interface CanonicalSourcePriceInput {
  sourceTokenId: string;
  hourMs: number;
  requesterTokenId: string;
}

/** Output of the `getCanonicalSourcePrice` effect (`priceUSD = 0n`: no answer). */
export interface CanonicalSourcePriceOutput {
  priceUSD: bigint;
  sourceHourMs: number;
}

/** Input of the `getCanonicalSourceRpcPrice` effect. */
export interface CanonicalSourceRpcPriceInput {
  sourceTokenId: string;
  hourMs: number;
}

/** Output of the `getCanonicalSourceRpcPrice` effect (`priceUSD = 0n`: no price). */
export interface CanonicalSourceRpcPriceOutput {
  priceUSD: bigint;
  depthUSD: bigint;
  poolAddress: string;
  sourceBlock: number;
  sourceTimestamp: number;
}

/**
 * In-memory handler context covering everything the price refresh touches:
 * Token (get/set), Pool (get), TokenPricingPools (get/set), TokenPriceSnapshot
 * (set, recorded in order), `effect` (getTokenDetails / hasContractBytecode,
 * getCanonicalSourcePrice when `seed.canonicalSourcePrice` answers it and
 * getCanonicalSourceRpcPrice when `seed.canonicalSourceRpcPrice` does; any
 * other effect name is recorded and throws, so a stray RPC in the pricing path
 * fails the test) and `log`.
 *
 * @param seed - Initial entities
 * @param seed.tokens - Tokens to seed
 * @param seed.pools - Pools to seed
 * @param seed.pricingPools - TokenPricingPools rows as `{ tokenId: poolIds }`
 * @param seed.canonicalSourcePrice - Fake `getCanonicalSourcePrice` (absent:
 *   the effect throws like any unexpected effect)
 * @param seed.canonicalSourceRpcPrice - Fake `getCanonicalSourceRpcPrice`; it
 *   may throw, as the effect does while it has no answer (absent: the effect
 *   throws like any unexpected effect)
 * @returns The store and its context
 */
export function createPricingStore(seed: {
  tokens?: Token[];
  pools?: Pool[];
  pricingPools?: Record<string, string[]>;
  canonicalSourcePrice?: (
    input: CanonicalSourcePriceInput,
  ) => CanonicalSourcePriceOutput | Promise<CanonicalSourcePriceOutput>;
  canonicalSourceRpcPrice?: (
    input: CanonicalSourceRpcPriceInput,
  ) => CanonicalSourceRpcPriceOutput | Promise<CanonicalSourceRpcPriceOutput>;
}): PricingStore {
  const tokens = new Map((seed.tokens ?? []).map((t) => [t.id, t]));
  const pools = new Map((seed.pools ?? []).map((p) => [p.id, p]));
  const pricingPools = new Map<string, TokenPricingPools>(
    Object.entries(seed.pricingPools ?? {}).map(([id, list]) => [
      id,
      { id, pools: list },
    ]),
  );
  const snapshots: TokenPriceSnapshot[] = [];
  const effectCalls: string[] = [];
  const canonicalSourcePriceCalls: CanonicalSourcePriceInput[] = [];
  const canonicalSourceRpcPriceCalls: CanonicalSourceRpcPriceInput[] = [];

  const context = {
    Token: {
      get: vi.fn(async (id: string) => tokens.get(id)),
      set: vi.fn((t: Token) => {
        tokens.set(t.id, t);
      }),
    },
    Pool: {
      get: vi.fn(async (id: string) => pools.get(id)),
      set: vi.fn((p: Pool) => {
        pools.set(p.id, p);
      }),
    },
    TokenPricingPools: {
      get: vi.fn(async (id: string) => pricingPools.get(id)),
      set: vi.fn((row: TokenPricingPools) => {
        pricingPools.set(row.id, row);
      }),
    },
    TokenPriceSnapshot: {
      set: vi.fn((s: TokenPriceSnapshot) => {
        snapshots.push(s);
      }),
    },
    effect: vi.fn(async (effect: { name?: string }, input: unknown) => {
      const name = effect?.name ?? "unknown";
      effectCalls.push(name);
      if (name === "getCanonicalSourcePrice" && seed.canonicalSourcePrice) {
        canonicalSourcePriceCalls.push(input as CanonicalSourcePriceInput);
        return seed.canonicalSourcePrice(input as CanonicalSourcePriceInput);
      }
      if (
        name === "getCanonicalSourceRpcPrice" &&
        seed.canonicalSourceRpcPrice
      ) {
        canonicalSourceRpcPriceCalls.push(
          input as CanonicalSourceRpcPriceInput,
        );
        return seed.canonicalSourceRpcPrice(
          input as CanonicalSourceRpcPriceInput,
        );
      }
      if (name === "getTokenDetails") {
        return { name: "Healed", symbol: "HEAL", decimals: 18 };
      }
      if (name === "hasContractBytecode") return { hasCode: true };
      throw new Error(`unexpected effect in pricing path: ${name}`);
    }),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  } as unknown as handlerContext;

  return {
    context,
    tokens,
    pools,
    pricingPools,
    snapshots,
    effectCalls,
    canonicalSourcePriceCalls,
    canonicalSourceRpcPriceCalls,
  };
}
