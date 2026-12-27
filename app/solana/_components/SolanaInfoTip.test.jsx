// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { SolanaInfoTip } from './SolanaInfoTip';

afterEach(() => cleanup());

describe('SolanaInfoTip', () => {
  it('renders a question-mark button described by the glossary line', () => {
    render(createElement(SolanaInfoTip, {
      term: 'APY',
      text: 'APY: estimated yearly return, changes over time.',
    }));
    const tip = screen.getByRole('button', { name: 'What does APY mean?' });
    expect(tip.textContent).toBe('?');
    expect(tip.getAttribute('type')).toBe('button');
    expect(tip.getAttribute('aria-expanded')).toBe('false');
    const describedBy = tip.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy).textContent).toBe('APY: estimated yearly return, changes over time.');
  });

  it('toggles the explanation on tap or click and stays keyboard reachable', () => {
    render(createElement(SolanaInfoTip, {
      term: 'TVL',
      text: 'TVL: total value deposited in this product.',
    }));
    const tip = screen.getByRole('button', { name: 'What does TVL mean?' });
    expect(tip.className).toMatch(/min-h-11/);
    expect(tip.className).toMatch(/min-w-11/);
    fireEvent.click(tip);
    expect(tip.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('note').textContent).toBe('TVL: total value deposited in this product.');
    expect(screen.getByRole('note').className).not.toMatch(/sr-only/);
    tip.focus();
    expect(document.activeElement).toBe(tip);
    fireEvent.click(tip);
    expect(tip.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('note').className).toMatch(/sr-only/);
  });
});
