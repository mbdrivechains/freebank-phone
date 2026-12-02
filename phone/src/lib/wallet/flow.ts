// The wallet page's plumbing between screens: amounts, links, the faucet, and making or restoring a wallet.
// Design: gateway/docs/distribution/PHONE_WALLET_PHASE1.md ("After the reviews").
import { addressOf, entropyOf, newWords, publicKeys, rootOfEntropy, unhex, wipeRoot } from './keys';
import { createWalletPasskey, dropPasskey, newWalletId, NoPrf, prfKnownMissing, proveSeal, seal } from './seal';
import { PhoneServer } from './server';
import { saveWallet, type ServerChoice, type WalletRecord } from './store';

export const KEYS_AT_START = 20;
export const TOPUP = 20;

/** The servers this page lists, as built (vite define). Easynet only; shown unranked, each with where it came from. */
export interface Listed {
  base: string;
  who: string;
}

/** "0.05" sECX to sats, or an error in plain words. */
export function satsOf(text: string): bigint {
  const t = text.trim().replace(',', '.');
  if (!/^\d{1,8}(\.\d{1,8})?$/.test(t)) throw new Error('Type an amount like 0.05, with at most 8 decimals.');
  const [whole, frac = ''] = t.split('.');
  const sats = BigInt(whole) * 100_000_000n + BigInt(frac.padEnd(8, '0'));
  if (sats <= 0n) throw new Error('Type an amount above zero.');
  return sats;
}

/** What a scanned or pasted text pays: a bare FreeBank address, or a payment link with no house. */
export function payeeOf(text: string): { address: string; sats: bigint | null } {
  const t = text.replace(/\s+/g, ''); // also an address copied in groups of four
  // Base58 (X…, s…) or bech32 witness v0 (fbk1q…): freebankd refuses witness v1 outputs (security's PW-N1).
  if (/^[Xs][1-9A-HJ-NP-Za-km-z]{24,40}$/.test(t) || /^fbk1q[02-9ac-hj-np-z]{8,86}$/.test(t)) return { address: t, sats: null };
  throw new Error("That isn't a FreeBank easynet address. It starts with X.");
}

/** An onboarded link: `<page>#w=<b64u JSON {"v":1,"n":"<sender>","s":"<server>","a":<sats or null>}>`. */
export interface Invite {
  name: string;
  server: string;
  sats: bigint | null;
}

function b64uJson(o: unknown): string {
  const s = new TextEncoder().encode(JSON.stringify(o));
  let b = '';
  for (const x of s) b += String.fromCharCode(x);
  return btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function inviteLink(page: string, name: string, server: string, sats: bigint | null): string {
  return `${page}#w=${b64uJson({ v: 1, n: name, s: server, a: sats === null ? null : Number(sats) })}`;
}

/** Read `#w=`; throws in plain words. */
export function readInvite(value: string): Invite {
  let o: { v?: unknown; n?: unknown; s?: unknown; a?: unknown };
  try {
    const t = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    o = JSON.parse(new TextDecoder().decode(Uint8Array.from(t, (c) => c.charCodeAt(0))));
  } catch {
    throw new Error('This link is damaged. Ask for it again.');
  }
  if (o.v !== 1) throw new Error('This link is from a newer or older version of this page.');
  const name = String(o.n ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 30);
  const server = String(o.s ?? '');
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(server)) throw new Error("This link's server address isn't one this page can use.");
  const a = o.a;
  const sats = typeof a === 'number' && Number.isSafeInteger(a) && a > 0 ? BigInt(a) : null;
  return { name: name || 'Someone', server, sats };
}

/** Take `#w=` out of the address bar (history, bookmarks, screenshots), as the phone page does with its links. */
export function takeInvite(): string | null {
  const h = location.hash;
  if (!h.startsWith('#w=')) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return h.slice(3);
}

/** The faucet, asked from this phone's own browser (it counts by IP; ux's review 4). Plain words for each refusal. */
export async function askFaucet(faucet: string, address: string): Promise<{ txid: string }> {
  let r: Response;
  try {
    r = await fetch(`${faucet}/faucet`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address }) });
  } catch {
    throw new Error("The faucet didn't answer. Try again in a few minutes.");
  }
  let j: { txid?: string; error?: string } = {};
  try {
    j = await r.json();
  } catch {
    /* plain words below */
  }
  if (r.ok && typeof j.txid === 'string') return { txid: j.txid };
  if (r.status === 429)
    throw new Error(
      "easynet's faucet already paid this connection today. On Wi-Fi? Turn it off and tap Get easynet test coins again: mobile data usually has its own address. Or try tomorrow, or ask whoever told you about FreeBank to send you some.",
    );
  if (r.status === 503) throw new Error("easynet's faucet is empty or resting. Try again later.");
  throw new Error(typeof j.error === 'string' ? j.error.slice(0, 200) : "The faucet couldn't pay this time.");
}

export interface Made {
  record: WalletRecord;
  /** Only for a new wallet: its words, to show once. The caller drops them. */
  words?: string;
}

/**
 * Make (no `words`) or restore a wallet on this phone: the passkey (one Face ID), PRF proved with a test seal (a
 * second), the entropy sealed, the first keys derived. Nothing is sent anywhere yet.
 */
export async function makeWallet(words?: string): Promise<Made> {
  if (await prfKnownMissing()) throw new NoPrf('the browser says no prf'); // no passkey made (ux's 81)
  const id = newWalletId();
  const cred = await createWalletPasskey(id);
  let key: CryptoKey;
  try {
    key = await proveSeal(id, cred);
  } catch (e) {
    // A passkey that can't seal is no use: don't leave it behind (ux's 81). Safe only because nothing is sealed with it
    // yet (security, 12-02): if sealing ever moves before this point, the drop must move with it.
    await dropPasskey(cred);
    throw e;
  }
  const w = words ?? newWords();
  const entropy = entropyOf(w);
  const root = rootOfEntropy(entropy);
  try {
    const record: WalletRecord = {
      v: 1,
      id,
      cred,
      sealed: await seal(key, entropy, id, cred),
      receive: publicKeys(root, 0, 0, KEYS_AT_START),
      change: publicKeys(root, 1, 0, KEYS_AT_START),
      checked: !!words, // restored words were written down already
      restored: !!words,
      created: Date.now(),
    };
    await saveWallet(record);
    return { record, words: words ? undefined : w };
  } finally {
    entropy.fill(0);
    wipeRoot(root);
  }
}

/** Register with a server (its network checked first) and keep the choice. */
export async function useServer(record: WalletRecord, choice: ServerChoice, fetchFn?: typeof fetch): Promise<WalletRecord> {
  const s = new PhoneServer(choice.base, undefined, fetchFn);
  await s.info();
  const token = await s.register(record.receive, record.change, record.restored);
  const next = { ...record, server: choice, token };
  await saveWallet(next);
  return next;
}

/** The first receive address no payment has used yet. */
export function nextReceive(record: WalletRecord, used: Set<string>): string {
  for (const p of record.receive) {
    const a = addressOf(unhex(p));
    if (!used.has(a)) return a;
  }
  return addressOf(unhex(record.receive[record.receive.length - 1]));
}

/** The first change key no payment has used yet, with its index. */
export function nextChange(record: WalletRecord, used: Set<string>): { k: number; pub: string } {
  const k = record.change.findIndex((p) => !used.has(addressOf(unhex(p))));
  const i = k < 0 ? record.change.length - 1 : k;
  return { k: i, pub: record.change[i] };
}
