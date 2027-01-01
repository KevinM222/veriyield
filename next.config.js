const path = require('path');
const { CONTENT_SECURITY_POLICY_REPORT_ONLY, REPORT_TO_HEADER } = require('./config/securityHeaders');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Keep only the Orca wasm package external so its loader still reads the
  // .wasm beside the Node package. Bundling the Kamino SDKs avoids Vercel's
  // Node require() of rpc-websockets' CJS build, which loads an ESM-only uuid.
  serverExternalPackages: [
    '@orca-so/whirlpools-core',
  ],
  outputFileTracingIncludes: {
    '/api/kamino-positions': ['./node_modules/@orca-so/whirlpools-core/dist/nodejs/**/*'],
    '/api/kamino-simulate': ['./node_modules/@orca-so/whirlpools-core/dist/nodejs/**/*'],
    '/api/solana-vault': ['./node_modules/@orca-so/whirlpools-core/dist/nodejs/**/*'],
    '/api/solana-vault-simulate': ['./node_modules/@orca-so/whirlpools-core/dist/nodejs/**/*'],
    '/api/chain-status': ['./contracts/deployments/**/*'],
  },
  webpack: (config) => {
    config.module.rules.push({
      test: (file) => file === path.join(__dirname, 'app/menuTestnetsData.js'),
      enforce: 'pre',
      use: [path.join(__dirname, 'config/menuTestnetsLoader.js')],
    });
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
    config.watchOptions = {
      ...config.watchOptions,
      ignored: ['**/node_modules/**', '**/programs/**', '**/contracts/out/**'],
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
          {
            key: 'Report-To',
            value: REPORT_TO_HEADER,
          },
        ],
      },
    ];
  },
};

module.exports = nextConfig;
