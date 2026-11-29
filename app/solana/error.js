'use client';

export default function SolanaError({ reset }) {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-gray-900 to-black text-white p-4 sm:p-6 max-w-7xl mx-auto">
      <header className="mb-8">
        <h1 className="text-4xl sm:text-5xl font-extrabold bg-gradient-to-r from-cyan via-blue-200 to-purple-200 bg-clip-text text-transparent">VeriYield</h1>
        <p className="text-sm text-cyan-300/70 mt-1">Solana mainnet</p>
      </header>
      <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl max-w-xl">
        <h2 className="text-lg mb-3 text-cyan-300">Something went wrong</h2>
        <p className="text-sm text-gray-300 leading-relaxed">
          The Solana page could not finish loading. Your wallet was not asked to sign or send anything.
        </p>
        <button
          type="button"
          onClick={() => reset()}
          className="mt-5 bg-cyan text-navy text-sm px-5 py-2.5 rounded-xl font-semibold shadow-lg shadow-cyan/40 transition hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-navy"
        >
          Retry
        </button>
      </div>
    </div>
  );
}
