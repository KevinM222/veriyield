import { describe, expect, it } from "vitest";
import { readTestnetVaultDeployment } from "./vaultDeployments";
import {
  AAVE_BASE_SEPOLIA_FAUCET_URL,
  BASE_SEPOLIA_DROPDOWN_HINT,
  CONNECTING_TITLE,
  connectionAttemptInFlight,
  FIRST_RUN_DISMISS_KEY,
  deriveFirstRunSteps,
  firstRunSummary,
  progressFromSteps,
  readFirstRunDismissed,
  readFirstRunProgress,
  shortAddress,
  testUsdcFaucetDetail,
  vaultUsdcAddress,
  writeFirstRunDismissed,
  writeFirstRunProgress,
} from "./firstRun";

const ADDRESS = "0x1111111111111111111111111111111111111111";

function step(model, id) {
  return model.steps.find((item) => item.id === id);
}

function base(overrides = {}) {
  return deriveFirstRunSteps({
    connected: false,
    address: "",
    chainId: null,
    gateEnabled: true,
    readStatus: "off",
    usdcBalance: null,
    allowance: null,
    shares: null,
    activityEntries: [],
    ...overrides,
  });
}

describe("deriveFirstRunSteps", () => {
  it("starts at connect and does not invent a balance", () => {
    const model = base();
    expect(model.steps.map((item) => item.id)).toEqual([
      "connect", "network", "usdc", "deposit", "activity", "redeem",
    ]);
    expect(model.currentId).toBe("connect");
    expect(model.complete).toBe(false);
    expect(step(model, "connect").status).toBe("current");
    expect(step(model, "usdc").status).toBe("upcoming");
    expect(step(model, "usdc").href).toBe(AAVE_BASE_SEPOLIA_FAUCET_URL);
    expect(model.steps.filter((item) => item.status === "done")).toEqual([]);
  });

  it("moves to the network step after the wallet connects", () => {
    const model = base({ connected: true, address: ADDRESS, chainId: 8453, readStatus: "off" });
    expect(step(model, "connect").status).toBe("done");
    expect(model.currentId).toBe("network");
    expect(step(model, "network").status).toBe("current");
    expect(step(model, "usdc").status).toBe("upcoming");
  });

  it("waits on a real USDC read instead of treating a missing balance as zero", () => {
    const loading = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "loading",
    });
    expect(loading.currentId).toBe("usdc");
    expect(step(loading, "usdc").status).toBe("loading");
    expect(step(loading, "usdc").detail).toMatch(/Checking/);
    expect(step(loading, "deposit").status).toBe("upcoming");

    const failed = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "error",
      usdcBalance: null,
    });
    expect(step(failed, "usdc").status).toBe("current");
    expect(step(failed, "usdc").detail).toMatch(/not a zero balance/);
  });

  it("marks test USDC done only from a positive balance, shares, or a real deposit", () => {
    const empty = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 0n,
      allowance: 0n,
      shares: 0n,
    });
    expect(empty.currentId).toBe("usdc");
    expect(step(empty, "usdc").status).toBe("current");
    expect(step(empty, "usdc").hrefLabel).toMatch(/Aave Base Sepolia faucet/);

    const funded = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 2_000_000n,
      allowance: 0n,
      shares: 0n,
    });
    expect(funded.currentId).toBe("deposit");
    expect(step(funded, "usdc").status).toBe("done");
    expect(step(funded, "deposit").detail).toMatch(/approve USDC/i);

    const approved = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 2_000_000n,
      allowance: 5_000_000n,
      shares: 0n,
    });
    expect(step(approved, "deposit").detail).toMatch(/already approved/);
  });

  it("uses shares and the session log for deposit, activity, and redeem", () => {
    const sharesOnly = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 0n,
      shares: 1_000_000n,
      activityEntries: [],
    });
    expect(step(sharesOnly, "usdc").status).toBe("done");
    expect(step(sharesOnly, "deposit").status).toBe("done");
    expect(step(sharesOnly, "deposit").detail).toBe("Your vault shares: 1 vyUSDC-test.");
    expect(step(sharesOnly, "activity").status).toBe("done");
    expect(step(sharesOnly, "activity").detail).toMatch(/this device only/);
    expect(sharesOnly.currentId).toBe("redeem");

    const deposited = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 1n,
      shares: 1n,
      activityEntries: [{ event: "Deposit", detail: "Deposit of 1 USDC." }],
    });
    expect(step(deposited, "activity").status).toBe("done");
    expect(deposited.currentId).toBe("redeem");

    const redeemed = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 1n,
      shares: 0n,
      activityEntries: [
        { event: "Deposit" },
        { event: "Redeem" },
      ],
    });
    expect(redeemed.complete).toBe(true);
    expect(redeemed.currentId).toBeNull();
    expect(redeemed.steps.every((item) => item.status === "done")).toBe(true);
  });

  it("does not keep a Sepolia share count after the wallet leaves that chain", () => {
    const model = base({
      connected: true,
      address: ADDRESS,
      chainId: 137,
      readStatus: "ready",
      usdcBalance: 2_000_000n,
      shares: 1_500_000n,
      sharesFresh: true,
      activityEntries: [{ event: "Deposit" }, { event: "Redeem" }],
    });
    expect(step(model, "network").status).toBe("current");
    expect(step(model, "network").detail).not.toMatch(/This wallet is on Base Sepolia/);
    expect(step(model, "deposit").detail).not.toMatch(/1\.5/);
    expect(step(model, "deposit").detail).not.toMatch(/Your vault shares/);
    expect(step(model, "redeem").detail).not.toMatch(/1\.5/);
    expect(step(model, "redeem").detail).not.toMatch(/Vault shares:/);
    expect(step(model, "usdc").detail).not.toMatch(/Wallet USDC \(Base Sepolia\)/);
    expect(step(model, "redeem").detail).toMatch(/Redeemed/);
  });

  it("keeps a finished redeem marked done if the wallet leaves Base Sepolia", () => {
    const model = base({
      connected: true,
      address: ADDRESS,
      chainId: 1,
      readStatus: "off",
      activityEntries: [{ event: "Deposit" }, { event: "Redeem" }],
    });
    expect(step(model, "network").status).toBe("current");
    expect(step(model, "deposit").status).toBe("done");
    expect(step(model, "redeem").status).toBe("done");
    expect(model.complete).toBe(false);
  });

  it("names a connected wallet and keeps later steps waiting on a real step", () => {
    const model = base({ connected: true, address: ADDRESS, chainId: 1, readStatus: "off" });
    expect(shortAddress(ADDRESS)).toBe("0x11…11");
    expect(step(model, "connect").status).toBe("done");
    expect(step(model, "connect").statusLabel).toBe("Done");
    expect(step(model, "connect").title).toBe("Wallet connected");
    expect(step(model, "connect").detail).toBe("0x11…11");
    expect(firstRunSummary(model)).toBe("Wallet connected (0x11…11). Current step: Pick Base Sepolia.");
    expect(step(model, "network").detail).toBe(BASE_SEPOLIA_DROPDOWN_HINT);
    expect(step(model, "network").detail).not.toMatch(/Switch to Base Sepolia/);
    for (const id of ["usdc", "deposit", "activity", "redeem"]) {
      const item = step(model, id);
      expect(item.status).toBe("upcoming");
      expect(item.statusLabel).toBe("To do");
      expect(item.statusLabel).not.toBe("Later");
      expect(item.detail.length).toBeGreaterThan(0);
      expect(item.waitingOn).toBe("After step 2: Pick Base Sepolia");
    }
  });

  it("says withdraw or redeem and ignores a wagmi status flash with no attempt", () => {
    const model = base();
    expect(step(model, "redeem").title).toBe("Withdraw or redeem");
    expect(step(model, "redeem").detail).toMatch(/withdraw or redeem/i);
    expect(step(model, "redeem").detail).toMatch(/withdraw or redeem in the Testnet vault/);
    expect(step(model, "redeem").detail).toMatch(/Testnet vault/);
    expect(model.steps.map((item) => item.id)).toEqual([
      "connect", "network", "usdc", "deposit", "activity", "redeem",
    ]);
    for (const status of ["connecting", "reconnecting"]) {
      expect(connectionAttemptInFlight({ status })).toBe(false);
      const flashed = base({ status, connected: false, address: "" });
      expect(step(flashed, "connect").title).toBe("Connect a wallet");
      expect(step(flashed, "connect").detail).toBe("Use the connect button in the header.");
      expect(firstRunSummary(flashed)).toBe("Current step: Connect a wallet.");
    }
    const clicking = base({ status: "connecting", userConnect: true });
    expect(step(clicking, "connect").title).toBe(CONNECTING_TITLE);
    const afterProbe = base({ status: "connecting", probeSettled: true });
    expect(step(afterProbe, "connect").title).toBe(CONNECTING_TITLE);
    const duringProbe = base({ status: "connecting", probeSettled: false });
    expect(step(duringProbe, "connect").title).toBe("Connect a wallet");
    const restoring = base({ status: "reconnecting", connector: { id: "injected" } });
    expect(step(restoring, "connect").title).toBe(CONNECTING_TITLE);
  });

  it("shows a connecting wallet instead of a finished connect step", () => {
    const model = base({
      connected: true,
      address: ADDRESS,
      chainId: 8453,
      status: "reconnecting",
    });
    expect(model.currentId).toBe("connect");
    expect(step(model, "connect").title).toBe(CONNECTING_TITLE);
    expect(step(model, "connect").statusLabel).toBe("Now");
    expect(firstRunSummary(model)).toBe("Connecting… check your wallet.");
    expect(step(model, "network").status).toBe("upcoming");
  });

  it("shows real Base Sepolia balances once the reads are ready", () => {
    const empty = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 0n,
      allowance: 0n,
      shares: 0n,
    });
    expect(step(empty, "usdc").detail).toMatch(/Wallet USDC \(Base Sepolia\): 0 USDC\./);
    expect(step(empty, "usdc").href).toBe("https://app.aave.com/faucet/?marketName=proto_base_sepolia_v3");
    expect(step(empty, "usdc").detail).toMatch(/Test Mode/);
    expect(step(empty, "usdc").detail).toMatch(/Not Circle or Coinbase faucets/);
    expect(step(empty, "usdc").detail).toContain(vaultUsdcAddress());
    expect(vaultUsdcAddress()).toBe(readTestnetVaultDeployment().usdc);
    expect(testUsdcFaucetDetail()).toMatch(/Get test USDC from the Aave faucet with Test Mode on/);
    expect(testUsdcFaucetDetail()).toMatch(/Not Circle or Coinbase faucets/);
    expect(step(empty, "deposit").detail).toMatch(/USDC allowance for the vault: 0\./);
    expect(step(empty, "deposit").statusLabel).toBe("To do");
    expect(step(empty, "activity").detail).toMatch(/No deposit is in the activity log yet/);
    expect(step(empty, "redeem").detail).toMatch(/Your vault shares: 0 vyUSDC-test\./);
    expect(step(empty, "redeem").detail).toMatch(/100 bps/);

    const funded = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 2_000_000n,
      allowance: 5_000_000n,
      shares: 1_000_000n,
    });
    expect(step(funded, "usdc").status).toBe("done");
    expect(step(funded, "usdc").detail).toBe("Wallet USDC (Base Sepolia): 2 USDC.");
    expect(step(funded, "deposit").status).toBe("done");
    expect(step(funded, "deposit").detail).toBe("Your vault shares: 1 vyUSDC-test.");
    expect(step(funded, "activity").status).toBe("done");
    expect(step(funded, "activity").detail).toMatch(/this device only/);
    expect(step(funded, "redeem").detail).toMatch(/Your vault shares: 1 vyUSDC-test\./);
  });

  it("keeps activity and redeem done after the log that proved them is cleared", () => {
    const finished = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 5_000_000_000n,
      allowance: 0n,
      shares: 0n,
      activityEntries: [{ event: "Deposit" }, { event: "Redeem" }],
    });
    expect(step(finished, "activity").status).toBe("done");
    expect(step(finished, "redeem").status).toBe("done");
    expect(step(finished, "redeem").detail).toMatch(/Your vault shares: 0 vyUSDC-test\. Redeemed\./);

    const store = new Map();
    const storage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    };
    expect(writeFirstRunProgress(storage, ADDRESS, progressFromSteps(finished))).toBe(true);
    const cleared = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 5_000_000_000n,
      allowance: 0n,
      shares: 0n,
      activityEntries: [],
      remembered: readFirstRunProgress(storage, ADDRESS),
    });
    expect(step(cleared, "deposit").status).toBe("done");
    expect(step(cleared, "activity").status).toBe("done");
    expect(step(cleared, "redeem").status).toBe("done");
    expect(cleared.complete).toBe(true);
    expect(step(cleared, "redeem").detail).toMatch(/Redeemed\./);
    expect(step(cleared, "activity").detail).toBe("The deposit is in the activity log.");

    const other = "0x2222222222222222222222222222222222222222";
    const stranger = base({
      connected: true,
      address: other,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 5_000_000_000n,
      allowance: 0n,
      shares: 0n,
      activityEntries: [],
      remembered: readFirstRunProgress(storage, other),
    });
    expect(step(stranger, "activity").status).not.toBe("done");
    expect(step(stranger, "redeem").status).not.toBe("done");
  });

  it("does not leave step 6 on the pre-redeem instructions while the share read is refreshing", () => {
    const refreshing = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 0n,
      shares: 5_000_000_000n,
      activityEntries: [{ event: "Redeem" }],
      sharesFresh: false,
    });
    expect(step(refreshing, "redeem").status).toBe("done");
    expect(step(refreshing, "redeem").detail).toMatch(/^Redeemed\./);
    expect(step(refreshing, "redeem").detail).not.toMatch(/5000/);
    expect(step(refreshing, "redeem").detail).not.toMatch(/Redeem shares with the max loss/);

    const settled = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      readStatus: "ready",
      usdcBalance: 5_000_000_000n,
      shares: 0n,
      activityEntries: [{ event: "Redeem" }],
      sharesFresh: true,
    });
    expect(step(settled, "redeem").detail).toMatch(/^Your vault shares: 0 vyUSDC-test\. Redeemed\./);
  });

  it("explains an unpublished vault without marking the deposit done", () => {
    const model = base({
      connected: true,
      address: ADDRESS,
      chainId: 84532,
      gateEnabled: false,
      readStatus: "off",
      usdcBalance: 1_000_000n,
      shares: 0n,
    });
    expect(model.currentId).toBe("deposit");
    expect(step(model, "deposit").detail).toMatch(/broadcast/);
  });
});

describe("first-run dismiss storage", () => {
  it("remembers a dismiss and can show the checklist again", () => {
    const store = new Map();
    const storage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    };
    expect(readFirstRunDismissed(storage)).toBe(false);
    expect(readFirstRunDismissed(null)).toBe(false);
    expect(writeFirstRunDismissed(storage, true)).toBe(true);
    expect(storage.getItem(FIRST_RUN_DISMISS_KEY)).toBe("1");
    expect(readFirstRunDismissed(storage)).toBe(true);
    expect(writeFirstRunDismissed(storage, false)).toBe(true);
    expect(readFirstRunDismissed(storage)).toBe(false);
    expect(writeFirstRunDismissed({ getItem() { throw new Error("nope"); } }, true)).toBe(false);
  });
});
