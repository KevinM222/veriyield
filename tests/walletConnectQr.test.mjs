import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { create } from 'cuer/QrCode';

// RainbowKit draws the WalletConnect QR with cuer. cuer 0.0.3 asked qr >=0.6 for border 0, which qr rejects
// ("invalid border=0"), so opening the WalletConnect screen crashed the whole page. cuer 0.0.4 fixes it.
const WC_URI = 'wc:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef@2?relay-protocol=irn&symKey=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

test('the QR encoder cuer uses renders a WalletConnect URI without throwing', () => {
  const qr = create(WC_URI, { errorCorrection: 'quartile' });
  assert.ok(qr.edgeLength > 20 && qr.grid.length === qr.edgeLength, 'unexpected QR size');
});

test('the QR renders for every error-correction level cuer accepts', () => {
  for (const errorCorrection of ['low', 'medium', 'quartile', 'high']) {
    assert.doesNotThrow(() => create(WC_URI, { errorCorrection }), errorCorrection);
  }
});

test('the installed cuer is a fixed release and the lockfile pins it', () => {
  const cuer = JSON.parse(readFileSync(new URL('../node_modules/cuer/package.json', import.meta.url), 'utf8'));
  assert.notEqual(cuer.version, '0.0.3', 'cuer 0.0.3 passes border 0 to qr and crashes the WalletConnect screen');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.overrides?.cuer, '0.0.4');
});
