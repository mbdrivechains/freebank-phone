// wallet-proof-offline.ts <wordsfile>: sign a made-up spend of each script type (P2PKH, P2WPKH, P2SH-P2WPKH) with the
// phone's code and print, per type, the signed hex plus what freebankd needs to verify it (prevtxs) and the key's WIF.
// Test words only. The node then checks each with signrawtransactionwithkey: no errors means it verifies our signature.
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { Transaction, WIF } from '@scure/btc-signer';
import { EASYNET, hex, keyAt, rootOf, scriptsOf, unhex, wipeRoot } from '../src/lib/wallet/keys';
import { check, sign, type OwnKey } from '../src/lib/wallet/sign';
import { toFreeBank, txidOf } from '../src/lib/wallet/fbtx';

if (!globalThis.crypto) (globalThis as { crypto: unknown }).crypto = webcrypto;
const root = rootOf(readFileSync(process.argv[2], 'utf8'));
const recv = keyAt(root, 0, 0);
const chg = keyAt(root, 1, 0);
const own: OwnKey[] = [
  { chain: 0, k: 0, pub: hex(recv.publicKey!) },
  { chain: 1, k: 0, pub: hex(chg.publicKey!) },
];
const payee = 'XC7QuZpZzHBgHm7BDxgnMpGYVQ2DeXf4AA'; // receive 0 of the proof words: fine for a made-up spend
const out: unknown[] = [];
['pkh', 'wpkh', 'sh-wpkh'].forEach((kind, i) => {
  const script = scriptsOf(recv.publicKey!)[i];
  // A made-up previous transaction paying 0.5 sECX to that script.
  // FreeBank's default version 3, in its layout (the replay byte after nVersion), as its wallets build them.
  const prev = new Transaction({ version: 3, allowUnknownOutputs: true, allowUnknownVersion: true });
  prev.addOutput({ script, amount: 50_000_000n });
  prev.addInput({ txid: new Uint8Array(32).fill(i + 1), index: 0, finalScriptSig: new Uint8Array([0x51]) });
  const prevFb = toFreeBank(prev.toBytes(true, false), 0x3f);
  const prevHex = hex(prevFb);
  const prevId = txidOf(prevFb);
  const spend = new Transaction({ version: 3, allowUnknownVersion: true });
  spend.addInput({ txid: unhex(prevId), index: 0 });
  spend.addOutputAddress(payee, 30_000_000n, EASYNET);
  spend.addOutput({ script: scriptsOf(chg.publicKey!)[0], amount: 19_990_000n });
  const build = { tx: hex(toFreeBank(spend.toBytes(true, false), 0x3f)), prev: [prevHex] };
  const c = check(build, payee, 30_000_000n, own[1], own);
  const signedTx = sign(c, root);
  const signed = signedTx.hex;
  out.push({
    kind,
    signed,
    txid: signedTx.txid,
    prevHex,
    prevtxs: [{ txid: prevId, vout: 0, scriptPubKey: hex(script), amount: 0.5, ...(i === 2 ? { redeemScript: hex(scriptsOf(recv.publicKey!)[1]) } : {}) }],
    wif: WIF(EASYNET).encode(recv.privateKey!),
  });
});
recv.wipePrivateData();
chg.wipePrivateData();
wipeRoot(root);
console.log(JSON.stringify(out));
