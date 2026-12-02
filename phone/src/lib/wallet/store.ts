// The wallet's record on this phone, in IndexedDB (one store, one record). Only the entropy is secret, and it is
// sealed (seal.ts). The rest (public keys, the server and its token, progress) is kept in the clear, a privacy matter
// only (security's review 1.2). Safari can clear a site's storage after seven days without a visit unless the page is
// on the Home Screen; the words are the only backup (security 1.3).
import type { Sealed } from './seal';

export interface ServerChoice {
  base: string; // https://host
  /** Who chose it: the person, a link from someone, or the page's own list. Shown beside it. */
  by: 'you' | 'link' | 'list';
  /** For 'link': whose link it came with. */
  from?: string;
}

export interface WalletRecord {
  v: 1;
  id: string;
  cred: string;
  sealed: Sealed;
  receive: string[]; // public keys, hex, m/0'/0'/k'
  change: string[]; // m/0'/1'/k'
  /** The words were shown and three of them asked back. Until then Send stays locked. */
  checked: boolean;
  restored: boolean;
  created: number; // ms
  server?: ServerChoice;
  token?: string;
  /** Who is going to pay (an onboarded link's sender), until a first payment arrives. */
  expecting?: string;
  /** A faucet payment asked for: when, and its txid. */
  faucet?: { at: number; txid?: string };
}

const DB = 'freebank-wallet';
const STORE = 'wallet';
const KEY = 'main';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result as T);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

export async function loadWallet(): Promise<WalletRecord | null> {
  const w = await tx<WalletRecord | undefined>('readonly', (s) => s.get(KEY));
  return w && w.v === 1 ? w : null;
}

export async function saveWallet(w: WalletRecord): Promise<void> {
  await tx('readwrite', (s) => s.put(w, KEY));
}

export async function deleteWallet(): Promise<void> {
  await tx('readwrite', (s) => s.delete(KEY));
}

/** Ask the browser to keep this site's storage (Safari and Chrome may still say no). */
export async function askToKeep(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
