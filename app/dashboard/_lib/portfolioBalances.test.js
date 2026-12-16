import { describe, expect, it } from "vitest";
import { formatUsd } from "./validateRound";
import { actionError, EMPTY_DEPOSIT_TOKENS, SOME_BALANCES_UNAVAILABLE } from "./statusCopy";
import {
  allListedBalancesZero,
  balanceEntriesFromReads,
  formatBalance,
  holdingsStatusMessage,
  portfolioListedHoldings,
  portfolioNativeSymbol,
  portfolioSnapshotReady,
  readQueryAccount,
} from "./portfolioBalances";
import { withBaseSepoliaAaveTokens } from "./baseSepoliaAaveTokens";
import { portfolioTokensForChain } from "./baseSepoliaPortfolio";

const TOKENS = [
  { symbol: "ETH", address: null, decimals: 18 },
  { symbol: "USDC", address: "0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f", decimals: 6 },
  { symbol: "LINK", address: "0x810d46f9a9027e28f9b01f75e2bdde839da61115", decimals: 18 },
];

describe("portfolio balance rows", () => {
  it("shows the native balance and only the deposit tokens the wallet holds", () => {
    const bySymbol = balanceEntriesFromReads({
      tokens: TOKENS,
      nativeValue: 1_500_000_000_000_000_000n,
      nativeDecimals: 18,
      nativeIsError: false,
      erc20Data: [
        { status: "success", result: 2_500_000n },
        { status: "success", result: 0n },
      ],
      erc20IsError: false,
    });
    expect(bySymbol.ETH).toMatchObject({ ok: true, display: "1.5000", raw: 1_500_000_000_000_000_000n });
    expect(bySymbol.USDC).toMatchObject({ ok: true, display: "2.5000" });
    expect(bySymbol.LINK).toMatchObject({ ok: true, display: "0", raw: 0n });
    const listed = portfolioListedHoldings(TOKENS, bySymbol);
    expect(listed.held).toEqual([{ symbol: "USDC", display: "2.5000" }]);
    expect(holdingsStatusMessage({
      anyFailed: listed.anyFailed,
      heldCount: listed.held.length,
      nativeRaw: bySymbol.ETH.raw,
    })).toBe("");
  });

  it("uses the empty copy when the wallet holds none of the listed tokens", () => {
    const bySymbol = balanceEntriesFromReads({
      tokens: TOKENS,
      nativeValue: 0n,
      nativeDecimals: 18,
      nativeIsError: false,
      erc20Data: [
        { status: "success", result: 0n },
        { status: "success", result: 0n },
      ],
    });
    const listed = portfolioListedHoldings(TOKENS, bySymbol);
    expect(listed.held).toEqual([]);
    expect(holdingsStatusMessage({
      anyFailed: false,
      heldCount: 0,
      nativeRaw: 0n,
    })).toBe(EMPTY_DEPOSIT_TOKENS);
  });

  it("does not call a failed read a zero balance", () => {
    const bySymbol = balanceEntriesFromReads({
      tokens: TOKENS,
      nativeValue: null,
      nativeIsError: true,
      erc20Data: [{ status: "failure" }, { status: "success", result: 1n }],
    });
    expect(bySymbol.ETH.ok).toBe(false);
    expect(bySymbol.USDC.ok).toBe(false);
    expect(bySymbol.USDC.display).toBe("Unavailable");
    const listed = portfolioListedHoldings(TOKENS, bySymbol);
    expect(listed.anyFailed).toBe(true);
    expect(holdingsStatusMessage({ anyFailed: true, heldCount: listed.held.length, nativeRaw: null }))
      .toBe(SOME_BALANCES_UNAVAILABLE);
  });

  it("keeps the deposit-list native name when a balance payload still says MATIC", () => {
    expect(portfolioNativeSymbol("POL", "MATIC")).toBe("POL");
    expect(portfolioNativeSymbol("WPOL", "WMATIC")).toBe("WPOL");
    expect(portfolioNativeSymbol("AVAX", "AVAX")).toBe("AVAX");
    expect(portfolioNativeSymbol("", "ETH")).toBe("ETH");
    expect(portfolioNativeSymbol(undefined, undefined)).toBe("ETH");
  });

  it("floors a balance so the amount on screen can be confirmed", () => {
    expect(formatBalance(999_960n, 6)).toBe("0.9999");
    expect(formatBalance(1_000_050n, 6)).toBe("1.0000");
    expect(formatBalance(1_234_560_000_000_000_000n, 18)).toBe("1.2345");
    expect(formatBalance(99n, 6)).toBe("<0.0001");
    expect(formatBalance(100n, 6)).toBe("0.0001");
    expect(formatBalance(1n, 18)).toBe("<0.0001");
    expect(formatBalance(0n, 18)).toBe("0");
    expect(formatBalance(9_007_199_254_740_993n * 1_000_000n, 6)).toBe("9007199254740993.0000");
    expect(formatBalance(-1n, 6)).toBe(null);

    for (const [raw, decimals] of [
      [999_960n, 6],
      [1_000_050n, 6],
      [1_234_560_000_000_000_000n, 18],
      [100n, 6],
    ]) {
      const display = formatBalance(raw, decimals);
      expect(actionError({
        kind: "deposit",
        connected: true,
        supported: true,
        amount: display,
        loading: false,
        balance: { ok: true, raw, decimals, display },
      })).toBe("");
    }
  });

  it("can price the Base Sepolia list, including WBTC and LINK", () => {
    const tokens = withBaseSepoliaAaveTokens(84532, portfolioTokensForChain(84532, []));
    expect(tokens.some((token) => token.symbol === "WBTC" && token.decimals === 8)).toBe(true);
    expect(tokens.some((token) => token.symbol === "LINK" && token.decimals === 18)).toBe(true);
  });

  it("does not treat another wallet's ready snapshot as this account", () => {
    const ready = {
      chainId: 1,
      address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      status: "ready",
      bySymbol: { ETH: { ok: true, raw: 1n, display: "1.0000", decimals: 18 } },
    };
    expect(portfolioSnapshotReady({
      connected: true,
      portfolioSupported: true,
      snapshot: ready,
      chainId: 1,
      address: "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    })).toBe(true);
    expect(portfolioSnapshotReady({
      connected: true,
      portfolioSupported: true,
      snapshot: ready,
      chainId: 1,
      address: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    })).toBe(false);
    expect(portfolioSnapshotReady({
      connected: true,
      portfolioSupported: true,
      snapshot: ready,
      chainId: 8453,
      address: ready.address,
    })).toBe(false);
    expect(readQueryAccount(["balance", {
      address: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
      chainId: 8453,
    }])).toEqual({
      chainId: 8453,
      address: "0xAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAaAa",
    });
    expect(readQueryAccount(["readContracts", {
      chainId: 1,
      contracts: [{
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        chainId: 1,
        args: ["0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
      }],
    }]).address).toBe("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
  });
});

describe("allListedBalancesZero", () => {
  const tokens = [{ symbol: "ETH", address: null }, { symbol: "USDC", address: "0xusdc" }, { symbol: "WETH", address: "0xweth" }];
  const ok = (raw) => ({ ok: true, raw, display: String(raw) });
  const failed = { ok: false, raw: null, display: "Unavailable" };

  it("is true only when every listed balance was read and is zero", () => {
    expect(allListedBalancesZero(tokens, { ETH: ok(0n), USDC: ok(0n), WETH: ok(0n) }, true)).toBe(true);
  });
  it("is false when any balance is nonzero", () => {
    expect(allListedBalancesZero(tokens, { ETH: ok(1n), USDC: ok(0n), WETH: ok(0n) }, true)).toBe(false);
    expect(allListedBalancesZero(tokens, { ETH: ok(0n), USDC: ok(5n), WETH: ok(0n) }, true)).toBe(false);
  });
  it("is false when any read failed or is missing", () => {
    expect(allListedBalancesZero(tokens, { ETH: failed, USDC: ok(0n), WETH: ok(0n) }, true)).toBe(false);
    expect(allListedBalancesZero(tokens, { ETH: ok(0n), USDC: ok(0n) }, true)).toBe(false);
    expect(allListedBalancesZero(tokens, { ETH: ok(0n), USDC: { ok: true, raw: null }, WETH: ok(0n) }, true)).toBe(false);
  });
  it("is false before balances are ready, or with no token list", () => {
    expect(allListedBalancesZero(tokens, { ETH: ok(0n), USDC: ok(0n), WETH: ok(0n) }, false)).toBe(false);
    expect(allListedBalancesZero([], {}, true)).toBe(false);
    expect(allListedBalancesZero(tokens, undefined, true)).toBe(false);
  });
  it("formats a zero total as $0.00", () => {
    expect(formatUsd(0)).toBe("$0.00");
  });
});
