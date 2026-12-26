/**
 * Wallet-request timeout for the testnet vault panel.
 *
 * A mobile wallet (Coinbase Wallet on iPhone) can leave the dapp while the
 * user approves, and the answer can be lost. The request promise then never
 * settles and the panel stays pending. This wraps only the wait for the
 * wallet's answer. It never sends, cancels, or replaces a request.
 *
 * The countdown restarts whenever the page becomes visible again, so time
 * spent inside the wallet app does not count against the user.
 */

export const WALLET_REQUEST_TIMEOUT_MS = 100_000;
export const NO_WALLET_RESPONSE = "No response from your wallet.";

export function isNoWalletResponse(error) {
  return Boolean(error && typeof error === "object" && error.code === "WALLET_NO_RESPONSE");
}

function noResponseError() {
  const error = new Error(NO_WALLET_RESPONSE);
  error.code = "WALLET_NO_RESPONSE";
  return error;
}

/**
 * Wait for `promise` (the wallet request).
 * Resolves/rejects with the wallet's own answer.
 * Rejects with WALLET_NO_RESPONSE when the timeout passes while visible.
 * The original promise keeps running after a timeout, so a late answer can
 * still be adopted by the caller through `promise` itself.
 */
export function waitForWalletAnswer(promise, {
  timeoutMs = WALLET_REQUEST_TIMEOUT_MS,
  target = typeof document === "undefined" ? null : document,
  schedule = setTimeout,
  cancel = clearTimeout,
} = {}) {
  return new Promise((resolve, reject) => {
    let done = false;
    let timer = null;
    const cleanup = () => {
      done = true;
      if (timer != null) cancel(timer);
      timer = null;
      if (target && typeof target.removeEventListener === "function") {
        target.removeEventListener("visibilitychange", onVisibility);
      }
    };
    const arm = () => {
      if (done) return;
      if (timer != null) cancel(timer);
      timer = schedule(() => {
        if (done) return;
        cleanup();
        reject(noResponseError());
      }, timeoutMs);
    };
    function onVisibility() {
      if (done) return;
      if (!target || target.visibilityState === "visible") arm();
    }
    if (target && typeof target.addEventListener === "function") {
      target.addEventListener("visibilitychange", onVisibility);
    }
    arm();
    Promise.resolve(promise).then(
      (value) => {
        if (done) return;
        cleanup();
        resolve(value);
      },
      (error) => {
        if (done) return;
        cleanup();
        reject(error);
      },
    );
  });
}

/**
 * What Retry does after a stalled or failed vault flow.
 * - "receipt": a transaction hash is known. Re-check that receipt. Never resend.
 * - "wait": the wallet request is still open and has no hash yet. Keep waiting
 *   for that same request. Never send a second one.
 * - "reset": nothing is outstanding. Clear the notice so the user can try again.
 */
export function retryPlan({ hash = "", walletPending = false } = {}) {
  if (typeof hash === "string" && /^0x[0-9a-fA-F]{64}$/.test(hash)) return "receipt";
  if (walletPending) return "wait";
  return "reset";
}

export const RECEIPT_RECHECK_TIMEOUT_MS = 100_000;
export const RECEIPT_NOT_CONFIRMED = "The transaction is not confirmed yet.";

/**
 * Bound a receipt wait (the re-check after Retry, or a late hash). Resolves
 * with the receipt, rejects with the receipt error, or rejects with
 * RECEIPT_TIMEOUT when the limit passes. Never sends anything.
 */
export function waitForReceiptBounded(promise, {
  timeoutMs = RECEIPT_RECHECK_TIMEOUT_MS,
  schedule = setTimeout,
  cancel = clearTimeout,
} = {}) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = schedule(() => {
      if (done) return;
      done = true;
      const error = new Error(RECEIPT_NOT_CONFIRMED);
      error.code = "RECEIPT_TIMEOUT";
      reject(error);
    }, timeoutMs);
    Promise.resolve(promise).then(
      (value) => {
        if (done) return;
        done = true;
        cancel(timer);
        resolve(value);
      },
      (error) => {
        if (done) return;
        done = true;
        cancel(timer);
        reject(error);
      },
    );
  });
}

export function isReceiptTimeout(error) {
  return Boolean(error && typeof error === "object" && error.code === "RECEIPT_TIMEOUT");
}

/**
 * True when a stalled vault flow belongs to another account, network, or
 * connection state than the one on screen now. The stalled state is then
 * cleared so the buttons are usable again. Nothing is resent.
 */
export function stalledOwnerChanged(owner, current) {
  if (!owner || !current) return false;
  const key = (value) => (typeof value === "string" ? value.toLowerCase() : "");
  return (
    key(owner.address) !== key(current.address)
    || Number(owner.chainId ?? 0) !== Number(current.chainId ?? 0)
    || Boolean(owner.connected) !== Boolean(current.connected)
  );
}
