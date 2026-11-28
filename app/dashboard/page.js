'use client';

import { useState } from 'react';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Shield, Activity, Settings, TrendingUp } from 'lucide-react';

const mockPerformance = [
  { day: 'Day 1', value: 10000 },
  { day: 'Day 7', value: 10120 },
  { day: 'Day 14', value: 10280 },
  { day: 'Day 21', value: 10450 },
  { day: 'Day 30', value: 10620 },
];

const mockActivity = [
  { time: '2h ago', action: 'Monitored yields across Base & Ethereum', detail: 'No rebalance needed. Chainlink Data Streams confirmed rates.' },
  { time: '1d ago', action: 'Initialized SI Agent', detail: 'Risk profile set to Balanced. Guardrails active.' },
  { time: '1d ago', action: 'Verified on-chain', detail: 'CRE consensus report submitted.' },
];

export default function Dashboard() {
  const [risk, setRisk] = useState('Balanced');
  const [showDeposit, setShowDeposit] = useState(false);
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [showGuardrails, setShowGuardrails] = useState(false);

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <header className="flex justify-between items-center mb-8">
        <h1 className="text-3xl font-bold text-cyan">VeriYield Dashboard</h1>
        <ConnectButton />
      </header>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-2 flex items-center gap-2"><TrendingUp size={20} /> Portfolio</h2>
          <p className="text-3xl font-bold">$10,620.00</p>
          <p className="text-green-400">+6.2% (30d) • 8.4% APY</p>
        </div>
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-2 flex items-center gap-2"><Activity size={20} /> SI Agent Status</h2>
          <p className="text-cyan">Active • Monitoring</p>
          <p className="text-sm text-gray-400 mt-2">Chainlink Secured • CRE Verified</p>
        </div>
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-2 flex items-center gap-2"><Shield size={20} /> Risk Profile</h2>
          <p className="text-lg">{risk}</p>
          <button onClick={() => setShowGuardrails(true)} className="text-cyan text-sm mt-2">Adjust Guardrails</button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-4">Performance (30d)</h2>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={mockPerformance}>
              <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
              <XAxis dataKey="day" stroke="#9ca3af" />
              <YAxis stroke="#9ca3af" />
              <Tooltip />
              <Line type="monotone" dataKey="value" stroke="#00f0ff" strokeWidth={2} />
            </LineChart>
          </ResponsiveContainer>
        </div>
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-4">Activity Log</h2>
          <div className="space-y-4">
            {mockActivity.map((item, i) => (
              <div key={i} className="border-b border-gray-800 pb-3">
                <p className="text-sm text-gray-400">{item.time}</p>
                <p className="font-medium">{item.action}</p>
                <p className="text-sm text-gray-300">{item.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="flex gap-4">
        <button onClick={() => setShowDeposit(true)} className="bg-cyan text-navy px-6 py-3 rounded-lg font-semibold">Deposit</button>
        <button onClick={() => setShowWithdraw(true)} className="bg-gray-800 px-6 py-3 rounded-lg font-semibold">Withdraw</button>
      </div>

      {showDeposit && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center">
          <div className="bg-gray-900 p-6 rounded-xl max-w-md w-full">
            <h3 className="text-xl mb-4">Deposit to SI Agent</h3>
            <input type="number" placeholder="Amount (USDC)" className="w-full p-3 bg-gray-800 rounded mb-4" />
            <div className="flex gap-2">
              <button onClick={() => setShowDeposit(false)} className="flex-1 bg-gray-700 py-2 rounded">Cancel</button>
              <button onClick={() => setShowDeposit(false)} className="flex-1 bg-cyan text-navy py-2 rounded">Confirm</button>
            </div>
          </div>
        </div>
      )}

      {showWithdraw && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center">
          <div className="bg-gray-900 p-6 rounded-xl max-w-md w-full">
            <h3 className="text-xl mb-4">Withdraw from SI Agent</h3>
            <input type="number" placeholder="Amount" className="w-full p-3 bg-gray-800 rounded mb-4" />
            <div className="flex gap-2">
              <button onClick={() => setShowWithdraw(false)} className="flex-1 bg-gray-700 py-2 rounded">Cancel</button>
              <button onClick={() => setShowWithdraw(false)} className="flex-1 bg-cyan text-navy py-2 rounded">Confirm</button>
            </div>
          </div>
        </div>
      )}

      {showGuardrails && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center">
          <div className="bg-gray-900 p-6 rounded-xl max-w-md w-full">
            <h3 className="text-xl mb-4">Guardrail Settings</h3>
            <label className="block mb-2">Max Exposure per Protocol (%)</label>
            <input type="number" defaultValue={30} className="w-full p-3 bg-gray-800 rounded mb-4" />
            <label className="block mb-2">Allowed Chains</label>
            <p className="text-sm text-gray-400 mb-4">Base, Ethereum, Arbitrum (CCIP enabled)</p>
            <button onClick={() => setShowGuardrails(false)} className="w-full bg-cyan text-navy py-2 rounded">Save</button>
          </div>
        </div>
      )}
    </div>
  );
}
