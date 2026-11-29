import { SolanaProvider } from './_components/SolanaProvider';

export const metadata = {
  title: 'VeriYield Solana',
  description: 'Connect a Solana wallet and view read-only balances.',
};

export default function SolanaLayout({ children }) {
  return <SolanaProvider>{children}</SolanaProvider>;
}
