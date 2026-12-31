import './globals.css';
import { Inter } from 'next/font/google';
import { QueryProvider } from './query-provider';
import { SolanaBetaDisclaimerBanner } from './SolanaBetaDisclaimerBanner';

const inter = Inter({ subsets: ['latin'] });

export const metadata = {
  title: 'VeriYield - Verified SI Agents for Multi-Chain Yield',
  description: 'Preview, not yet live. Planned autonomous Super Intelligence agents for multi-chain yield optimization, secured by Chainlink.',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className="dark">
      <body className={`${inter.className} bg-navy text-white min-h-screen`}>
        <QueryProvider>
          <SolanaBetaDisclaimerBanner />
          {children}
        </QueryProvider>
      </body>
    </html>
  );
}
