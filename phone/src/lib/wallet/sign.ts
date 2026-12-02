// Check and sign a send the server built (phase 1: plain sECX on easynet). Never blind: everything shown and signed
// comes from the transaction and its inputs' previous transactions, never from fields the server sends beside them.
// Security's review (gateway/docs/security/reviews/2026-12-01-phone-wallet-phase1.md) sets the rules:
// - versions 1, 2 and 3 only: plain transactions, which sign exactly as Bitcoin's (FreeBank's default, 3, carries a
//   replay byte that signatures leave out: fbtx.ts); credit and BitAsset versions are refused;
// - outputs are exactly the payee, plus at most one change output to this wallet's expected change key; no OP_RETURN;
// - every input spends one of this wallet's scripts, and comes with its full previous transaction, which must hash to
//   the txid it spends (over FreeBank's layout), so a server can't hide a fee;
// - SIGHASH_ALL only, low-S (the library's default).
import { Address, OutScript, SigHash, Transaction } from '@scure/btc-signer';
import type { HDKey } from '@scure/bip32';
import { EASYNET, hex, keyAt, scriptsOf, unhex, type Chain } from './keys';
import { PAYLOAD_VERSIONS, REPLAY_BYTE, REPLAY_VERSION, toBitcoin, toFreeBank, txidOf, versionOf } from './fbtx';

export const SATS = 100_000_000n;
/** The highest fee the phone signs: 0.001 sECX, and 50 sats a byte (easynet's sends pay about 1). */
export const FEE_CAP = 100_000n;
export const FEE_RATE_CAP = 50n;
/** nLockTime below this is a block height; at or above it, a time, which the phone refuses. */
const LOCKTIME_THRESHOLD = 500_000_000;
const SEQUENCES = new Set([0xffffffff, 0xfffffffe, 0xfffffffd]);

export interface Build {
  /** The unsigned transaction, hex. */
  tx: string;
  /** For each input, its previous transaction, hex. */
  prev: string[];
}

/** A key of this wallet: its path and the scripts it can spend. */
export interface OwnKey {
  chain: Chain;
  k: number;
  pub: string; // hex
}

export interface Checked {
  payee: string;
  amount: bigint; // sats to the payee
  change: bigint; // sats back to this wallet
  fee: bigint;
  spent: bigint; // sats taken from this wallet: amount + fee
  tx: Transaction;
  keys: OwnKey[]; // per input
  replay: number | null; // FreeBank's version 3 replay byte, put back when sending
}

/** The output script of an address, or an error in plain words. */
export function payeeScript(address: string): Uint8Array {
  let decoded;
  try {
    decoded = Address(EASYNET).decode(address.trim());
  } catch {
    throw new Error("That isn't a FreeBank easynet address.");
  }
  // freebankd refuses witness v1 outputs (policy.cpp:86): only these kinds can be paid (security's PW-N1).
  if (!['pkh', 'sh', 'wpkh', 'wsh'].includes(decoded.type)) throw new Error("FreeBank can't pay that kind of address.");
  return OutScript.encode(decoded);
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Every script of these keys, by hex, to the key. */
function scriptIndex(keys: OwnKey[]): Map<string, OwnKey> {
  const m = new Map<string, OwnKey>();
  for (const k of keys) for (const s of scriptsOf(unhex(k.pub))) m.set(hex(s), k);
  return m;
}

/**
 * Check what the server built against what the user asked: pay `amount` sats to `payee` (or `'all'`: everything, with
 * no change), change (if any) to `change`.
 * `own` is every key of this wallet the server watches; `tipHeight`, when known, bounds a height locktime. Throws, in
 * plain words, on anything else.
 */
export function check(
  build: Build,
  payee: string,
  amount: bigint | 'all',
  change: OwnKey,
  own: OwnKey[],
  tipHeight?: number,
): Checked {
  const never = 'The server sent a kind of transaction this wallet never signs.';
  let tx: Transaction;
  let replay: number | null;
  try {
    // FreeBank's version 3 carries a replay byte the library doesn't know (fbtx.ts): out to read and sign, back to send.
    // The library refuses versions it doesn't know, and credit versions carry fields it can't read. Unknown outputs
    // are let through here so the output check below refuses them in plain words.
    const fb = toBitcoin(unhex(build.tx));
    replay = fb.replay;
    if (replay !== null && replay !== REPLAY_BYTE) throw new Error(never);
    tx = Transaction.fromRaw(fb.btc, { allowUnknownOutputs: true, allowUnknownVersion: true, allowLegacyWitnessUtxo: true });
  } catch {
    throw new Error(never);
  }
  if (tx.version !== 1 && tx.version !== 2 && tx.version !== REPLAY_VERSION) throw new Error(never);
  if (build.prev.length !== tx.inputsLength) throw new Error("The server didn't send every coin this payment spends.");
  if (tx.inputsLength === 0) throw new Error('The server built a payment that spends nothing.');
  if (tx.lockTime >= LOCKTIME_THRESHOLD || (tipHeight !== undefined && tx.lockTime > tipHeight + 2))
    throw new Error('The server set the payment to wait for a later time.');
  const mine = scriptIndex(own);
  const keys: OwnKey[] = [];
  let spent = 0n;
  for (let i = 0; i < tx.inputsLength; i++) {
    const input = tx.getInput(i);
    if (!SEQUENCES.has(input.sequence ?? 0xffffffff)) throw new Error('The server set the payment to wait for a later time.');
    // The previous transaction must hash, in FreeBank's layout, to the txid this input spends. That's what proves the
    // amount below: a legacy signature doesn't commit to it, so a server could otherwise hide a fee.
    let out: { script?: Uint8Array; amount?: bigint };
    let prevBytes: Uint8Array;
    try {
      prevBytes = unhex(build.prev[i]);
    } catch {
      throw new Error("A coin the server sent doesn't match the payment.");
    }
    const pv = prevBytes.length >= 5 ? versionOf(prevBytes) : 0;
    if (pv >= PAYLOAD_VERSIONS[0] && pv <= PAYLOAD_VERSIONS[1])
      throw new Error("This payment would spend a coin that came from a credit operation. This wallet can't spend those yet.");
    try {
      const pfb = toBitcoin(prevBytes);
      const prev = Transaction.fromRaw(pfb.btc, { allowUnknownOutputs: true, allowUnknownInputs: true, allowUnknownVersion: true });
      // The node hashes a version 3 with its constant replay byte, whatever the wire said.
      if (txidOf(toFreeBank(prev.toBytes(true, false), pfb.replay === null ? null : REPLAY_BYTE)) !== hex(input.txid!)) throw new Error('mismatch');
      out = prev.getOutput(input.index!);
    } catch {
      throw new Error("A coin the server sent doesn't match the payment.");
    }
    if (!out.script || out.amount === undefined) throw new Error("A coin the server sent doesn't match the payment.");
    const key = mine.get(hex(out.script));
    if (!key) throw new Error('The payment spends a coin that isn’t this wallet’s.');
    keys.push(key);
    spent += out.amount;
    const pub = unhex(key.pub);
    const kind = OutScript.decode(out.script).type;
    const utxo = { witnessUtxo: { script: out.script, amount: out.amount } };
    if (kind === 'pkh' || kind === 'wpkh') tx.updateInput(i, utxo);
    else if (kind === 'sh') tx.updateInput(i, { ...utxo, redeemScript: scriptsOf(pub)[1] });
    else throw new Error('The payment spends a coin this wallet can’t sign.');
  }
  const want = payeeScript(payee);
  const changeScript = scriptsOf(unhex(change.pub))[0];
  let toPayee = 0n;
  let back = 0n;
  let payeeOutputs = 0;
  let changeOutputs = 0;
  for (let o = 0; o < tx.outputsLength; o++) {
    const out = tx.getOutput(o);
    if (!out.script || out.amount === undefined) throw new Error('The server built an output this wallet can’t read.');
    if (same(out.script, want)) (toPayee += out.amount), payeeOutputs++;
    else if (same(out.script, changeScript)) (back += out.amount), changeOutputs++;
    else throw new Error('The server added a payment you didn’t ask for.');
  }
  // Send all: one output to the payee, nothing back; the amount is whatever is left after the fee, shown to the user.
  if (payeeOutputs !== 1 || (amount !== 'all' && toPayee !== amount))
    throw new Error('The amount the server built isn’t the amount you asked.');
  if (changeOutputs > 1) throw new Error('The server split the change.');
  if (amount === 'all' && changeOutputs > 0) throw new Error('The server kept some back when you asked to send everything.');
  const fee = spent - toPayee - back;
  if (fee < 0n) throw new Error('The payment pays out more than it spends.');
  // Signed size, roughly: a P2PKH input is at most 148 bytes, an output 34, and 10 more.
  const size = BigInt(tx.inputsLength * 148 + tx.outputsLength * 34 + 10);
  if (fee > FEE_CAP || fee > size * FEE_RATE_CAP) throw new Error(`The fee would be ${fmt(fee)} sECX, above this wallet's limit.`);
  return { payee: payee.trim(), amount: toPayee, change: back, fee, spent: toPayee + fee, tx, keys, replay };
}

/** Sign every input with the wallet's keys; the finished transaction in FreeBank's layout, hex, and its txid worked
 *  out here. */
export function sign(checked: Checked, root: HDKey): { hex: string; txid: string } {
  const { tx, keys } = checked;
  keys.forEach((k, i) => {
    const key = keyAt(root, k.chain, k.k);
    try {
      if (hex(key.publicKey!) !== k.pub) throw new Error('This wallet’s words don’t match its keys.');
      tx.signIdx(key.privateKey!, i, [SigHash.ALL]);
    } finally {
      key.wipePrivateData();
    }
  });
  tx.finalize();
  return {
    hex: hex(toFreeBank(tx.extract(), checked.replay)),
    txid: txidOf(toFreeBank(tx.toBytes(true, false), checked.replay)),
  };
}

/** Sats as sECX, up to 8 decimals, trailing zeros dropped (at least 2). */
export function fmt(sats: bigint): string {
  const neg = sats < 0n;
  const v = neg ? -sats : sats;
  let frac = (v % SATS).toString().padStart(8, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  return `${neg ? '-' : ''}${v / SATS}.${frac}`;
}
