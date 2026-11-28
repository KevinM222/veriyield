'use client';

import { useState } from 'react';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Shield, Activity, TrendingUp } from 'lucide-react';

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
  const [feedback, setFeedback] = useState('');

  const handleDeposit = () => {
    setShowDeposit(true);
    setFeedback('Deposit modal opened');
  };

  const handleWithdraw = () => {
    setShowWithdraw(true);
    setFeedback('Withdraw modal opened');
  };

  const handleGuardrails = () => {
    setShowGuardrails(true);
    setFeedback('Guardrails modal opened');
  };

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <header className="flex justify-between items-center mb-8">
        <h1 className="text-3xl font-bold text-cyan">VeriYield Dashboard</h1>
        <ConnectButton />
      </header>

      {feedback && (
        <div className="mb-4 p-3 bg-cyan/20 text-cyan rounded text-sm">{feedback}</div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-2 flex items-center gap-2"><TrendingUp size={20} /> Portfolio</h2>
          <p className="text-3xl font-bold">$10,620.00</p>
          <p className="text-green-400">+6.2% (30d) • 8.4% APY</p>
          <p className="text-xs text-gray-500 mt-1">Demo data (wallet balance not yet wired)</p>
        </div>
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-2 flex items-center gap-2"><Activity size={20} /> SI Agent Status</h2>
          <p className="text-cyan">Active • Monitoring</p>
          <p className="text-sm text-gray-400 mt-2">Chainlink Secured • CRE Verified</p>
        </div>
        <div className="bg-gray-900/50 p-6 rounded-xl border border-gray-800">
          <h2 className="text-xl mb-2 flex items-center gap-2"><Shield size={20} /> Risk Profile</h2>
          <p className="text-lg">{risk}</p>
          <button type="button" onClick={handleGuardrails} className="text-cyan text-sm mt-2 bg-gray-800 px-3 py-1 rounded">Adjust Guardrails</button>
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
        <button type="button" onClick={handleDeposit} className="bg-cyan text-navy px-6 py-3 rounded-lg font-semibold">Deposit</button>
        <button type="button" onClick={handleWithdraw} className="bg-gray-800 px-6 py-3 rounded-lg font-semibold">Withdraw</button>
      </div>

      {showDeposit && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50">
          <div className="bg-gray-900 p-6 rounded-xl max-w-md w-full mx-4">
            <h3 className="text-xl mb-4">Deposit to SI Agent</h3>
            <input type="number" placeholder="Amount (USDC)" className="w-full p-3 bg-gray-800 rounded mb-4 text-white" />
            <div className="flex gap-2">
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback('Deposit cancelled'); }} className="flex-1 bg-gray-700 py-2 rounded">Cancel</button>
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback('Deposit confirmed (demo)'); }} className="flex-1 bg-cyan text-navy py-2 rounded font-semibold">Confirm</button>
            </div>
          </div>
        </div>
      )}

      {showWithdraw && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50">
          <div className="bg-gray-900 p-6 rounded-xl max-w-md w-full mx-4">
            <h3 className="text-xl mb-4">Withdraw from SI Agent</h3>
            <input type="number" placeholder="Amount" className="w-full p-3 bg-gray-800 rounded mb-4 text-white" />
            <div className="flex gap-2">
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback('Withdraw cancelled'); }} className="flex-1 bg-gray-700 py-2 rounded">Cancel</button>
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback('Withdraw confirmed (demo)'); }} className="flex-1 bg-cyan text-navy py-2 rounded font-semibold">Confirm</button>
            </div>
          </div>
        </div>
      )}

      {showGuardrails && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50">
          <div className="bg-gray-900 p-6 rounded-xl max-w-md w-full mx-4">
            <h3 className="text-xl mb-4">Guardrail Settings</h3>
            <label className="block mb-2">Max Exposure per Protocol (%)</label>
            <input type="number" defaultValue={30} className="w-full p-3 bg-gray-800 rounded mb-4 text-white" />
            <label className="block mb-2">Allowed Chains</label>
            <p className="text-sm text-gray-400 mb-4">Base, Ethereum, Arbitrum (CCIP enabled)</p>
            <button type="button" onClick={() => { setShowGuardrails(false); setFeedback('Guardrails saved (demo)'); }} className="w-full bg-cyan text-navy py-2 rounded font-semibold">Save</button>
          </div>
        </div>
      )}
    </div>
  );
}
