export default function Dashboard() {
  return (
    <div className="p-6 max-w-6xl mx-auto">
      <header className="flex justify-between items-center mb-8">
        <h1 className="text-3xl font-bold text-cyan">VeriYield Dashboard</h1>
        <button className="bg-cyan text-navy px-4 py-2 rounded">Connect Wallet</button>
      </header>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-2">Portfolio</h2>
          <p className="text-3xl font-bold">$0.00</p>
          <p className="text-green-400">+0.00% APY</p>
        </div>
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-2">SI Agent Status</h2>
          <p className="text-cyan">Active • Monitoring</p>
          <p className="text-sm text-gray-400 mt-2">Chainlink Secured</p>
        </div>
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-2">Risk Profile</h2>
          <p>Conservative</p>
        </div>
      </div>
      <div className="mt-8 bg-gray-900/50 p-6 rounded-xl border border-gray-800">
        <h2 className="text-xl mb-4">Activity Log</h2>
        <p className="text-gray-400">Agent initialized. Awaiting deposit.</p>
      </div>
    </div>
  );
}
