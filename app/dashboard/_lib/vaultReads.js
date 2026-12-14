/**
 * Allowance reads live in two queries (the vault panel and the checklist).
 * TanStack Query refetches on document visibility, not on window focus, so a
 * wallet popup can return without either query noticing. The panel also
 * refetches after approve and deposit. The checklist, the portfolio, and the
 * other vault balance lines listen for that.
 */

const listeners = new Set();

export function subscribeVaultReads(listener) {
  if (typeof listener !== "function") return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyVaultReads() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // One listener must not stop the allowance refresh.
    }
  }
}

export function bindRefetchOnWindowFocus(target, refetch) {
  if (!target || typeof target.addEventListener !== "function" || typeof refetch !== "function") {
    return () => {};
  }
  const onFocus = () => {
    try {
      refetch();
    } catch {
      // The last allowance stays on screen.
    }
  };
  target.addEventListener("focus", onFocus);
  return () => target.removeEventListener("focus", onFocus);
}
