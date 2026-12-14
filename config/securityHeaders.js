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

/**
 * Origin of NEXT_PUBLIC_ROBINHOOD_RPC_URL, or '' when it should not be trusted. The value is spliced into a CSP
 * header, so it is accepted only when it parses as a URL, uses https, has no username or password, and its hostname
 * is plain letters, digits, dots and hyphens (no wildcards, quotes, semicolons or spaces). An explicit port is fine.
 * Anything else adds nothing, which leaves the built-in Robinhood RPC in place.
 */
function robinhoodRpcOrigin(raw) {
  if (!raw || typeof raw !== 'string') return '';
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:') return '';
    if (url.username || url.password) return '';
    if (!/^[a-z0-9.-]+$/i.test(url.hostname)) return '';
    return url.origin;
  } catch {
    return '';
  }
}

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

// Violation reports go to our own collector (app/api/csp-report). report-uri covers browsers that use the legacy
// directive; report-to names the Report-To group below for browsers that use the Reporting API.
const CSP_REPORT_PATH = '/api/csp-report';
const CSP_REPORT_GROUP = 'csp-endpoint';
const REPORT_TO_HEADER = JSON.stringify({ group: CSP_REPORT_GROUP, max_age: 10886400, endpoints: [{ url: CSP_REPORT_PATH }] });

function buildContentSecurityPolicyReportOnly(robinhoodRpcUrl) {
  const robinhoodOrigin = robinhoodRpcOrigin(robinhoodRpcUrl);
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' ${[...new Set([...RPC_ORIGINS, ...(robinhoodOrigin ? [robinhoodOrigin] : []), ...WALLET_ORIGINS, ...EXTRA_CONNECT_ORIGINS])].join(' ')}`,
    "frame-src 'self' https://verify.walletconnect.com https://verify.walletconnect.org https://*.reown.com https://*.coinbase.com https://*.cbwallet.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `report-uri ${CSP_REPORT_PATH}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ].join('; ');
}

const CONTENT_SECURITY_POLICY_REPORT_ONLY = buildContentSecurityPolicyReportOnly(process.env.NEXT_PUBLIC_ROBINHOOD_RPC_URL);

module.exports = { robinhoodRpcOrigin, buildContentSecurityPolicyReportOnly, CONTENT_SECURITY_POLICY_REPORT_ONLY, REPORT_TO_HEADER, CSP_REPORT_PATH, CSP_REPORT_GROUP };


