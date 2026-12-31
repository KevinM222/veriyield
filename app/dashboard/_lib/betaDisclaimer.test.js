import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BETA_ACK_STORAGE_PREFIX,
  betaAckStorageKey,
  betaDepositChainId,
  isTestnetChainId,
  betaDisclaimerApplies,
  depositBlockedByBetaAck,
  parseBetaDisclaimerFlag,
  readBetaAck,
  writeBetaAck,
} from "./betaDisclaimer";

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value); },
    removeItem: (key) => { delete data[key]; },
    data,
  };
}

const WALLET_A = "0x1111111111111111111111111111111111111111";
const WALLET_B = "0x2222222222222222222222222222222222222222";

describe("beta disclaimer flag", () => {
  it("parses auto, on, off, unset, and garbage", () => {
    expect(parseBetaDisclaimerFlag(undefined)).toBe("auto");
    expect(parseBetaDisclaimerFlag(null)).toBe("auto");
    expect(parseBetaDisclaimerFlag("")).toBe("auto");
    expect(parseBetaDisclaimerFlag("auto")).toBe("auto");
    expect(parseBetaDisclaimerFlag("AUTO")).toBe("auto");
    expect(parseBetaDisclaimerFlag("on")).toBe("on");
    expect(parseBetaDisclaimerFlag("ON")).toBe("on");
    expect(parseBetaDisclaimerFlag("off")).toBe("off");
    expect(parseBetaDisclaimerFlag("maybe")).toBe("auto");
    expect(parseBetaDisclaimerFlag("true")).toBe("auto");
  });

  it("shows the banner on mainnet and when disconnected under auto, and hides it on testnets", () => {
    expect(betaDisclaimerApplies({ flag: "auto", connected: false, chainId: 84532 })).toBe(true);
    expect(betaDisclaimerApplies({ flag: "auto", connected: true, chainId: 84532 })).toBe(false);
    expect(betaDisclaimerApplies({ flag: "auto", connected: true, chainId: 1 })).toBe(true);
    expect(betaDisclaimerApplies({ flag: "auto", connected: true, chainId: 8453 })).toBe(true);
    expect(betaDisclaimerApplies({ flag: "auto", connected: true, chainId: 421614 })).toBe(false);
    expect(betaDisclaimerApplies({ flag: "auto", surface: "solana" })).toBe(true);
  });

  it("on shows everywhere and off hides everywhere", () => {
    expect(betaDisclaimerApplies({ flag: "on", connected: true, chainId: 84532 })).toBe(true);
    expect(betaDisclaimerApplies({ flag: "on", connected: false, chainId: 84532 })).toBe(true);
    expect(betaDisclaimerApplies({ flag: "off", connected: false, chainId: 1 })).toBe(false);
    expect(betaDisclaimerApplies({ flag: "off", surface: "solana" })).toBe(false);
    expect(betaDisclaimerApplies({ flag: "off", connected: true, chainId: 84532 })).toBe(false);
  });

  it("gates deposit until acknowledged, and never gates withdraw", () => {
    expect(depositBlockedByBetaAck({ applies: true, acknowledged: false })).toBe(true);
    expect(depositBlockedByBetaAck({ applies: true, acknowledged: true })).toBe(false);
    expect(depositBlockedByBetaAck({ applies: false, acknowledged: false })).toBe(false);
  });

  it("stores acknowledgement per wallet address", () => {
    const storage = memoryStorage();
    expect(betaAckStorageKey(WALLET_A, 1)).toBe(BETA_ACK_STORAGE_PREFIX + WALLET_A + ":1");
    expect(readBetaAck(WALLET_A, storage, 1)).toBe(false);
    writeBetaAck(WALLET_A, storage, true, 1);
    expect(readBetaAck(WALLET_A, storage, 1)).toBe(true);
    expect(readBetaAck(WALLET_B, storage, 1)).toBe(false);
    writeBetaAck(WALLET_A.toUpperCase().replace("0X", "0x"), storage, true, 1);
    expect(readBetaAck(WALLET_A, storage, 1)).toBe(true);
    writeBetaAck(WALLET_A, storage, false, 1);
    expect(readBetaAck(WALLET_A, storage, 1)).toBe(false);
  });

  it("requires a separate acknowledgement for each chain and ignores legacy wallet-only acknowledgements", () => {
    const storage = memoryStorage({ [BETA_ACK_STORAGE_PREFIX + WALLET_A.toLowerCase()]: "1" });
    expect(readBetaAck(WALLET_A, storage, 1)).toBe(false);
    writeBetaAck(WALLET_A, storage, true, 1);
    expect(readBetaAck(WALLET_A, storage, 1)).toBe(true);
    expect(readBetaAck(WALLET_A, storage, 8453)).toBe(false);
    expect(betaAckStorageKey(WALLET_A, null)).toBeNull();
    expect(writeBetaAck(WALLET_A, storage, true, null)).toBe(false);
  });
});

describe("explicit testnet chain IDs", () => {
  it.each([84532, 421614, 11155420, 11155111, 43113, 80002])("recognizes testnet %i without changing flag behavior", (chainId) => {
    expect(isTestnetChainId(chainId)).toBe(true);
    expect(isTestnetChainId(String(chainId))).toBe(true);
    expect(betaDisclaimerApplies({ flag: "auto", connected: true, chainId })).toBe(false);
    expect(betaDisclaimerApplies({ flag: "auto", connected: false, chainId })).toBe(true);
    expect(betaDisclaimerApplies({ flag: "on", connected: true, chainId })).toBe(true);
    expect(betaDisclaimerApplies({ flag: "off", connected: true, chainId })).toBe(false);
    expect(betaDisclaimerApplies({ flag: "auto", connected: true, chainId, surface: "solana" })).toBe(true);
  });

  it("shows the disclaimer for mainnets and unknown chains", () => {
    for (const chainId of [1, 8453, 10, 137, 42161, 43114, 4663, 999999, null, undefined]) {
      expect(isTestnetChainId(chainId)).toBe(false);
      expect(betaDisclaimerApplies({ flag: "auto", connected: true, chainId })).toBe(true);
    }
  });

  it("does not bundle the full viem chain list on the client", () => {
    const source = readFileSync(new URL("./betaDisclaimer.js", import.meta.url), "utf8");
    expect(source).not.toMatch(/viem\/chains/);
  });
});

describe("deposit acknowledgement chain", () => {
  it("uses the connected chain, the vault manifest, or the mainnet vault", () => {
    expect(betaDepositChainId({ connected: true, chainId: 84532, vaultChainId: 84532 })).toBe(84532);
    expect(betaDepositChainId({ connected: true, chainId: 8453, vaultChainId: 84532 })).toBe(8453);
    expect(betaDepositChainId({ connected: false, chainId: 1, vaultChainId: 84532 })).toBe(84532);
    expect(betaDepositChainId({ connected: true, chainId: 10, vaultChainId: null })).toBe(10);
    expect(betaDepositChainId({ connected: false })).toBeNull();
    expect(betaDepositChainId({ connected: true, chainId: 84532, vaultChainId: "8453" })).toBe(8453);
  });
});

describe("strict chain IDs for beta acknowledgement", () => {
  const invalid = [
    "0x14a34", "0X14A34", "+84532", "-84532", " 84532", "84532 ",
    "84532.0", "8.4532e4", "", "0", 0, -1, 84532.5, NaN, Infinity,
    Number.MAX_SAFE_INTEGER + 1, String(Number.MAX_SAFE_INTEGER + 1),
    [84532], true, {}, 84532n, null, undefined,
  ];

  it("accepts only safe positive integers and decimal strings", () => {
    expect(isTestnetChainId(84532)).toBe(true);
    expect(isTestnetChainId("84532")).toBe(true);
    for (const value of invalid) {
      expect(isTestnetChainId(value)).toBe(false);
      expect(betaDisclaimerApplies({ flag: "auto", connected: true, chainId: value })).toBe(true);
      expect(betaDepositChainId({ connected: true, chainId: value, vaultChainId: 84532 })).toBeNull();
    }
    expect(betaAckStorageKey(WALLET_A, "8453")).toBe("veriyield.betaAck." + WALLET_A + ":8453");
  });

  it("keeps the acknowledgement required when a connected wallet has no loaded chain", () => {
    for (const chainId of [null, undefined, ""]) {
      const resolved = betaDepositChainId({ connected: true, chainId, vaultChainId: 84532 });
      expect(resolved).toBeNull();
      const applies = betaDisclaimerApplies({ flag: "auto", connected: true, chainId: resolved });
      expect(applies).toBe(true);
      const storage = memoryStorage({
        [betaAckStorageKey(WALLET_A, 84532)]: "1",
      });
      expect(depositBlockedByBetaAck({
        applies,
        acknowledged: readBetaAck(WALLET_A, storage, resolved),
      })).toBe(true);
      expect(betaDisclaimerApplies({ flag: "off", connected: true, chainId: resolved })).toBe(false);
    }
  });
});
