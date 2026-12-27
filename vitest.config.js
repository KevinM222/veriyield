import { transformWithEsbuild } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    {
      name: 'dashboard-jsx-in-js',
      enforce: 'pre',
      async transform(code, id) {
        if ((!id.includes('/app/dashboard/_components/') && !id.includes('/app/solana/_components/')) || !id.endsWith('.js')) return null;
        return transformWithEsbuild(code, id, { loader: 'jsx', jsx: 'automatic' });
      },
    },
  ],
  test: {
    environment: 'node',
    include: [
      'app/api/**/_lib/**/*.test.js',
      'app/dashboard/_lib/**/*.test.js',
      'app/dashboard/_components/**/*.test.jsx',
      'app/solana/_components/**/*.test.jsx',
    ],
  },
});
