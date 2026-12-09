'use client';

import { useEffect, useRef, useState } from 'react';
import { clearScheduledCopy, scheduleCopyReset } from '../_lib/copyReset';

export function CopyAddressButton({ address }) {
  const [label, setLabel] = useState('Copy');
  const copyTimer = useRef(0);
  useEffect(() => () => clearScheduledCopy(copyTimer.current, window.clearTimeout), []);

  async function copyAddress() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setLabel('Copied');
    } catch {
      setLabel('Copy failed');
    }
    copyTimer.current = scheduleCopyReset(
      copyTimer.current,
      window.clearTimeout,
      window.setTimeout,
      2000,
      () => setLabel('Copy'),
    );
  }

  return (
    <button
      type="button"
      onClick={copyAddress}
      className="min-h-11 min-w-11 shrink-0 rounded-lg px-3 text-sm font-semibold text-cyan hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
      aria-live="polite"
    >
      {label}
    </button>
  );
}
