// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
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

describe('Solana tip rows stay block-level', () => {
  it('keeps Portfolio mint, token program, and verified rows as flex blocks', () => {
    const source = readFileSync('app/solana/_components/SolanaPortfolio.js', 'utf8');
    expect(source).toMatch(/<p className="flex flex-wrap items-center break-all text-xs text-gray-200">/);
    expect(source).toMatch(/<p className="flex flex-wrap items-center text-sm text-gray-200">\s*Token program/);
    expect(source).toMatch(/<p className="flex flex-wrap items-center text-sm text-gray-200">\s*\{token\.verified \? 'Verified' : 'Unverified'\}/);
    expect(source).not.toMatch(/<p className="inline-flex flex-wrap items-center/);
    expect(source).toMatch(/<span className="inline-flex items-center rounded-full/);
  });

  it('keeps Kamino preview detail labels and values as flex blocks inside the pair grid', () => {
    const source = readFileSync('app/solana/_components/SolanaKaminoPreview.js', 'utf8');
    expect(source).toMatch(/<dl className="mt-2 grid grid-cols-1 gap-2 min-\[431px\]:grid-cols-2">/);
    expect(source).not.toMatch(/<(dt|dd) className="inline-flex flex-wrap items-center/);
    expect((source.match(/<(dt|dd) className="flex flex-wrap items-center/g) || []).length).toBe(9);
  });
});
