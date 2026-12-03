'use client';

import { useState } from 'react';

export function CopyAddressButton({ address }) {
  const [label, setLabel] = useState('Copy');

  async function copyAddress() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setLabel('Copied');
    } catch {
      setLabel('Copy failed');
    }
    window.setTimeout(() => setLabel('Copy'), 2000);
  }

  return (
    <button
      type="button"
      onClick={copyAddress}
      className="min-h-11 min-w-11 shrink-0 rounded-lg px-3 text-sm font-semibold text-cyan hover:text-white"
    >
      {label}
    </button>
  );
}
