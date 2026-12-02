// wallet-proof.ts: phase 1's signing proof against a real easynet FreeBank node (run with `npx vite-node`).
//   new <wordsfile>                 make test words into <wordsfile> (mode 600) and print receive 0's address
//   keys <wordsfile> <n>            print the first n receive and change public keys, as JSON
//   sign <wordsfile> <buildjson> <payee> <sats>
//                                   check the build {tx, prev[]} as the phone would and print the signed hex
// Test words only: never real ones.
import { readFileSync, writeFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { addressOf, newWords, publicKeys, rootOf, unhex, wipeRoot } from '../src/lib/wallet/keys';
import { check, fmt, sign, type OwnKey } from '../src/lib/wallet/sign';

// Node 18 has no global crypto; the page's libraries take randomness from it, as a browser gives them.
if (!globalThis.crypto) (globalThis as { crypto: unknown }).crypto = webcrypto;

const [cmd, file, ...rest] = process.argv.slice(2);
if (cmd === 'new') {
  writeFileSync(file, newWords() + '\n', { mode: 0o600, flag: 'wx' });
  const root = rootOf(readFileSync(file, 'utf8'));
  console.log(addressOf(unhex(publicKeys(root, 0, 0, 1)[0])));
  wipeRoot(root);
} else if (cmd === 'keys') {
  const root = rootOf(readFileSync(file, 'utf8'));
  const n = Number(rest[0]);
  const r = publicKeys(root, 0, 0, n);
  const c = publicKeys(root, 1, 0, n);
  console.log(JSON.stringify({ receive: r, change: c, addresses: r.map((p) => addressOf(unhex(p))), changeAddresses: c.map((p) => addressOf(unhex(p))) }));
  wipeRoot(root);
} else if (cmd === 'sign') {
  const root = rootOf(readFileSync(file, 'utf8'));
  const build = JSON.parse(readFileSync(rest[0], 'utf8'));
  const n = 5;
  const own: OwnKey[] = [
    ...publicKeys(root, 0, 0, n).map((pub, k) => ({ chain: 0 as const, k, pub })),
    ...publicKeys(root, 1, 0, n).map((pub, k) => ({ chain: 1 as const, k, pub })),
  ];
  const change = own.find((k) => k.chain === 1 && k.k === 0)!;
  const c = check(build, rest[1], BigInt(rest[2]), change, own);
  console.error(`pay ${fmt(c.amount)} to ${c.payee}, change ${fmt(c.change)}, fee ${fmt(c.fee)}`);
  console.log(sign(c, root).hex);
  wipeRoot(root);
} else {
  console.error('usage: new|keys|sign …');
  process.exit(2);
}
