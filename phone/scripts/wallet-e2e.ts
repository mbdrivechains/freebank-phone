// wallet-e2e.ts <server> <wordsfile> <statefile> <step> [args]: phase 1 end to end, as the phone does it, against a
// running fbphoned on easynet (run with `npx vite-node`). Test words only.
//   register [restore]          info (genesis checked), register 5 receive + 5 change keys; token into <statefile>
//   show                        the wallet view: balance, pending, used addresses, transactions
//   send <address> <sats|all>   build on the server, check and sign here, broadcast, txid checked
//   forget                      the server forgets this phone
import { readFileSync, writeFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { publicKeys, rootOf, wipeRoot } from '../src/lib/wallet/keys';
import { check, fmt, sign, type OwnKey } from '../src/lib/wallet/sign';
import { PhoneServer } from '../src/lib/wallet/server';

if (!globalThis.crypto) (globalThis as { crypto: unknown }).crypto = webcrypto;
const [base, wordsFile, stateFile, step, ...args] = process.argv.slice(2);
const N = 5;
const root = rootOf(readFileSync(wordsFile, 'utf8'));
const receive = publicKeys(root, 0, 0, N);
const change = publicKeys(root, 1, 0, N);
const own: OwnKey[] = [
  ...receive.map((pub, k) => ({ chain: 0 as const, k, pub })),
  ...change.map((pub, k) => ({ chain: 1 as const, k, pub })),
];
const token = (() => {
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8')).token as string;
  } catch {
    return undefined;
  }
})();
const server = new PhoneServer(base, token);

async function main() {
  const info = await server.info();
  console.log(`server: easynet, tip ${info.tip}`);
  if (step === 'register') {
    const t = await server.register(receive, change, args[0] === 'restore');
    writeFileSync(stateFile, JSON.stringify({ token: t }), { mode: 0o600 });
    console.log('registered');
  } else if (step === 'show') {
    const w = await server.wallet();
    console.log(`confirmed ${fmt(BigInt(w.confirmed))}, pending ${fmt(BigInt(w.pending))}, used ${w.used.length}`);
    for (const t of w.txs) console.log(`  ${t.category} ${fmt(BigInt(t.sats))} conf ${t.confirmations} ${t.txid.slice(0, 16)}…`);
  } else if (step === 'send') {
    const [to, amount] = [args[0], args[1] === 'all' ? ('all' as const) : BigInt(args[1])];
    // The next unused change key: here simply change 0, as a fresh wallet's.
    const ch = own.find((k) => k.chain === 1 && k.k === 0)!;
    const b = await server.build(to, amount, ch.pub);
    const c = check(b, to, amount, ch, own, b.tip);
    console.log(`shown before Face ID: pay ${fmt(c.amount)} sECX to ${c.payee}, fee ${fmt(c.fee)}, change ${fmt(c.change)}`);
    const s = sign(c, root);
    const txid = await server.broadcast(s.hex, s.txid);
    console.log(`broadcast ${txid}`);
  } else if (step === 'forget') {
    console.log(JSON.stringify(await server.forget()));
  }
}
main()
  .catch((e) => {
    console.error(`refused: ${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => wipeRoot(root));
