import Link from 'next/link';

export default function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-6 sm:p-8 bg-navy">
      <div className="text-center max-w-3xl">
        <h1 className="text-4xl sm:text-5xl font-bold mb-4 bg-gradient-to-r from-cyan to-blue-400 bg-clip-text text-transparent">
          VeriYield
        </h1>
        <p className="text-xl sm:text-2xl mb-6 text-white">Verified SI Agents for Multi-Chain Yield</p>
        <p className="text-base sm:text-lg text-gray-300 mb-10 leading-relaxed">
          Autonomous Super Intelligence agents that manage capital with Chainlink-verified data, on-chain guardrails, and cross-chain execution via CCIP.
        </p>
        <div className="flex flex-col items-center justify-center gap-4 sm:flex-row">
          <Link
            href="/dashboard"
            className="inline-block bg-cyan text-navy font-bold text-lg px-10 py-4 rounded-xl hover:bg-cyan/90 active:scale-95 transition shadow-lg shadow-cyan/30"
          >
            Launch Dashboard
          </Link>
          <Link href="/solana" className="text-lg font-semibold text-cyan hover:text-white transition">
            Solana
          </Link>
        </div>
      </div>
    </main>
  );
}
