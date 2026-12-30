// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const walletState = { address: null };
vi.mock('@solana/react', () => ({
  useSelectedWalletAccount: () => [walletState.address ? { address: walletState.address } : null],
}));
vi.mock('./SolanaProvider', () => ({
  useSolanaSessionReady: () => true,
}));

import { SolanaVault } from './SolanaVault';

afterEach(() => {
  cleanup();
  walletState.address = null;
  vi.unstubAllGlobals();
});

describe('SolanaVault', () => {
  it('shows not deployed yet when the vault env is unset', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      json: async () => ({ ok: true, deployed: false }),
    })));
    render(createElement(SolanaVault));
    expect(await screen.findByText('Not deployed yet')).toBeTruthy();
    expect(screen.getByText('Preview waits until the vault is deployed.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /sign|send/i })).toBeNull();
  });

  it('shows a simulation preview without a sign button', async () => {
    walletState.address = '11111111111111111111111111111111';
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).includes('simulate')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            preview: {
              action: 'deposit',
              amount: '1',
              expected: '1000',
              bound: '995',
              success: true,
              paused: false,
              capUsed: '0',
              depositCap: '1000000',
            },
          }),
        };
      }
      return {
        json: async () => ({
          ok: true,
          deployed: true,
          totalAssets: '0',
          idle: '0',
          kamino: '0',
          sharePrice: 1,
          userShares: '0',
          userValue: '0',
          capUsed: '0',
          depositCap: '1000000',
          paused: false,
        }),
      };
    }));
    render(createElement(SolanaVault));
    expect(await screen.findByText('0.000000 USDC')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Amount (USDC)'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview (simulation only)' }));
    expect(await screen.findByText(/Expected 0.000001000 shares/)).toBeTruthy();
    expect(screen.getByText(/Signing stays off/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Sign$|^Send$/i })).toBeNull();
  });

  it('uses nine share decimals on the redeem amount field', async () => {
    walletState.address = '11111111111111111111111111111111';
    vi.stubGlobal('fetch', vi.fn(async () => ({
      json: async () => ({
        ok: true,
        deployed: true,
        totalAssets: '0',
        idle: '0',
        kamino: '0',
        sharePrice: 1,
        userShares: '0',
        userValue: '0',
        capUsed: '0',
        depositCap: '1000000',
        paused: false,
      }),
    })));
    render(createElement(SolanaVault));
    expect(await screen.findByLabelText('Amount (USDC)')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'redeem' } });
    const input = screen.getByLabelText('Amount (shares)');
    expect(input.getAttribute('step')).toBe('0.000000001');
    expect(input.getAttribute('placeholder')).toBe('Shares, up to 9 decimals');
  });

  it('shows Unavailable when the vault read fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      json: async () => ({ ok: false, error: 'unavailable' }),
    })));
    render(createElement(SolanaVault));
    expect(await screen.findByText('Unavailable')).toBeTruthy();
    expect(screen.queryByText('Not deployed yet')).toBeNull();
  });

  it('clears a preview when the amount changes and ignores a late response', async () => {
    walletState.address = '11111111111111111111111111111111';
    let release;
    const delayed = new Promise((resolve) => {
      release = resolve;
    });
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).includes('simulate')) {
        await delayed;
        return {
          ok: true,
          json: async () => ({
            ok: true,
            preview: {
              action: 'deposit',
              amount: '1',
              expected: '1000',
              bound: '995',
              success: true,
              paused: false,
              capUsed: '0',
              depositCap: '1000000',
            },
          }),
        };
      }
      return {
        json: async () => ({
          ok: true,
          deployed: true,
          totalAssets: '0',
          idle: '0',
          kamino: '0',
          sharePrice: 0.001,
          userShares: '0',
          userValue: '0',
          capUsed: '0',
          depositCap: '1000000',
          paused: false,
        }),
      };
    }));
    render(createElement(SolanaVault));
    expect(await screen.findByLabelText('Amount (USDC)')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Amount (USDC)'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview (simulation only)' }));
    expect(screen.getByRole('button', { name: 'Preview (simulation only)' }).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Amount (USDC)'), { target: { value: '2' } });
    release();
    await delayed;
    expect(screen.queryByText(/Pre-sign review/)).toBeNull();
  });

  it('shows the server error when preview fails', async () => {
    walletState.address = '11111111111111111111111111111111';
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).includes('simulate')) {
        return { ok: false, json: async () => ({ ok: false, error: 'cap exceeded' }) };
      }
      return {
        json: async () => ({
          ok: true,
          deployed: true,
          totalAssets: '0',
          idle: '0',
          kamino: '0',
          sharePrice: 0.001,
          userShares: '0',
          userValue: '0',
          capUsed: '0',
          depositCap: '1000000',
          paused: false,
        }),
      };
    }));
    render(createElement(SolanaVault));
    expect(await screen.findByLabelText('Amount (USDC)')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Amount (USDC)'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview (simulation only)' }));
    expect(await screen.findByText('Preview failed. cap exceeded')).toBeTruthy();
  });
});
