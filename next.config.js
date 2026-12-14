/**
 * Report-only Content Security Policy. Browsers log what an enforced policy would block and block nothing.
 * connect-src lists the public RPCs from app/providers.js (viem chain defaults plus the Robinhood RPC),
 * the Base Sepolia reads in app/dashboard/_lib/readKeeper.js, and WalletConnect/Reown and Coinbase Wallet.
 * Solana reads go through same-origin /api routes, so they need only 'self'.
 */
const RPC_ORIGINS = [
  'https://ethereum.reth.rs',
  'https://mainnet.base.org',
  'https://arb1.arbitrum.io',
  'https://mainnet.optimism.io',
  'https://polygon.drpc.org',
  'https://api.avax.network',
  'https://rpc.mainnet.chain.robinhood.com',
  'https://sepolia.base.org',
  'https://base-sepolia-rpc.publicnode.com',
];

// Wallet SDK, Safe and 4byte hosts that the report-only policy flagged for the connect flows.
const EXTRA_CONNECT_ORIGINS = [
  'https://metamask-sdk.api.cx.metamask.io',
  'https://mm-sdk-analytics.api.cx.metamask.io',
  'https://app.safe.global',
  'https://safe-client.safe.global',
  'https://4byte.sourcify.dev',
];

/** Origin of NEXT_PUBLIC_ROBINHOOD_RPC_URL, or '' when it is unset, not https, or not a valid URL (same rule as providers.js). */
function robinhoodRpcOrigin(raw) {
  if (!raw || typeof raw !== 'string') return '';
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'https:' ? url.origin : '';
  } catch {
    return '';
  }
}

const ROBINHOOD_RPC_ORIGIN = robinhoodRpcOrigin(process.env.NEXT_PUBLIC_ROBINHOOD_RPC_URL);

const WALLET_ORIGINS = [
  'https://*.walletconnect.com',
  'https://*.walletconnect.org',
  'wss://*.walletconnect.com',
  'wss://*.walletconnect.org',
  'https://*.reown.com',
  'wss://*.reown.com',
  'https://*.web3modal.org',
  'https://*.web3modal.com',
  'https://*.coinbase.com',
  'wss://*.coinbase.com',
  'https://*.cbwallet.com',
  'wss://*.cbwallet.com',
];

const CONTENT_SECURITY_POLICY_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' ${[...new Set([...RPC_ORIGINS, ...(ROBINHOOD_RPC_ORIGIN ? [ROBINHOOD_RPC_ORIGIN] : []), ...WALLET_ORIGINS, ...EXTRA_CONNECT_ORIGINS])].join(' ')}`,
  "frame-src 'self' https://verify.walletconnect.com https://verify.walletconnect.org https://*.reown.com https://*.coinbase.com https://*.cbwallet.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  webpack: (config) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      '@x402/evm': false,
      '@x402/svm/exact/client': false,
      '@x402/core/client': false,
      '@x402/svm': false,
      fs: false,
      net: false,
      tls: false,
    };
    return config;
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          {
            key: 'Content-Security-Policy-Report-Only',
            value: CONTENT_SECURITY_POLICY_REPORT_ONLY,
          },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
