import { describe, expect, it } from "vitest";
import {
  AAVE_BASE_SEPOLIA_FAUCET_URL,
  FIRST_RUN_DISMISS_KEY,
  deriveFirstRunSteps,
  readFirstRunDismissed,
  writeFirstRunDismissed,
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
    expect(sharesOnly.currentId).toBe("activity");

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
