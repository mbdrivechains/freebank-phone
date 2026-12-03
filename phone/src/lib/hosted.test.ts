import { describe, expect, it } from 'vitest';
import { addTaking, confirmMatches, dayKey, held, isPaid, loadOpenSale, loadTakings, mgFor, noNotesWhy, OPEN_SALE_MS, pickConfirm, pollMs, saveOpenSale, stepOf, tillNoNotes } from './hosted';
import type { HouseInfo, NoteHolding } from './api';

describe('a hosted wallet\'s steps (desktop v0.2.8)', () => {
  it('reads the step, and anything unknown as still being set up', () => {
    for (const s of ['setup', 'words', 'joining', 'ready', 'moving', 'moved', 'failed']) expect(stepOf({ step: s })).toBe(s);
    expect(stepOf({ step: 'something-newer' })).toBe('setup');
    expect(stepOf(null)).toBe('setup');
  });

  it('asks again only while the desktop or the chain is working', () => {
    expect(pollMs('setup')).toBeGreaterThan(0);
    expect(pollMs('joining')).toBeGreaterThan(0);
    expect(pollMs('moving')).toBeGreaterThan(0);
    for (const s of ['words', 'ready', 'moved', 'failed'] as const) expect(pollMs(s)).toBe(0);
  });
});

describe('checking the recovery words', () => {
  const words = Array.from({ length: 24 }, (_, i) => `word${i + 1}`);

  it('asks three different positions, in order', () => {
    let k = 0;
    const seq = [0.5, 0.5, 0.1, 0.9]; // a repeat is drawn again
    const p = pickConfirm(24, 3, () => seq[k++ % seq.length]);
    expect(p).toEqual([2, 12, 21]);
    for (let i = 0; i < 50; i++) {
      const q = pickConfirm(24);
      expect(new Set(q).size).toBe(3);
      expect(q.every((x) => x >= 0 && x < 24)).toBe(true);
    }
  });

  it('matches regardless of case and spaces, and only when all match', () => {
    expect(confirmMatches(words, [0, 5, 23], [' Word1', 'WORD6 ', 'word24'])).toBe(true);
    expect(confirmMatches(words, [0, 5, 23], ['word1', 'word6', 'word23'])).toBe(false);
    expect(confirmMatches(words, [0, 5, 23], ['word1', 'word6'])).toBe(false);
    expect(confirmMatches(words, [], [])).toBe(false);
  });
});

describe('the Shop screen sees a payment', () => {
  const note = (house: number, amount: number) => ({ house, amount } as NoteHolding);

  it("counts only the house's notes: not other houses, not sECX (security review of v0.2.8, L6)", () => {
    expect(held([note(5, 0.1), note(3, 9)], 5)).toEqual({ units: 10_000_000, grams: false });
    expect(held([note(5, 0.1), note(5, 0.02)], 5).units).toBe(12_000_000);
    expect(held(null, 5)).toEqual({ units: 0, grams: false });
  });

  it('paid once the rise reaches the amount', () => {
    const sats = (units: number) => ({ units, grams: false });
    expect(isPaid(sats(10_000_000), sats(15_000_000), 0.05)).toBe(true);
    expect(isPaid(sats(10_000_000), sats(14_990_000), 0.05)).toBe(false);
    expect(isPaid(sats(10_000_000), sats(30_000_000), 0.05)).toBe(true);
  });

  // ux, 2026-12-02: on a gram chain `amount` is mg/1e8, so 0.01 sECX paid at 100,000 sats a gram (100 mg) rose it by
  // 0.000001 and the till never fired.
  // price 'old': a desktop older than v0.7.2, which sends no price
  const gram = (house: number, mg: number, price: number | null | 'old' = 100_000) =>
    ({ house, amount: mg / 1e8, unit: 'mg', units_mg: mg, ...(price === 'old' ? {} : { price_sats_per_gram: price }) } as NoteHolding);

  it('on a gram chain, counts mg and reads the bid', () => {
    expect(held([gram(5, 20_000), gram(3, 7)], 5)).toEqual({ units: 20_000, grams: true, price: 100_000 });
    expect(held([gram(5, 1, null)], 5).price).toBeNull();
    expect(held([gram(5, 1, 'old')], 5).price).toBeUndefined();
  });

  it("on a gram chain, paid once the rise reaches the amount's worth at the bid, rounded up as the payer rounds it", () => {
    expect(mgFor(0.01, 100_000)).toBe(10_000);
    expect(mgFor(0.01, 300_000)).toBe(3334);
    const before = held([gram(5, 20_000, 300_000)], 5);
    expect(isPaid(before, held([gram(5, 23_334, 300_000)], 5), 0.01)).toBe(true);
    expect(isPaid(before, held([gram(5, 23_333, 300_000)], 5), 0.01)).toBe(false);
    // the shop held none before: the first sale still counts
    expect(isPaid(held([], 5), held([gram(5, 3334, 300_000)], 5), 0.01)).toBe(true);
    // the payer priced it at a higher bid a block later: fewer mg, still paid
    expect(isPaid(before, held([gram(5, 23_000, 400_000)], 5), 0.01)).toBe(true);
    // no current rate: nothing can be counted
    expect(isPaid(held([gram(5, 0, null)], 5), held([gram(5, 99_999, null)], 5), 0.01)).toBe(false);
  });

  it('keeps the code a till shows for an hour, for its own house only (ux 103)', () => {
    const mem: Record<string, string> = {};
    const storage = {
      getItem: (k: string) => mem[k] ?? null,
      setItem: (k: string, v: string) => void (mem[k] = v),
      removeItem: (k: string) => void delete mem[k],
    };
    const at = 1_790_000_000_000;
    const sale = { at, house: 5, asked: 0.05, before: { units: 1000, grams: false }, address: 'Xabc' };
    saveOpenSale(sale, storage);
    expect(loadOpenSale(5, at + 60_000, storage)).toEqual(sale);
    expect(loadOpenSale(6, at + 60_000, storage)).toBeNull();
    expect(loadOpenSale(5, at + OPEN_SALE_MS, storage)).toBeNull();
    saveOpenSale(null, storage);
    expect(loadOpenSale(5, at + 60_000, storage)).toBeNull();
    expect(loadOpenSale(5, at, { getItem: () => '{"house":5}' })).toBeNull();
    expect(loadOpenSale(5, at, { getItem: () => 'not json' })).toBeNull();
  });

  it("keeps today's takings, newest first, and drops other days", () => {
    const mem: Record<string, string> = {};
    const storage = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => void (mem[k] = v) };
    const day = new Date(2026, 9, 4, 12).getTime();
    addTaking({ at: day, amount: 0.05 }, storage);
    const list = addTaking({ at: day + 60_000, amount: 0.1 }, storage);
    expect(list.map((t) => t.amount)).toEqual([0.1, 0.05]);
    expect(loadTakings(day + 120_000, storage)).toHaveLength(2);
    expect(loadTakings(day + 86_400_000, storage)).toEqual([]);
    expect(dayKey(day)).toBe('2026-10-04');
    expect(loadTakings(day, { getItem: () => 'not json' })).toEqual([]);
  });
});

describe("a house's notes nobody holds yet (ux, 12-02)", () => {
  const house = (id: number, name: string | null, outstanding: number): HouseInfo =>
    ({ house: id, name, state: 'o', state_name: 'open', ratio_bps: null, outstanding, reserves: null, attested_at: null, rate_bps: null });
  const houses = [house(4, 'uxtest', 0), house(5, 'Gold Street', 0.5), house(6, null, 0)];
  it('the payer hears why, with the house by name', () => {
    expect(noNotesWhy(houses, 4, 'Bakery Two')).toBe('Nobody holds any uxtest notes yet, so there are none to pay Bakery Two with.');
    expect(noNotesWhy(houses, 5, 'Bakery Two')).toBe(
      "You hold no Gold Street notes to pay Bakery Two with. Ask Gold Street's owner, or anyone who holds them, to send you some.");
    expect(noNotesWhy(houses, 5, '')).toContain('to pay this shop with');
  });
  it('a house the desktop doesn\'t name, or a list that failed: by number', () => {
    expect(noNotesWhy(houses, 6, 'Bakery Two')).toBe('You hold no notes of house #6 to pay with at Bakery Two.');
    expect(noNotesWhy(null, 4, 'Bakery Two')).toBe('You hold no notes of house #4 to pay with at Bakery Two.');
  });
  it('the till says so only when nobody holds any', () => {
    expect(tillNoNotes(houses, 4, 'uxtest')).toMatch(/^Nobody holds any uxtest notes yet, so nobody can pay you in them\. uxtest's owner issues them/);
    expect(tillNoNotes(houses, 5, 'Gold Street')).toBeNull();
    expect(tillNoNotes(null, 4, 'uxtest')).toBeNull();
    expect(tillNoNotes(houses, 9, 'uxtest')).toBeNull();
  });
});
