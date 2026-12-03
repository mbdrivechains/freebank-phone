// A wallet kept at a house for this phone (relay/PROTOCOL.md, "Hosted wallets", desktop v0.2.8): where it is in its
// setup, confirming the recovery words, and the Shop screen's "Paid" check. Pure functions, tested on their own.
import { writable } from 'svelte/store';
import type { HouseInfo, NoteHolding } from './api';

/** The house this phone is joining while it waits for the block, for the Lock screen to name (ux's FRICTION 54); null
 *  otherwise. Set by the hosted Home. */
export const joiningHouse = writable<string | null>(null);

/** `status.step`: being made, words to show, joining the house, ready, moving home, moved home, or failed. */
export type Step = 'setup' | 'words' | 'joining' | 'ready' | 'moving' | 'moved' | 'failed';

const STEPS: ReadonlySet<string> = new Set(['setup', 'words', 'joining', 'ready', 'moving', 'moved', 'failed']);

/** The step a status names; anything unknown reads as still being set up (a newer desktop's step). */
export function stepOf(s: { step?: unknown } | null | undefined): Step {
  const v = String(s?.step ?? '');
  return STEPS.has(v) ? (v as Step) : 'setup';
}

/** How often to ask again while a step waits on the desktop or the chain, in ms; 0: nothing to wait for. */
export function pollMs(step: Step): number {
  return step === 'setup' ? 3000 : step === 'joining' || step === 'moving' ? 5000 : 0;
}

/**
 * Which words to ask back: `n` different positions (0-based, in order), drawn with `rand` (0 <= rand() < 1). Asking
 * three shows the words were written down without retyping all 24.
 */
export function pickConfirm(count: number, n = 3, rand: () => number = secureRandom): number[] {
  const picked = new Set<number>();
  while (picked.size < Math.min(n, count)) picked.add(Math.floor(rand() * count));
  return [...picked].sort((a, b) => a - b);
}

function secureRandom(): number {
  return globalThis.crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}

/** Whether the typed answers match the words at `positions`: case and spaces don't matter. */
export function confirmMatches(words: string[], positions: number[], answers: string[]): boolean {
  return positions.length > 0 && positions.every((p, i) => (answers[i] ?? '').trim().toLowerCase() === (words[p] ?? '').trim().toLowerCase());
}

/** What the Shop screen watches: this house's notes only, as the desktop lists them. sECX doesn't count, so money
 *  that isn't this house's notes can't mark a sale paid (security review of v0.2.8, L6). The node's list includes
 *  notes still waiting for a block (listmynotes, "a view: pending outputs shown"; ux's FRICTION 55), so the till says
 *  "Received", not "Paid", until the node can tell the two apart (request to freebankd, 2026-12-02).
 *
 *  On a gram chain (desktop v0.7.1) the notes count mg of gold and `amount` isn't sECX, so the till counts mg and
 *  prices them at the house's bid, as the payer's NoteAction does (ux, 2026-12-02: the till never fired there). */
export interface Held {
  /** sats on an sECX chain, mg on a gram chain */
  units: number;
  grams: boolean;
  /** the house's bid in sats a gram (gram chain); null: no current rate; undefined: a desktop older than v0.7.2 */
  price?: number | null;
}

export function held(notes: NoteHolding[] | null, house: number): Held {
  const mine = (notes ?? []).filter((x) => x.house === house);
  const grams = mine.some((x) => x.unit === 'mg');
  if (!grams) return { units: mine.reduce((t, x) => t + Math.round(x.amount * 1e8), 0), grams };
  const units = mine.reduce((t, x) => t + (x.units_mg ?? 0), 0);
  const priced = mine.find((x) => x.price_sats_per_gram !== undefined);
  return { units, grams, price: priced ? priced.price_sats_per_gram : undefined };
}

/** The mg of notes worth `secx` at `price` sats a gram, rounded up as the payer's NoteAction rounds it. */
export function mgFor(secx: number, price: number): number {
  return Math.ceil((Math.round(secx * 1e8) * 1000) / price);
}

/**
 * Paid: what's held rose by at least the amount asked (sECX) since the QR code went up. On a gram chain the rise is
 * counted in mg against the amount's worth at the bid; the payer may have priced it a block earlier or later, so the
 * higher of the two bids seen counts (it asks for fewer mg).
 */
export function isPaid(before: Held, now: Held, asked: number): boolean {
  const rise = now.units - before.units;
  if (!now.grams) return rise >= Math.round(asked * 1e8);
  const price = Math.max(before.price ?? 0, now.price ?? 0);
  return price > 0 && rise >= mgFor(asked, price);
}

/** The day's takings, kept on this phone only: by local date, newest first. */
export interface Taking {
  at: number; // ms
  amount: number; // sECX
}

const TAKINGS = 'freebank-takings';

export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function loadTakings(now = Date.now(), storage: Pick<Storage, 'getItem'> | null = safeStorage()): Taking[] {
  try {
    const all = JSON.parse(storage?.getItem(TAKINGS) ?? '{}');
    const list = all?.[dayKey(now)];
    return Array.isArray(list) ? list.filter((t) => typeof t?.at === 'number' && typeof t?.amount === 'number') : [];
  } catch {
    return [];
  }
}

/** Add a taking to today's list; other days are dropped (only today is shown). */
export function addTaking(t: Taking, storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()): Taking[] {
  const list = [t, ...loadTakings(t.at, storage)];
  try {
    storage?.setItem(TAKINGS, JSON.stringify({ [dayKey(t.at)]: list }));
  } catch {
    // private browsing: the list lasts as long as the screen
  }
  return list;
}

/** A payment code the till is showing, kept on this phone so the till comes back to it after a lock or a new
 *  connection, and counts a payment made meanwhile (ux's FRICTION 103: it came back at the keypad, and Today missed
 *  the payment). */
export interface OpenSale {
  at: number; // ms, when the code was shown
  house: number;
  asked: number; // sECX
  before: Held;
  address: string;
}

const OPEN_SALE = 'freebank-open-sale';
/** A code is come back to for an hour after it was shown, no longer. */
export const OPEN_SALE_MS = 60 * 60_000;

export function saveOpenSale(s: OpenSale | null, storage: Pick<Storage, 'setItem' | 'removeItem'> | null = safeStorage()) {
  try {
    if (s) storage?.setItem(OPEN_SALE, JSON.stringify(s));
    else storage?.removeItem(OPEN_SALE);
  } catch {
    // private browsing: the code lasts as long as the screen
  }
}

/** The code this till was showing for `house`, if it was shown within the hour. */
export function loadOpenSale(house: number, now = Date.now(), storage: Pick<Storage, 'getItem'> | null = safeStorage()): OpenSale | null {
  try {
    const s = JSON.parse(storage?.getItem(OPEN_SALE) ?? 'null');
    const ok = s && s.house === house && typeof s.at === 'number' && now - s.at >= 0 && now - s.at < OPEN_SALE_MS
      && typeof s.asked === 'number' && s.asked > 0 && typeof s.address === 'string' && s.address
      && typeof s.before?.units === 'number' && typeof s.before?.grams === 'boolean';
    return ok ? s : null;
  } catch {
    return null;
  }
}

function safeStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A house nobody holds notes of (ux, 12-02): `listhouses`' notes out are none. Unknown (not listed): false. */
function noneOut(houses: HouseInfo[] | null, house: number): HouseInfo | null {
  const h = (houses ?? []).find((x) => x.house === house);
  return h && h.outstanding === 0 ? h : null;
}

/** Why a shop's payment can't be paid from this phone, which holds none of the house's notes (ux, 12-02): nobody holds
 *  any yet, or others do. The house by name when the desktop lists it, else by number. */
export function noNotesWhy(houses: HouseInfo[] | null, house: number, shop: string): string {
  const h = (houses ?? []).find((x) => x.house === house);
  if (!h?.name) return `You hold no notes of house #${house} to pay with${shop ? ` at ${shop}` : ''}.`;
  const to = shop || 'this shop';
  if (noneOut(houses, house)) return `Nobody holds any ${h.name} notes yet, so there are none to pay ${to} with.`;
  return `You hold no ${h.name} notes to pay ${to} with. Ask ${h.name}'s owner, or anyone who holds them, to send you some.`;
}

/** The till's word when nobody holds its house's notes yet (ux, 12-02): none can pay it until the owner issues some. */
export function tillNoNotes(houses: HouseInfo[] | null, house: number, houseName: string): string | null {
  if (!noneOut(houses, house)) return null;
  return `Nobody holds any ${houseName} notes yet, so nobody can pay you in them. ${houseName}'s owner issues them in ` +
    'FreeBank on the desktop: a rate under Credit › Houses › House tools, then notes under Credit › Notes.';
}
