import { describe, expect, it } from 'vitest';
import {
  EMPTY_DEPOSIT_TOKENS,
  LOADING_MARK,
  UNAVAILABLE_LABEL,
  actionError,
  activityStatusCopy,
  availableAmountText,
  bigintReadLabel,
  confirmButtonLabel,
  confirmButtonName,
  depositTokenHoldCount,
  holdingsMessage,
  humanizeWalletError,
  optionBalanceText,
  portfolioHeadline,
  portfolioHeadlineChoices,
  portfolioStatusLine,
  portfolioVisibleHoldings,
  showNativeNotional,
} from './statusCopy';

const readyZero = { ok: true, raw: 0n, display: '0', decimals: 18 };
const readyOne = { ok: true, raw: 10n ** 18n, display: '1.0000', decimals: 18 };
const failedZero = { ok: false, raw: null, display: '0', decimals: 18 };

describe('portfolio balance labels', () => {
  it('shows a connect prompt, a loading mark, or Unavailable instead of a false zero', () => {
    expect(portfolioHeadline({ connected: false, loading: true, entry: readyZero, symbol: 'ETH' })).toBe('Connect wallet');
    expect(portfolioHeadline({ connected: true, loading: true, entry: failedZero, symbol: 'ETH' })).toBe(LOADING_MARK);
    expect(portfolioHeadline({ connected: true, loading: false, entry: failedZero, symbol: 'ETH' })).toBe(UNAVAILABLE_LABEL);
    expect(portfolioHeadline({ connected: true, loading: false, entry: undefined, symbol: 'ETH' })).toBe(UNAVAILABLE_LABEL);
    expect(portfolioHeadline({ connected: true, loading: false, entry: readyZero, symbol: 'ETH' })).toBe('0 ETH');
    expect(portfolioHeadline({
      connected: true,
      loading: false,
      entry: readyZero,
      symbol: 'POL',
      totalUsd: '$7,500.00',
      usdcText: '7500 USDC',
    })).toBe('$7,500.00');
    expect(portfolioHeadline({
      connected: true,
      loading: false,
      entry: readyZero,
      symbol: 'ETH',
      usdcText: '7500 USDC',
    })).toBe('7500 USDC');
    expect(portfolioHeadline({ connected: true, loading: false, entry: readyOne, symbol: 'ETH', totalUsd: '$7,500.00' })).toBe('1.0000 ETH');
  });

  it('leads with USD or USDC only when a priced token is held, and still lists zero native', () => {
    expect(portfolioHeadlineChoices({
      nativeIsZero: true,
      totalUsd: '$7,500.00',
      usdcText: '7500.0000 USDC',
      heldPriced: true,
    })).toEqual({ totalUsd: '$7,500.00', usdcText: '' });
    expect(portfolioHeadlineChoices({
      nativeIsZero: true,
      totalUsd: '',
      usdcText: '7500.0000 USDC',
      heldPriced: false,
    })).toEqual({ totalUsd: '', usdcText: '7500.0000 USDC' });
    expect(portfolioHeadlineChoices({
      nativeIsZero: true,
      totalUsd: '$0.00',
      usdcText: '',
      heldPriced: false,
    })).toEqual({ totalUsd: '', usdcText: '' });

    const priced = portfolioHeadline({
      connected: true,
      loading: false,
      entry: readyZero,
      symbol: 'ETH',
      totalUsd: '$7,500.00',
    });
    expect(priced).toBe('$7,500.00');
    expect(portfolioVisibleHoldings({
      nativeLine: '0 ETH',
      headline: priced,
      held: [{ symbol: 'USDC', display: '7500.0000' }],
    })).toEqual({
      showNative: true,
      tokens: [{ symbol: 'USDC', display: '7500.0000' }],
    });

    const unpriced = portfolioHeadline({
      connected: true,
      loading: false,
      entry: readyZero,
      symbol: 'ETH',
      usdcText: '7500.0000 USDC',
    });
    expect(portfolioVisibleHoldings({
      nativeLine: '0 ETH',
      headline: unpriced,
      held: [{ symbol: 'USDC', display: '7500.0000' }],
    })).toEqual({ showNative: true, tokens: [] });

    expect(portfolioVisibleHoldings({
      nativeLine: '0 POL',
      headline: '0 POL',
      held: [],
    })).toEqual({ showNative: false, tokens: [] });

    expect(showNativeNotional({
      connected: true,
      supported: true,
      quoteLive: true,
      nativeIsZero: false,
    })).toBe(true);
    expect(showNativeNotional({
      connected: true,
      supported: true,
      quoteLive: true,
      nativeIsZero: true,
    })).toBe(false);
    expect(showNativeNotional({
      connected: false,
      supported: true,
      quoteLive: true,
      nativeIsZero: false,
    })).toBe(false);
  });

  it('keeps a real zero in the amount line and the asset menu', () => {
    expect(availableAmountText({ connected: false, loading: false, entry: readyZero })).toBe('—');
    expect(availableAmountText({ connected: true, loading: true, entry: readyZero })).toBe(LOADING_MARK);
    expect(availableAmountText({ connected: true, loading: false, entry: failedZero })).toBe(UNAVAILABLE_LABEL);
    expect(availableAmountText({ connected: true, loading: false, entry: readyZero })).toBe('0');

    expect(optionBalanceText({ connected: false, loading: false, entry: readyZero })).toBe('');
    expect(optionBalanceText({ connected: true, loading: true, entry: null })).toBe(LOADING_MARK);
    expect(optionBalanceText({ connected: true, loading: false, entry: failedZero })).toBe(UNAVAILABLE_LABEL);
    expect(optionBalanceText({ connected: true, loading: false, entry: readyZero })).toBe('0');
  });

  it('does not call a loading portfolio live', () => {
    expect(portfolioStatusLine({ connected: false, blockedLabel: '', loading: false, balanceOk: false })).toBe('Wallet not connected');
    expect(portfolioStatusLine({ connected: true, blockedLabel: 'Unsupported network', loading: false, balanceOk: false })).toBe('Unsupported network');
    expect(portfolioStatusLine({ connected: true, blockedLabel: '', loading: true, balanceOk: false })).toBe('Loading balance…');
    expect(portfolioStatusLine({ connected: true, blockedLabel: '', loading: false, balanceOk: false })).toBe(UNAVAILABLE_LABEL);
    expect(portfolioStatusLine({ connected: true, blockedLabel: '', loading: false, balanceOk: true })).toBe('Live balance');
  });
});

describe('empty states and prompts', () => {
  it('describes a wallet that holds none of the deposit tokens', () => {
    expect(holdingsMessage({ anyFailed: false, heldCount: 0 })).toBe(EMPTY_DEPOSIT_TOKENS);
    expect(holdingsMessage({ anyFailed: true, heldCount: 0 })).toBe('Some balances are unavailable.');
    expect(holdingsMessage({ anyFailed: false, heldCount: 2 })).toBe('');
    expect(depositTokenHoldCount({ nativeEntry: readyZero, erc20HeldCount: 0 })).toBe(0);
    expect(depositTokenHoldCount({ nativeEntry: failedZero, erc20HeldCount: 0 })).toBe(0);
    expect(depositTokenHoldCount({ nativeEntry: readyOne, erc20HeldCount: 0 })).toBe(1);
  });

  it('asks for a wallet before it asks for an amount', () => {
    expect(actionError({
      kind: 'deposit',
      connected: false,
      supported: true,
      amount: '',
      loading: false,
      balance: null,
    })).toBe('Connect a wallet to deposit.');
    expect(actionError({
      kind: 'withdraw',
      connected: true,
      supported: true,
      amount: '',
      loading: true,
      balance: null,
    })).toBe('Enter an amount.');
    expect(actionError({
      kind: 'deposit',
      connected: true,
      supported: false,
      amount: '1',
      loading: false,
      balance: readyOne,
    })).toBe("This network isn't supported.");
  });

  it('blocks a loaded amount on a failed read and allows a real balance', () => {
    expect(actionError({
      kind: 'deposit',
      connected: true,
      supported: true,
      amount: '1',
      loading: true,
      balance: readyOne,
    })).toBe('Loading balance…');
    expect(actionError({
      kind: 'deposit',
      connected: true,
      supported: true,
      amount: '1',
      loading: false,
      balance: failedZero,
    })).toBe('Balance unavailable.');
    expect(actionError({
      kind: 'withdraw',
      connected: true,
      supported: true,
      amount: '1',
      loading: false,
      balance: readyZero,
    })).toBe('Amount exceeds available balance.');
    expect(actionError({
      kind: 'deposit',
      connected: true,
      supported: true,
      amount: '0.5',
      loading: false,
      balance: readyOne,
    })).toBe('');
  });

  it('labels confirm while disconnected or while a balance is loading', () => {
    expect(confirmButtonLabel({ connected: false, loading: true, blockedMessage: 'Connect a wallet to deposit.' })).toBe('Connect wallet');
    expect(confirmButtonLabel({ connected: true, loading: true, blockedMessage: 'Loading balance…' })).toBe('Loading balance…');
    expect(confirmButtonLabel({ connected: true, loading: true, blockedMessage: 'Enter an amount.' })).toBe('Confirm');
    expect(confirmButtonName('withdraw', 'Confirm')).toBe('Confirm withdrawal');
    expect(confirmButtonName('deposit', 'Loading balance…')).toBe('Loading balance before you deposit.');
  });

  it('separates a disconnected activity log from an empty session', () => {
    expect(activityStatusCopy(false, 3)).toBe('Connect a wallet to see your activity.');
    expect(activityStatusCopy(true, 0)).toBe('No activity yet for this wallet in this session.');
    expect(activityStatusCopy(true, 1)).toBe('');
  });
});

describe('humanizeWalletError', () => {
  it('hides rejection text, hex data, and RPC details', () => {
    const rejected = humanizeWalletError({
      name: 'UserRejectedRequestError',
      shortMessage: 'User rejected the request.',
      message: 'User rejected the request.\n\nDetails: MetaMask Tx Signature: User denied transaction signature.',
      cause: { code: 4001, message: '0xabc' },
    });
    expect(rejected).toBe('Cancelled in your wallet. Nothing was sent.');
    expect(rejected).not.toMatch(/0x|User rejected/i);

    const rpc = humanizeWalletError({
      name: 'HttpRequestError',
      shortMessage: 'HTTP request failed.',
      message: 'HTTP request failed. Status: 429 URL: https://rpc.example',
    });
    expect(rpc).toBe('The network request failed. Try again.');
    expect(rpc).not.toMatch(/https:|429|0x/);

    const hex = humanizeWalletError({
      message: 'execution reverted: 0x08c379a000000000000000000000000000000000',
    });
    expect(hex).toBe('The transaction could not be completed.');
    expect(hex).not.toMatch(/0x|revert/i);

    expect(humanizeWalletError({
      message: 'insufficient funds for gas * price + value',
    })).toBe('This wallet does not have enough funds for this transaction.');
    expect(humanizeWalletError('User rejected the request.')).toBe('Cancelled in your wallet. Nothing was sent.');
    expect(humanizeWalletError({ message: 'execution reverted' })).toBe('The transaction could not be completed.');
    expect(humanizeWalletError({ message: 'execution reverted' })).not.toBe('Cancelled in your wallet. Nothing was sent.');
    expect(humanizeWalletError({
      name: 'SwitchChainError',
      code: 4902,
      message: 'Unrecognized chain',
    })).toBe("Your wallet doesn't have Base Sepolia yet (chain id 84532).");
  });
});

describe('bigintReadLabel', () => {
  const format = (value) => (value === 0n ? '0' : '1.5');

  it('never renders a zero for a read that is still loading or failed', () => {
    expect(bigintReadLabel(undefined, { format })).toBe(LOADING_MARK);
    expect(bigintReadLabel(undefined, { queryError: true, format })).toBe(UNAVAILABLE_LABEL);
    expect(bigintReadLabel({ status: 'failure', error: new Error('0xdead') }, { hasData: true, format })).toBe(UNAVAILABLE_LABEL);
    expect(bigintReadLabel({ status: 'success', result: 0n }, { hasData: true, format })).toBe('0');
    expect(bigintReadLabel({ status: 'success', result: 0n }, { hasData: true, format, zeroMeansUnavailable: true })).toBe(UNAVAILABLE_LABEL);
    expect(bigintReadLabel({ status: 'success', result: 1n }, { hasData: true, format, unit: 'USDC' })).toBe('1.5 USDC');
  });
});
