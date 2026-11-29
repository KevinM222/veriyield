// Hand-checked Solana mainnet mints. Decimals and token program were read from each
// mint account (getAccountInfo, jsonParsed) on 2026-11-29. Issuer sources are cited below.
// Wrapped SOL (So11111111111111111111111111111111111111112, 9 decimals) is not listed:
// the SOL row is the native lamport balance from getBalance.

export const SOL_DECIMALS = 9;

export const SOLANA_MAINNET_CHAIN = 'solana:mainnet';

export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

export const SOLANA_TOKENS = [
  {
    symbol: 'USDC',
    name: 'USD Coin',
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    decimals: 6,
    program: 'spl-token',
    // https://developers.circle.com/stablecoins/usdc-contract-addresses
  },
  {
    symbol: 'USDT',
    name: 'Tether USD',
    mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    decimals: 6,
    program: 'spl-token',
    // https://tether.to/en/supported-protocols/
  },
  {
    symbol: 'PYUSD',
    name: 'PayPal USD',
    mint: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo',
    decimals: 6,
    program: 'token-2022',
    // https://solana.com/pyusd
  },
  {
    symbol: 'USD1',
    name: 'World Liberty Financial USD',
    mint: 'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB',
    decimals: 6,
    program: 'spl-token',
    // https://docs.worldlibertyfinancial.com/usd1-token/contract-addresses
    // Issuer page lists this mint and says decimals vary by network. The mainnet
    // mint account is SPL Token with 6 decimals.
  },
  {
    symbol: 'JitoSOL',
    name: 'Jito Staked SOL',
    mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
    decimals: 9,
    program: 'spl-token',
    // https://www.jito.network/docs/jitosol/faqs/technical-faqs/
  },
  {
    symbol: 'mSOL',
    name: 'Marinade staked SOL',
    mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
    decimals: 9,
    program: 'spl-token',
    // https://docs.marinade.finance/marinade-protocol/protocol-overview/marinade-liquid/msol-token/
  },
  {
    symbol: 'JUP',
    name: 'Jupiter',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    decimals: 6,
    program: 'spl-token',
    // https://docs.jup.ag/user-docs/more/jup-token/faq
    // https://developers.jup.ag/docs/tokens/verification
  },
];
