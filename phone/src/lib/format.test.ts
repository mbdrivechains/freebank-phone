import { describe, expect, it } from 'vitest';
import { fmtEcx, fmtGrams, parseAmount, parseGrams, defaultDeviceName, txAmount, txLabel } from './format';

describe('format', () => {
  it('fmtEcx', () => {
    expect(fmtEcx(12.5)).toBe('12.50');
    expect(fmtEcx(0)).toBe('0.00');
    expect(fmtEcx(0.00012)).toBe('0.00012');
    expect(fmtEcx(-1.5)).toBe('-1.50');
    expect(fmtEcx(1234567.12345678)).toBe('1,234,567.12345678');
    expect(fmtEcx(1e-8)).toBe('0.00000001');
  });
  it('parseAmount', () => {
    expect(parseAmount('0.05')).toBe(0.05);
    expect(parseAmount('0,05')).toBe(0.05);
    expect(parseAmount('.5')).toBe(0.5);
    expect(parseAmount('1')).toBe(1);
    expect(parseAmount('0.000000001')).toBeNull();
    expect(parseAmount('0')).toBeNull();
    expect(parseAmount('-1')).toBeNull();
    expect(parseAmount('1e3')).toBeNull();
    expect(parseAmount('')).toBeNull();
  });
  it('defaultDeviceName', () => {
    expect(defaultDeviceName('Mozilla/5.0 (Linux; Android 14; Pixel 7)')).toBe('Android phone');
    expect(defaultDeviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('iPhone');
  });
});

describe('grams (desktop v0.7.1 and v0.7.2, gram-notes chains)', () => {
  it('formats mg as grams', () => {
    expect(fmtGrams(150000)).toBe('150');
    expect(fmtGrams(1234567)).toBe('1,234.567');
    expect(fmtGrams(500)).toBe('0.5');
    expect(fmtGrams(null)).toBe('—');
  });
  it('parses grams to whole mg', () => {
    expect(parseGrams('1.5')).toBe(1500);
    expect(parseGrams('0,25')).toBe(250);
    expect(parseGrams('.001')).toBe(1);
    expect(parseGrams('150')).toBe(150000);
    expect(parseGrams('1.2345')).toBeNull();
    expect(parseGrams('0')).toBeNull();
    expect(parseGrams('abc')).toBeNull();
  });
});

describe('a note payment in Recent (desktop v0.7.13; ux, 12-02)', () => {
  const notes = (units: number, unit: 'mg' | 'sat' = 'mg', name: string | null = 'uxtest') => ({ house: 4, name, units, unit });
  it('names the house and gives the notes, not the 0.00001 they ride on', () => {
    expect(txLabel({ category: 'receive', amount: 0.00001, notes: notes(10_000) })).toBe("Received uxtest's notes");
    expect(txAmount({ category: 'receive', amount: 0.00001, notes: notes(10_000) })).toBe('+10 g');
    expect(txLabel({ category: 'send', amount: -0.00001, notes: notes(2_500) })).toBe("Sent uxtest's notes");
    expect(txAmount({ category: 'send', amount: -0.00001, notes: notes(2_500) })).toBe('-2.5 g');
    expect(txAmount({ category: 'receive', amount: 0.00001, notes: notes(1_000_000, 'sat') })).toBe('+0.01');
    expect(txLabel({ category: 'receive', amount: 0.00001, notes: notes(1, 'mg', null) })).toBe("Received house #4's notes");
  });
  it('any other line as before', () => {
    expect(txLabel({ category: 'receive', amount: 0.5 })).toBe('Received');
    expect(txAmount({ category: 'receive', amount: 0.5 })).toBe('+0.50');
    expect(txAmount({ category: 'send', amount: -0.2 })).toBe('-0.20');
    expect(txLabel({ category: 'immature', amount: 0.5, kind: 'deposit' })).toBe('Deposit from eCash (spendable after the next block)');
    expect(txLabel({ category: 'receive', amount: 0.01, kind: 'float' })).toBe("From the house, for your payments' fees");
  });
});
