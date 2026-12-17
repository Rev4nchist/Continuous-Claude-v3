// RED stub (card seat-ledger-core): the real ledger replaces this file in the next commit.
import { fileURLToPath } from 'node:url';

export function storeDir() { return ''; }

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.stderr.write('seat-ledger: not built yet\n');
  process.exit(99);
}
