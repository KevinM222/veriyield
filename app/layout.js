import './globals.css';
import { Inter } from 'next/font/google';
import { Providers } from './providers';

const inter = Inter({ subsets: ['latin'] });

export const metadata = {
  title: 'VeriYield - Verified SI Agents for Multi-Chain Yield',
  description: 'Autonomous Super Intelligence agents for multi-chain yield optimization, secured by Chainlink. Preview, not yet live.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className="dark">
      <body className={`${inter.className} bg-navy text-white min-h-screen`}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
