'use client';

import { useState, useEffect } from 'react';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useAccount, useBalance, useChainId, useReadContracts, useSwitchChain } from 'wagmi';
import { formatUnits } from 'viem';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { Shield, Activity, TrendingUp, Zap, Wallet } from 'lucide-react';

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

const tokensByChain = {
  1: [
    { symbol: 'ETH', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
    { symbol: 'USDT', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
    { symbol: 'DAI', address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', decimals: 18 },
    { symbol: 'WETH', address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', decimals: 18 },
    { symbol: 'LINK', address: '0x514910771AF9Ca656af840dff83E8264EcF986CA', decimals: 18 },
  ],
  8453: [
    { symbol: 'ETH', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
    { symbol: 'USDT', address: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', decimals: 6 },
    { symbol: 'DAI', address: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', decimals: 18 },
    { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
    { symbol: 'cbBTC', address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', decimals: 8 },
  ],
  42161: [
    { symbol: 'ETH', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', decimals: 6 },
    { symbol: 'USDT', address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', decimals: 6 },
    { symbol: 'DAI', address: '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', decimals: 18 },
    { symbol: 'WETH', address: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', decimals: 18 },
    { symbol: 'ARB', address: '0x912CE59144191C1204E64559FE8253a0e49E6548', decimals: 18 },
  ],
  10: [
    { symbol: 'ETH', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', decimals: 6 },
    { symbol: 'USDT', address: '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', decimals: 6 },
    { symbol: 'DAI', address: '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', decimals: 18 },
    { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
    { symbol: 'OP', address: '0x4200000000000000000000000000000000000042', decimals: 18 },
  ],
  137: [
    { symbol: 'MATIC', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', decimals: 6 },
    { symbol: 'USDT', address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', decimals: 6 },
    { symbol: 'DAI', address: '0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063', decimals: 18 },
    { symbol: 'WETH', address: '0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619', decimals: 18 },
    { symbol: 'WMATIC', address: '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270', decimals: 18 },
  ],
  43114: [
    { symbol: 'AVAX', address: null, decimals: 18 },
    { symbol: 'USDC', address: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', decimals: 6 },
    { symbol: 'USDT', address: '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', decimals: 6 },
    { symbol: 'DAI', address: '0xd586E7F844cEa2F87f50152665BCbc2C279D8d70', decimals: 18 },
    { symbol: 'WAVAX', address: '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7', decimals: 18 },
  ],
  // Solana placeholder (chainId 0 for demo)
  0: [
    { symbol: 'SOL', address: null, decimals: 9 },
    { symbol: 'USDC', address: null, decimals: 6 },
    { symbol: 'USDT', address: null, decimals: 6 },
  ],
};

const erc20Abi = [
  {
    constant: true,
    inputs: [{ name: '_owner', type: 'address' }],
    name: 'balanceOf',
    outputs: [{ name: 'balance', type: 'uint256' }],
    type: 'function',
  },
];

export default function Dashboard() {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { data: nativeBalance } = useBalance({ address });
  const { switchChain } = useSwitchChain();
  const [risk, setRisk] = useState('Balanced');
  const [showDeposit, setShowDeposit] = useState(false);
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [showGuardrails, setShowGuardrails] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [depositAsset, setDepositAsset] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [tokenBalances, setTokenBalances] = useState({});
  const [selectedNetwork, setSelectedNetwork] = useState('EVM');

  const chainTokens = tokensByChain[selectedNetwork === 'Solana' ? 0 : chainId] || [];
  const availableAssets = chainTokens.map(t => t.symbol);

  if (depositAsset === '' || !availableAssets.includes(depositAsset)) {
    setDepositAsset(availableAssets[0] || 'USDC');
  }

  const contracts = chainTokens
    .filter(t => t.address)
    .map(t => ({
      address: t.address,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [address],
    }));

  const { data: erc20Data } = useReadContracts({
    contracts,
    query: { enabled: isConnected && !!address && selectedNetwork === 'EVM' },
  });

  useEffect(() => {
    if (!isConnected || !erc20Data || selectedNetwork !== 'EVM') return;
    const bals = {};
    let i = 0;
    chainTokens.forEach(token => {
      if (!token.address) {
        bals[token.symbol] = nativeBalance ? parseFloat(nativeBalance.formatted).toFixed(4) : '0';
      } else if (erc20Data[i]) {
        const raw = erc20Data[i].result;
        bals[token.symbol] = raw ? parseFloat(formatUnits(raw, token.decimals)).toFixed(4) : '0';
        i++;
      }
    });
    setTokenBalances(bals);
  }, [erc20Data, nativeBalance, isConnected, chainTokens, selectedNetwork]);

  const displayBalance = isConnected && nativeBalance && selectedNetwork === 'EVM'
    ? `${parseFloat(nativeBalance.formatted).toFixed(4)} ${nativeBalance.symbol}`
    : selectedNetwork === 'Solana' ? 'Connect Solana wallet' : 'Connect wallet';

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-gray-900 to-black text-white p-4 sm:p-6 max-w-7xl mx-auto">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-8 gap-4">
        <div>
          <h1 className="text-4xl sm:text-5xl font-extrabold bg-gradient-to-r from-cyan-400 via-blue-400 to-purple-500 bg-clip-text text-transparent">VeriYield</h1>
          <p className="text-sm text-cyan-300/70 mt-1">Verified SI Agents for Multi-Chain Yield</p>
        </div>
        <div className="flex items-center gap-3">
          <select
            value={selectedNetwork}
            onChange={(e) => setSelectedNetwork(e.target.value)}
            className="bg-gray-800 border border-cyan-500/40 text-white px-4 py-2 rounded-lg text-sm"
          >
            <option value="EVM">EVM Chains</option>
            <option value="Solana">Solana</option>
          </select>
          <ConnectButton />
        </div>
      </header>

      {feedback && (
        <div className="mb-6 p-4 bg-gradient-to-r from-cyan-500/20 to-blue-500/20 text-cyan-300 rounded-xl text-sm border border-cyan-500/40 flex items-center gap-2">
          <Zap size={16} /> {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
        <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl hover:shadow-cyan-500/20 transition-all duration-300">
          <h2 className="text-lg mb-3 flex items-center gap-2 text-cyan-400"><Wallet size={20} /> Portfolio</h2>
          <p className="text-3xl font-bold text-white">{displayBalance}</p>
          {isConnected && selectedNetwork === 'EVM' && (
            <p className="text-emerald-400 text-sm mt-2 font-medium">Target ~8.4% APY</p>
          )}
          <p className="text-xs text-gray-400 mt-3">{isConnected ? 'Live balance' : 'Wallet not connected'}</p>
        </div>

        <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl hover:shadow-cyan-500/20 transition-all duration-300">
          <h2 className="text-lg mb-3 flex items-center gap-2 text-cyan-400"><Activity size={20} /> SI Agent</h2>
          <p className="text-2xl font-semibold text-cyan-300">Active</p>
          <p className="text-sm text-gray-300 mt-2">Monitoring • Chainlink Secured</p>
          <p className="text-xs text-emerald-400 mt-3">CRE Verified</p>
        </div>

        <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl hover:shadow-cyan-500/20 transition-all duration-300">
          <h2 className="text-lg mb-3 flex items-center gap-2 text-cyan-400"><Shield size={20} /> Risk Profile</h2>
          <p className="text-2xl font-semibold">{risk}</p>
          <button
            type="button"
            onClick={() => {
              setShowGuardrails(!showGuardrails);
              setFeedback(showGuardrails ? 'Guardrails closed' : 'Guardrails opened');
            }}
            className="mt-4 bg-gradient-to-r from-cyan-500 to-blue-500 text-black text-sm px-5 py-2 rounded-lg font-semibold hover:opacity-90 transition"
          >
            Adjust Guardrails
          </button>
          {showGuardrails && (
            <div className="mt-4 p-4 bg-gray-800/90 rounded-xl text-sm border border-cyan-500/30">
              <label className="block mb-1 text-gray-300">Max Exposure (%)</label>
              <input type="number" defaultValue={30} className="w-full p-2 bg-gray-700 rounded mb-2 text-white" />
              <p className="text-xs text-gray-400 mb-3">Base, Ethereum, Arbitrum, Optimism, Polygon, Avalanche, Solana</p>
              <button type="button" onClick={() => { setShowGuardrails(false); setFeedback('Guardrails saved'); }} className="w-full bg-cyan-500 text-black py-2 rounded-lg font-semibold">Save</button>
            </div>
          )}
        </div>
      </div>

      <div className="mb-8">
        <div className="flex flex-col sm:flex-row gap-4">
          <button
            type="button"
            onClick={() => {
              setShowDeposit(!showDeposit);
              setShowWithdraw(false);
              setFeedback(showDeposit ? 'Deposit closed' : 'Deposit opened');
            }}
            className="bg-gradient-to-r from-cyan-400 to-blue-500 text-black px-8 py-4 rounded-xl font-bold text-lg hover:opacity-90 transition shadow-lg shadow-cyan-500/30"
          >
            Deposit
          </button>
          <button
            type="button"
            onClick={() => {
              setShowWithdraw(!showWithdraw);
              setShowDeposit(false);
              setFeedback(showWithdraw ? 'Withdraw closed' : 'Withdraw opened');
            }}
            className="bg-gray-800 hover:bg-gray-700 px-8 py-4 rounded-xl font-bold text-lg transition border border-gray-600"
          >
            Withdraw
          </button>
        </div>

        {showDeposit && (
          <div className="mt-5 p-6 bg-gray-900/90 rounded-2xl border border-cyan-500/40 shadow-2xl">
            <h3 className="text-xl mb-4 font-semibold text-cyan-300">Deposit to SI Agent</h3>
            <label className="block mb-2 text-sm text-gray-300">Asset</label>
            <select value={depositAsset} onChange={(e) => setDepositAsset(e.target.value)} className="w-full p-3 bg-gray-800 rounded-lg mb-4 text-white border border-cyan-500/30">
              {availableAssets.map((asset) => (
                <option key={asset} value={asset}>
                  {asset} {tokenBalances[asset] ? `(${tokenBalances[asset]})` : ''}
                </option>
              ))}
            </select>
            {tokenBalances[depositAsset] && (
              <p className="text-sm text-cyan-400 mb-3">Available: {tokenBalances[depositAsset]} {depositAsset}</p>
            )}
            <input type="number" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder={`Amount (${depositAsset})`} className="w-full p-3 bg-gray-800 rounded-lg mb-4 text-white border border-cyan-500/30" />
            <div className="flex gap-3">
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback('Deposit cancelled'); }} className="flex-1 bg-gray-700 py-3 rounded-lg">Cancel</button>
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback(`Deposit of ${depositAmount || '0'} ${depositAsset} confirmed`); setDepositAmount(''); }} className="flex-1 bg-cyan-500 text-black py-3 rounded-lg font-semibold">Confirm</button>
            </div>
          </div>
        )}

        {showWithdraw && (
          <div className="mt-5 p-6 bg-gray-900/90 rounded-2xl border border-gray-600 shadow-2xl">
            <h3 className="text-xl mb-4 font-semibold">Withdraw from SI Agent</h3>
            <input type="number" value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} placeholder="Amount" className="w-full p-3 bg-gray-800 rounded-lg mb-4 text-white border border-gray-600" />
            <div className="flex gap-3">
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback('Withdraw cancelled'); }} className="flex-1 bg-gray-700 py-3 rounded-lg">Cancel</button>
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback(`Withdraw of ${withdrawAmount || '0'} confirmed`); setWithdrawAmount(''); }} className="flex-1 bg-cyan-500 text-black py-3 rounded-lg font-semibold">Confirm</button>
            </div>
          </div>
        )}
      </div>

      <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl mb-8">
        <h2 className="text-lg mb-4 text-cyan-400">Performance (30d)</h2>
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={mockPerformance}>
            <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
            <XAxis dataKey="day" stroke="#94a3b8" fontSize={12} />
            <YAxis stroke="#94a3b8" fontSize={12} />
            <Tooltip contentStyle={{ backgroundColor: '#0f172a', border: '1px solid #22d3ee', borderRadius: '8px' }} />
            <Line type="monotone" dataKey="value" stroke="#22d3ee" strokeWidth={3} dot={{ fill: '#22d3ee', r: 5 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>

      <div className="bg-gradient-to-br from-gray-900/90 to-slate-800/90 p-6 rounded-2xl border border-cyan-500/20 shadow-xl">
        <h2 className="text-lg mb-4 text-cyan-400">Activity Log</h2>
        <div className="space-y-4">
          {mockActivity.map((item, i) => (
            <div key={i} className="border-b border-gray-700/50 pb-3 last:border-0">
              <p className="text-xs text-gray-500">{item.time}</p>
              <p className="font-medium text-sm mt-1 text-white">{item.action}</p>
              <p className="text-xs text-gray-400 mt-1">{item.detail}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
