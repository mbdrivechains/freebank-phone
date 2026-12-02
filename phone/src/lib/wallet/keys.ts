// The phone wallet's keys (phase 1: plain sECX on easynet; gateway/docs/distribution/PHONE_WALLET_PHASE1.md).
//
// Twelve BIP39 English words (128 bits), made on this phone and never the desktop's 24: the desktop's words also make
// its eCash keys, which can hold real coins, and this page holds only easynet's test coins (legal's condition 2,
// security's review 1.1). The desktop's restore takes 24 words only, and this one takes 12 only.
//
// Keys as a Core wallet makes them: BIP39 seed (empty passphrase) -> BIP32 root -> m/0'/0'/k' to receive and
// m/0'/1'/k' for change, all hardened, so no public key can be derived without the words. Addresses are P2PKH with
// FreeBank's easynet prefixes (beta's: 75 for keys, 125 for scripts, "fbk"; freebank src/chainparams.cpp).
//
// Secrets stay in Uint8Arrays that callers wipe with `wipe` once done. Words become a string only to be shown.
import { entropyToMnemonic, generateMnemonic, mnemonicToEntropy, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { HDKey } from '@scure/bip32';
import { p2pkh, p2sh, p2wpkh } from '@scure/btc-signer';

export const WORDS = 12;

/** FreeBank easynet's address prefixes (it keeps beta's). Easynet only: this build has no other network. */
export const EASYNET = { bech32: 'fbk', pubKeyHash: 75, scriptHash: 125, wif: 128 } as const;

export type Chain = 0 | 1; // 0 receive, 1 change
const H = 0x80000000;

export function newWords(): string {
  return generateMnemonic(wordlist, 128);
}

/** Lowercase, single spaces, no ends. */
export function normalizeWords(words: string): string {
  return words.trim().toLowerCase().split(/\s+/).join(' ');
}

/** Why these words can't open a wallet here, or null when they can. */
export function wordsProblem(words: string): string | null {
  const w = normalizeWords(words);
  const n = w ? w.split(' ').length : 0;
  if (n === 24) return "These are 24 words, like the desktop app's. This page takes only its own 12 words.";
  if (n !== WORDS) return `Your words are ${WORDS}. These are ${n}.`;
  const unknown = w.split(' ').findIndex((x) => !wordlist.includes(x));
  if (unknown >= 0) return `Word ${unknown + 1} isn't one of the recovery words. Check its spelling.`;
  if (!validateMnemonic(w, wordlist)) return "The words don't fit together: one is wrong, or two are swapped.";
  return null;
}

/** Twelve words' 16 bytes of entropy, which is all the wallet seals. The caller wipes it. */
export function entropyOf(words: string): Uint8Array {
  const w = normalizeWords(words);
  if (wordsProblem(w)) throw new Error('not twelve valid words');
  return mnemonicToEntropy(w, wordlist);
}

/** The words of 16 bytes of entropy, only to show them. */
export function wordsOf(entropy: Uint8Array): string {
  if (entropy.length !== 16) throw new Error('not a twelve-word wallet');
  return entropyToMnemonic(entropy, wordlist);
}

/** The BIP32 root of the sealed entropy. The caller wipes both. */
export function rootOfEntropy(entropy: Uint8Array): HDKey {
  return rootOf(wordsOf(entropy));
}

/** The BIP32 root of these words. The caller wipes it with `wipeRoot`. */
export function rootOf(words: string): HDKey {
  const w = normalizeWords(words);
  if (wordsProblem(w)) throw new Error('not twelve valid words');
  const seed = mnemonicToSeedSync(w);
  try {
    return HDKey.fromMasterSeed(seed);
  } finally {
    seed.fill(0);
  }
}

export function wipeRoot(root: HDKey): void {
  root.wipePrivateData();
}

/** The key at m/0'/chain'/k'. */
export function keyAt(root: HDKey, chain: Chain, k: number): HDKey {
  if (!Number.isInteger(k) || k < 0 || k >= H) throw new Error('bad key index');
  return root.deriveChild(H).deriveChild(H + chain).deriveChild(H + k);
}

/** A batch of public keys, hex, for the server to watch: [from, from + n). */
export function publicKeys(root: HDKey, chain: Chain, from: number, n: number): string[] {
  const out: string[] = [];
  for (let k = from; k < from + n; k++) {
    const key = keyAt(root, chain, k);
    out.push(hex(key.publicKey!));
    key.wipePrivateData();
  }
  return out;
}

/** The P2PKH address ("X…") of a compressed public key. */
export function addressOf(pub: Uint8Array): string {
  return p2pkh(pub, EASYNET).address!;
}

/** Every script form of a public key the wallet spends: P2PKH (what it hands out), P2WPKH and P2SH-P2WPKH. */
export function scriptsOf(pub: Uint8Array): Uint8Array[] {
  return [p2pkh(pub, EASYNET).script, p2wpkh(pub, EASYNET).script, p2sh(p2wpkh(pub, EASYNET), EASYNET).script];
}

export function hex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function unhex(s: string): Uint8Array {
  if (!/^([0-9a-f]{2})*$/i.test(s)) throw new Error('not hex');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}
