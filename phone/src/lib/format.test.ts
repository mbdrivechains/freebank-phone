import { describe, expect, it } from 'vitest';
import { fmtEcx, fmtGrams, parseAmount, parseGrams, defaultDeviceName } from './format';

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
