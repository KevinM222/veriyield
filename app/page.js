import Link from 'next/link';

export default function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-8">
      <div className="text-center max-w-3xl">
        <h1 className="text-5xl font-bold mb-4 bg-gradient-to-r from-cyan to-blue-400 bg-clip-text text-transparent">
          VeriYield
        </h1>
        <p className="text-2xl mb-6">Verified SI Agents for Multi-Chain Yield</p>
        <p className="text-lg text-gray-300 mb-8">
          Autonomous Super Intelligence agents that manage capital with Chainlink-verified data, on-chain guardrails, and cross-chain execution via CCIP.
        </p>
        <Link href="/dashboard" className="bg-cyan text-navy font-semibold px-8 py-3 rounded-lg hover:bg-cyan/80 transition">
          Launch Dashboard
        </Link>
      </div>
    </main>
  );
}
