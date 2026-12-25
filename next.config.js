const { CONTENT_SECURITY_POLICY_REPORT_ONLY, REPORT_TO_HEADER } = require('./config/securityHeaders');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Keep Kamino/Orca wasm beside the Node package. Bundling rewrites the loader
  // to read the .wasm from the Next chunk directory, where the file is absent.
  serverExternalPackages: [
    '@kamino-finance/klend-sdk',
    '@kamino-finance/scope-sdk',
    '@kamino-finance/kliquidity-sdk',
    '@orca-so/whirlpools-core',
  ],
  outputFileTracingIncludes: {
    '/api/kamino-positions': ['./node_modules/@orca-so/whirlpools-core/dist/nodejs/**/*'],
    '/api/kamino-simulate': ['./node_modules/@orca-so/whirlpools-core/dist/nodejs/**/*'],
  },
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
