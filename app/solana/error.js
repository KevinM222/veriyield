'use client';

export default function SolanaError({ reset }) {
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-gray-900 to-black text-white p-4 sm:p-6 max-w-7xl mx-auto">
      <header className="mb-8">
        <h1 className="text-4xl sm:text-5xl font-extrabold bg-gradient-to-r from-cyan to-blue-400 bg-clip-text text-transparent">VeriYield</h1>
        <p className="text-sm text-cyan/70 mt-1">Solana mainnet</p>
      </header>
      <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan/20 shadow-xl max-w-xl">
        <h2 className="text-lg mb-3 text-cyan">Something went wrong</h2>
        <p className="text-sm text-gray-300 leading-relaxed">
          The Solana page could not finish loading. Your wallet was not asked to sign or send anything.
        </p>
        <button
          type="button"
          onClick={() => reset()}
          className="mt-5 bg-cyan text-navy px-5 py-2.5 rounded-xl font-semibold hover:bg-cyan/90 transition shadow-lg shadow-cyan/30"
        >
          Retry
        </button>
      </div>
    </div>
  );
}
