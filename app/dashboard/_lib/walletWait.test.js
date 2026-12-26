import { describe, expect, it } from "vitest";
import {
  NO_WALLET_RESPONSE,
  WALLET_REQUEST_TIMEOUT_MS,
  isNoWalletResponse,
  RECEIPT_NOT_CONFIRMED,
  RECEIPT_RECHECK_TIMEOUT_MS,
  isReceiptTimeout,
  retryPlan,
  stalledOwnerChanged,
  waitForReceiptBounded,
  waitForWalletAnswer,
} from "./walletWait";
import { runVaultFlow, txFailureMessage, withdrawFailureMessage } from "./vaultActions";
import {
  WALLET_BAD_AMOUNT,
  WALLET_BAD_AMOUNT_DEPOSIT,
  WALLET_BAD_AMOUNT_REDEEM,
  humanizeWalletError,
} from "./statusCopy";

const HASH = `0x${"ab".repeat(32)}`;
const OWNER = "0x1111111111111111111111111111111111111111";

function fakeClock() {
  let next = 1;
  const timers = new Map();
  return {
    schedule: (fn, ms) => {
      const id = next++;
      timers.set(id, { fn, ms });
      return id;
    },
    cancel: (id) => timers.delete(id),
    fire: () => {
      const entries = [...timers.values()];
      timers.clear();
      for (const entry of entries) entry.fn();
    },
    count: () => timers.size,
    lastMs: () => [...timers.values()].at(-1)?.ms,
  };
}

function fakeDocument() {
  const listeners = new Set();
  return {
    visibilityState: "visible",
    addEventListener: (_event, fn) => listeners.add(fn),
    removeEventListener: (_event, fn) => listeners.delete(fn),
    show() {
      this.visibilityState = "visible";
      for (const fn of listeners) fn();
    },
    hide() {
      this.visibilityState = "hidden";
      for (const fn of listeners) fn();
    },
    listeners: () => listeners.size,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("wallet request timeout", () => {
  it("uses a timeout between 90 and 120 seconds", () => {
    expect(WALLET_REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(90_000);
    expect(WALLET_REQUEST_TIMEOUT_MS).toBeLessThanOrEqual(120_000);
  });

  it("rejects with No response from your wallet when the wallet never answers", async () => {
    const clock = fakeClock();
    const doc = fakeDocument();
    const wallet = deferred();
    const waiting = waitForWalletAnswer(wallet.promise, { target: doc, schedule: clock.schedule, cancel: clock.cancel });
    expect(clock.lastMs()).toBe(WALLET_REQUEST_TIMEOUT_MS);
    clock.fire();
    await expect(waiting).rejects.toSatisfy((error) => isNoWalletResponse(error) && error.message === NO_WALLET_RESPONSE);
    expect(doc.listeners()).toBe(0);
  });

  it("restarts counting when the page becomes visible again", async () => {
    const clock = fakeClock();
    const doc = fakeDocument();
    const wallet = deferred();
    let restarts = 0;
    const schedule = (fn, ms) => {
      restarts += 1;
      return clock.schedule(fn, ms);
    };
    const waiting = waitForWalletAnswer(wallet.promise, { target: doc, schedule, cancel: clock.cancel });
    doc.hide();
    expect(restarts).toBe(1);
    doc.show();
    expect(restarts).toBe(2);
    expect(clock.count()).toBe(1);
    wallet.resolve(HASH);
    await expect(waiting).resolves.toBe(HASH);
    expect(clock.count()).toBe(0);
    expect(doc.listeners()).toBe(0);
  });

  it("passes a wallet rejection through unchanged", async () => {
    const clock = fakeClock();
    const wallet = deferred();
    const waiting = waitForWalletAnswer(wallet.promise, { target: null, schedule: clock.schedule, cancel: clock.cancel });
    wallet.reject(new Error("User rejected the request"));
    await expect(waiting).rejects.toThrow("User rejected the request");
  });

  it("leaves the original request running after the timeout so a late hash can be adopted", async () => {
    const clock = fakeClock();
    const wallet = deferred();
    const waiting = waitForWalletAnswer(wallet.promise, { target: null, schedule: clock.schedule, cancel: clock.cancel });
    clock.fire();
    await expect(waiting).rejects.toSatisfy(isNoWalletResponse);
    wallet.resolve(HASH);
    await expect(wallet.promise).resolves.toBe(HASH);
  });
});

describe("retry plan", () => {
  it("re-checks a known hash instead of resending", () => {
    expect(retryPlan({ hash: HASH, walletPending: false })).toBe("receipt");
    expect(retryPlan({ hash: HASH, walletPending: true })).toBe("receipt");
  });

  it("keeps waiting on an open wallet request that has no hash yet", () => {
    expect(retryPlan({ hash: "", walletPending: true })).toBe("wait");
  });

  it("resets only when nothing is outstanding", () => {
    expect(retryPlan({})).toBe("reset");
    expect(retryPlan({ hash: "0x123", walletPending: false })).toBe("reset");
  });
});

describe("vault flow wallet timeout", () => {
  function input(overrides = {}) {
    return {
      kind: "withdraw",
      needsApprove: false,
      account: OWNER,
      vault: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      functionName: "withdraw",
      args: [25_000_000n, OWNER, OWNER, 0n],
      amountLabel: "25 USDC",
      chainId: () => 84532,
      isAborted: () => false,
      writeContract: async () => HASH,
      waitForReceipt: async () => ({ status: "success", transactionHash: HASH }),
      refreshReads: async () => {},
      onActivity: () => {},
      onPhase: () => {},
      ...overrides,
    };
  }

  it("ends a hung withdraw with No response from your wallet and sends once", async () => {
    const clock = fakeClock();
    const wallet = deferred();
    let sends = 0;
    const phases = [];
    const flow = runVaultFlow(input({
      writeContract: () => {
        sends += 1;
        return waitForWalletAnswer(wallet.promise, { target: null, schedule: clock.schedule, cancel: clock.cancel });
      },
      onPhase: (phase) => phases.push(phase),
    }));
    await tick();
    clock.fire();
    const result = await flow;
    expect(result.ok).toBe(false);
    expect(result.error).toBe(NO_WALLET_RESPONSE);
    expect(sends).toBe(1);
    expect(phases.at(-1)).toBe("");
    wallet.resolve(HASH);
    await expect(wallet.promise).resolves.toBe(HASH);
    expect(sends).toBe(1);
  });

  it("reports a receipt timeout as a network failure the panel can retry", async () => {
    const result = await runVaultFlow(input({
      waitForReceipt: async () => {
        throw new Error("Timed out while waiting for transaction receipt");
      },
    }));
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/network request failed/i);
  });

  it("maps the timeout message without the withdraw revert hint", () => {
    const error = Object.assign(new Error(NO_WALLET_RESPONSE), { code: "WALLET_NO_RESPONSE" });
    expect(txFailureMessage(error, "withdraw")).toBe(NO_WALLET_RESPONSE);
    expect(withdrawFailureMessage(error)).toBe(NO_WALLET_RESPONSE);
  });
});

describe("action-specific BadAmount copy", () => {
  const bad = { message: "execution reverted: BadAmount()" };
  it("tells a deposit to use at least 0.000002 USDC", () => {
    expect(humanizeWalletError(bad, "deposit")).toBe("Deposit at least 0.000002 USDC while the share price is below 1.");
    expect(WALLET_BAD_AMOUNT_DEPOSIT).toBe("Deposit at least 0.000002 USDC while the share price is below 1.");
  });
  it("tells a typed partial redeem to redeem the full share balance", () => {
    expect(humanizeWalletError(bad, "redeem")).toBe("Redeem your full share balance, or a larger share amount.");
    expect(WALLET_BAD_AMOUNT_REDEEM).toBe("Redeem your full share balance, or a larger share amount.");
  });
  it("keeps the withdraw text", () => {
    expect(humanizeWalletError(bad, "withdraw")).toBe(WALLET_BAD_AMOUNT);
    expect(humanizeWalletError(bad)).toBe(WALLET_BAD_AMOUNT);
    expect(withdrawFailureMessage(bad)).toBe(WALLET_BAD_AMOUNT);
  });
  it("uses the action in the vault flow", async () => {
    const base = {
      needsApprove: false,
      account: OWNER,
      vault: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      args: [],
      amountLabel: "1 USDC",
      chainId: () => 84532,
      writeContract: async () => { throw bad; },
      waitForReceipt: async () => ({ status: "success" }),
    };
    const deposit = await runVaultFlow({ ...base, kind: "deposit", functionName: "deposit" });
    const redeem = await runVaultFlow({ ...base, kind: "redeem", functionName: "redeem" });
    expect(deposit.error).toBe(WALLET_BAD_AMOUNT_DEPOSIT);
    expect(redeem.error).toBe(WALLET_BAD_AMOUNT_REDEEM);
  });
});

describe("receipt re-check timeout", () => {
  it("uses a bounded timeout of about 100 seconds", () => {
    expect(RECEIPT_RECHECK_TIMEOUT_MS).toBeGreaterThanOrEqual(90_000);
    expect(RECEIPT_RECHECK_TIMEOUT_MS).toBeLessThanOrEqual(120_000);
  });

  it("ends a receipt that never arrives with a clear not-confirmed error", async () => {
    const clock = fakeClock();
    const receipt = deferred();
    const waiting = waitForReceiptBounded(receipt.promise, { schedule: clock.schedule, cancel: clock.cancel });
    expect(clock.lastMs()).toBe(RECEIPT_RECHECK_TIMEOUT_MS);
    clock.fire();
    await expect(waiting).rejects.toSatisfy((error) => isReceiptTimeout(error) && error.message === RECEIPT_NOT_CONFIRMED);
    expect(RECEIPT_NOT_CONFIRMED).toBe("The transaction is not confirmed yet.");
  });

  it("returns the receipt when it arrives in time", async () => {
    const clock = fakeClock();
    const receipt = deferred();
    const waiting = waitForReceiptBounded(receipt.promise, { schedule: clock.schedule, cancel: clock.cancel });
    receipt.resolve({ status: "success", transactionHash: HASH });
    await expect(waiting).resolves.toEqual({ status: "success", transactionHash: HASH });
    expect(clock.count()).toBe(0);
  });

  it("passes a receipt error through", async () => {
    const clock = fakeClock();
    const receipt = deferred();
    const waiting = waitForReceiptBounded(receipt.promise, { schedule: clock.schedule, cancel: clock.cancel });
    receipt.reject(new Error("rpc down"));
    await expect(waiting).rejects.toThrow("rpc down");
  });

  it("lets Retry re-check the same hash after a timeout, without a send", () => {
    expect(retryPlan({ hash: HASH, walletPending: false })).toBe("receipt");
  });
});

describe("stalled flow owner change", () => {
  const owner = { address: OWNER, chainId: 84532, connected: true };
  it("stays stalled while the same account and network are on screen", () => {
    expect(stalledOwnerChanged(owner, { address: OWNER.toUpperCase().replace("0X", "0x"), chainId: 84532, connected: true })).toBe(false);
  });
  it("clears when the network changes", () => {
    expect(stalledOwnerChanged(owner, { address: OWNER, chainId: 8453, connected: true })).toBe(true);
  });
  it("clears when the account changes or the wallet disconnects", () => {
    expect(stalledOwnerChanged(owner, { address: "0x2222222222222222222222222222222222222222", chainId: 84532, connected: true })).toBe(true);
    expect(stalledOwnerChanged(owner, { address: OWNER, chainId: 84532, connected: false })).toBe(true);
  });
  it("does nothing without a recorded owner", () => {
    expect(stalledOwnerChanged(null, owner)).toBe(false);
  });
});
