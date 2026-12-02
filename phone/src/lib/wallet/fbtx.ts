// FreeBank's layout for plain transactions (freebank src/primitives/transaction.h): a version 3 transaction carries
// one replay byte (0x3f) right after nVersion, which Bitcoin's layout doesn't have. FreeBank's default version is 3
// (CTransaction::CURRENT_VERSION), so every plain payment its wallets build has it.
// - Signatures leave the byte out: the legacy and BIP143 digests serialise nVersion and go straight on
//   (script/interpreter.cpp:1128, 1235), so a version 3 payment signs exactly as Bitcoin's.
// - The txid keeps it: GetHash serialises the transaction in FreeBank's layout, without witnesses.
// So the phone takes the byte out to read and sign with a Bitcoin library, puts it back to send, and works out txids
// over FreeBank's layout. Versions 10-18 (BitAssets, credit ops and tokens) carry payloads; this wallet refuses them.
// The node keeps the replay byte as a constant 0x3f and hashes with it whatever came over the wire (CTransaction,
// transaction.h:457), so txids here use 0x3f too.
import { sha256 } from '@noble/hashes/sha2.js';

export const REPLAY_VERSION = 3;
export const REPLAY_BYTE = 0x3f;

/** The first and last versions that carry payloads (transaction.h: BitAsset creation 10 to tokens 18). */
export const PAYLOAD_VERSIONS = [10, 18] as const;

export function versionOf(b: Uint8Array): number {
  return version(b);
}

function version(b: Uint8Array): number {
  if (b.length < 5) throw new Error('too short');
  return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
}

/** Bitcoin's layout of a FreeBank transaction, and the replay byte taken out (null when there's none). */
export function toBitcoin(fb: Uint8Array): { btc: Uint8Array; replay: number | null } {
  if (version(fb) !== REPLAY_VERSION) return { btc: fb, replay: null };
  const btc = new Uint8Array(fb.length - 1);
  btc.set(fb.subarray(0, 4), 0);
  btc.set(fb.subarray(5), 4);
  return { btc, replay: fb[4] };
}

/** FreeBank's layout of a Bitcoin-layout transaction: the replay byte back after a version 3's nVersion. */
export function toFreeBank(btc: Uint8Array, replay: number | null): Uint8Array {
  if (version(btc) !== REPLAY_VERSION) return btc;
  if (replay === null) throw new Error('a version 3 FreeBank transaction needs its replay byte');
  const fb = new Uint8Array(btc.length + 1);
  fb.set(btc.subarray(0, 4), 0);
  fb[4] = replay;
  fb.set(btc.subarray(4), 5);
  return fb;
}

/** The txid of a FreeBank-layout transaction serialised without witnesses: SHA256d, shown byte-reversed. */
export function txidOf(fbNoWitness: Uint8Array): string {
  const h = sha256(sha256(fbNoWitness));
  return Array.from(h.reverse(), (x) => x.toString(16).padStart(2, '0')).join('');
}
