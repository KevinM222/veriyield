'use client';

import { useId, useState } from 'react';

export function SolanaInfoTip({ term, text }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const label = typeof term === 'string' && term ? term : 'this term';
  const copy = typeof text === 'string' ? text : '';

  return (
    <span className="inline-flex max-w-full flex-col items-start align-middle">
      <button
        type="button"
        aria-label={`What does ${label} mean?`}
        aria-describedby={id}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-sm font-semibold text-cyan hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan"
      >
        ?
      </button>
      <span
        id={id}
        role="note"
        className={open ? 'max-w-xs text-xs font-normal normal-case tracking-normal text-gray-400' : 'sr-only'}
      >
        {copy}
      </span>
    </span>
  );
}
