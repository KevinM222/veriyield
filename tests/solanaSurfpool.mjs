// Optional Surfpool smoke. Not part of default npm test.
import { loadSurfpool } from './helpers/surfpool.mjs';

const loaded = await loadSurfpool();
if (!loaded) {
  console.log('surfpool is not installed; skipping');
  process.exit(0);
}

console.log('surfpool is available locally');
if (loaded.cli) {
  console.log(loaded.version || 'surfpool cli');
} else {
  console.log('loaded @solana/surfpool');
}
