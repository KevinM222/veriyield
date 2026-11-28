'use client';

import { useState, useEffect } from 'react';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useAccount, useBalance, useChainId, useReadContracts } from 'wagmi';
import { formatUnits } from 'viem';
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
  const [risk, setRisk] = useState('Balanced');
  const [showDeposit, setShowDeposit] = useState(false);
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [showGuardrails, setShowGuardrails] = useState(false);
  const [feedback, setFeedback] = useState('Interactive mode active');
  const [depositAmount, setDepositAmount] = useState('');
  const [depositAsset, setDepositAsset] = useState('');
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [tokenBalances, setTokenBalances] = useState({});

  const chainTokens = tokensByChain[chainId] || [];
  const availableAssets = chainTokens.map(t => t.symbol);

  if (depositAsset === '' || !availableAssets.includes(depositAsset)) {
    setDepositAsset(availableAssets[0] || 'USDC');
  }

  // Fetch ERC-20 balances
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
    query: { enabled: isConnected && !!address },
  });

  useEffect(() => {
    if (!isConnected || !erc20Data) return;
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
  }, [erc20Data, nativeBalance, isConnected, chainTokens]);

  const displayBalance = isConnected && nativeBalance
    ? `${parseFloat(nativeBalance.formatted).toFixed(4)} ${nativeBalance.symbol}`
    : 'Connect wallet for live balance';

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto">
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-4">
        <h1 className="text-2xl sm:text-3xl font-bold text-cyan">VeriYield Dashboard</h1>
        <ConnectButton />
      </header>

      <div className="mb-4 p-3 bg-cyan/20 text-cyan rounded text-sm border border-cyan/30">{feedback}</div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <div className="bg-gray-900/50 p-5 rounded-xl border border-gray-800">
          <h2 className="text-lg mb-2 flex items-center gap-2"><TrendingUp size={18} /> Portfolio</h2>
          <p className="text-2xl font-bold">{displayBalance}</p>
          {isConnected ? (
            <p className="text-green-400 text-sm">Target: ~8.4% APY</p>
          ) : (
            <p className="text-green-400 text-sm">+6.2% (30d) • 8.4% APY <span className="text-yellow-400 text-xs">(projected)</span></p>
          )}
          <p className="text-xs text-gray-400 mt-2">
            {isConnected ? 'Live native balance' : 'Connect to see real balance'}
          </p>
        </div>
        <div className="bg-gray-900/50 p-5 rounded-xl border border-gray-800">
          <h2 className="text-lg mb-2 flex items-center gap-2"><Activity size={18} /> SI Agent Status</h2>
          <p className="text-cyan">Active • Monitoring</p>
          <p className="text-sm text-gray-400 mt-1">Chainlink Secured • CRE Verified</p>
        </div>
        <div className="bg-gray-900/50 p-5 rounded-xl border border-gray-800">
          <h2 className="text-lg mb-2 flex items-center gap-2"><Shield size={18} /> Risk Profile</h2>
          <p className="text-lg">{risk}</p>
          <button
            type="button"
            onClick={() => {
              setShowGuardrails(!showGuardrails);
              setFeedback(showGuardrails ? 'Guardrails closed' : 'Guardrails opened');
            }}
            className="mt-2 bg-cyan text-navy text-sm px-4 py-2 rounded font-semibold hover:bg-cyan/90"
          >
            Adjust Guardrails
          </button>
          {showGuardrails && (
            <div className="mt-4 p-4 bg-gray-800 rounded-lg text-sm">
              <p className="font-medium mb-2">Guardrail Settings</p>
              <label className="block mb-1">Max Exposure (%)</label>
              <input type="number" defaultValue={30} className="w-full p-2 bg-gray-700 rounded mb-2 text-white text-sm" />
              <p className="text-xs text-gray-400 mb-2">Allowed: Base, Ethereum, Arbitrum, Optimism, Polygon, Avalanche</p>
              <button type="button" onClick={() => { setShowGuardrails(false); setFeedback('Guardrails saved'); }} className="w-full bg-cyan text-navy py-1 rounded text-sm font-semibold">Save</button>
            </div>
          )}
        </div>
      </div>

      <div className="mb-6">
        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={() => {
              setShowDeposit(!showDeposit);
              setShowWithdraw(false);
              setFeedback(showDeposit ? 'Deposit closed' : 'Deposit opened');
            }}
            className="bg-cyan text-navy px-6 py-3 rounded-lg font-semibold hover:bg-cyan/90"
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
            className="bg-gray-800 px-6 py-3 rounded-lg font-semibold hover:bg-gray-700"
          >
            Withdraw
          </button>
        </div>

        {showDeposit && (
          <div className="mt-4 p-5 bg-gray-900/70 rounded-xl border border-cyan/30">
            <h3 className="text-lg mb-3">Deposit to SI Agent</h3>
            <p className="text-xs text-gray-400 mb-3">Available balances shown for tokens you hold</p>
            <label className="block mb-1 text-sm">Asset</label>
            <select value={depositAsset} onChange={(e) => setDepositAsset(e.target.value)} className="w-full p-3 bg-gray-800 rounded mb-3 text-white">
              {availableAssets.map((asset) => (
                <option key={asset} value={asset}>
                  {asset} {tokenBalances[asset] ? `(${tokenBalances[asset]})` : ''}
                </option>
              ))}
            </select>
            {tokenBalances[depositAsset] && (
              <p className="text-xs text-cyan mb-2">Available: {tokenBalances[depositAsset]} {depositAsset}</p>
            )}
            <input type="number" value={depositAmount} onChange={(e) => setDepositAmount(e.target.value)} placeholder={`Amount (${depositAsset})`} className="w-full p-3 bg-gray-800 rounded mb-3 text-white" />
            <div className="flex gap-2">
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback('Deposit cancelled'); }} className="flex-1 bg-gray-700 py-2 rounded">Cancel</button>
              <button type="button" onClick={() => { setShowDeposit(false); setFeedback(`Deposit of ${depositAmount || '0'} ${depositAsset} confirmed (demo)`); setDepositAmount(''); }} className="flex-1 bg-cyan text-navy py-2 rounded font-semibold">Confirm</button>
            </div>
          </div>
        )}

        {showWithdraw && (
          <div className="mt-4 p-5 bg-gray-900/70 rounded-xl border border-gray-700">
            <h3 className="text-lg mb-3">Withdraw from SI Agent</h3>
            <input type="number" value={withdrawAmount} onChange={(e) => setWithdrawAmount(e.target.value)} placeholder="Amount" className="w-full p-3 bg-gray-800 rounded mb-3 text-white" />
            <div className="flex gap-2">
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback('Withdraw cancelled'); }} className="flex-1 bg-gray-700 py-2 rounded">Cancel</button>
              <button type="button" onClick={() => { setShowWithdraw(false); setFeedback(`Withdraw of ${withdrawAmount || '0'} confirmed (demo)`); setWithdrawAmount(''); }} className="flex-1 bg-cyan text-navy py-2 rounded font-semibold">Confirm</button>
            </div>
          </div>
        )}
      </div>

      <div className="bg-gray-900/50 p-5 rounded-xl border border-gray-800 mb-6">
        <h2 className="text-lg mb-3">{isConnected ? 'Performance (30d)' : 'Performance (30d) — Projected'}</h2>
        <ResponsiveContainer width="100%" height={200}>
          <LineChart data={mockPerformance}>
            <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
            <XAxis dataKey="day" stroke="#9ca3af" fontSize={12} />
            <YAxis stroke="#9ca3af" fontSize={12} />
            <Tooltip contentStyle={{ backgroundColor: '#1f2937', border: '1px solid #374151' }} />
            <Line type="monotone" dataKey="value" stroke="#00f0ff" strokeWidth={2} dot={{ fill: '#00f0ff' }} />
          </LineChart>
        </ResponsiveContainer>
      </div>

      <div className="bg-gray-900/50 p-5 rounded-xl border border-gray-800">
        <h2 className="text-lg mb-3">Activity Log</h2>
        <div className="space-y-3">
          {mockActivity.map((item, i) => (
            <div key={i} className="border-b border-gray-800 pb-2">
              <p className="text-xs text-gray-400">{item.time}</p>
              <p className="font-medium text-sm">{item.action}</p>
              <p className="text-xs text-gray-300">{item.detail}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
