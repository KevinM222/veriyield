import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';

test('the dashboard has a main landmark, image alt text, and a favicon', () => {
  const page = readFileSync(new URL('../app/dashboard/page.js', import.meta.url), 'utf8');
  assert.match(page, /<main\b/);
  const header = page.match(/<header className="([^"]+)"/);
  assert.ok(header, 'dashboard header class');
  assert.equal(header[1].includes('sticky'), false);
  assert.doesNotMatch(page, /Live balance/);
  const wallet = readFileSync(new URL('../app/solana/_components/SolanaWalletPicker.js', import.meta.url), 'utf8');
  assert.match(wallet, /alt=\{wallet\.name \? `\$\{wallet\.name\} icon` : "Wallet icon"\}/);
  assert.doesNotMatch(wallet, /alt=""/);
  const favicon = statSync(new URL('../app/favicon.ico', import.meta.url));
  assert.ok(favicon.size > 100);
});
