import { afterEach, describe, expect, it, vi } from 'vitest';
import { newWalletId, NoPrf, prfKnownMissing, Refused, saltFor, seal, sealKey, unseal } from './seal';
import { askFaucet, makeWallet } from './flow';

const key = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

describe('seal', () => {
  it('seals and unseals the entropy, with a fresh nonce each time', async () => {
    const k = await key();
    const secret = crypto.getRandomValues(new Uint8Array(16));
    const a = await seal(k, secret, 'w1', 'c1');
    const b = await seal(k, secret, 'w1', 'c1');
    expect(a.n).not.toBe(b.n);
    expect(Array.from(await unseal(k, a, 'w1', 'c1'))).toEqual(Array.from(secret));
  });
  it('fails loudly with the wrong key, wallet or credential', async () => {
    const k = await key();
    const s = await seal(k, new Uint8Array(16).fill(7), 'w1', 'c1');
    await expect(unseal(await key(), s, 'w1', 'c1')).rejects.toThrow(/didn't open/);
    await expect(unseal(k, s, 'w2', 'c1')).rejects.toThrow(/didn't open/);
    await expect(unseal(k, s, 'w1', 'c2')).rejects.toThrow(/didn't open/);
  });
  it("leaves the caller's secret alone", async () => {
    const secret = new Uint8Array(16).fill(9);
    await seal(await key(), secret, 'w', 'c');
    expect(secret.every((x) => x === 9)).toBe(true);
  });
  it('gives each wallet its own salt', async () => {
    const [a, b] = [newWalletId(), newWalletId()];
    expect(a).not.toBe(b);
    expect(Array.from(await saltFor(a))).not.toEqual(Array.from(await saltFor(b)));
  });
});

describe('Face ID refusals and phones without PRF (ux 78, 81)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const notAllowed = () => Promise.reject(new DOMException('timed out or not allowed', 'NotAllowedError'));
  const made = (prf: boolean) => async () => ({
    rawId: new Uint8Array([1, 2, 3]).buffer,
    getClientExtensionResults: () => ({ prf: { enabled: prf } }),
  });

  it('a cancelled or refused Face ID is Refused; other errors pass through', async () => {
    vi.stubGlobal('location', { hostname: 'h' });
    vi.stubGlobal('navigator', { credentials: { get: notAllowed } });
    await expect(sealKey('w', 'AQID')).rejects.toBeInstanceOf(Refused);
    vi.stubGlobal('navigator', { credentials: { get: () => Promise.reject(new Error('boom')) } });
    await expect(sealKey('w', 'AQID')).rejects.toThrow('boom');
  });
  it('knows PRF is missing only when the browser says so outright', async () => {
    vi.stubGlobal('PublicKeyCredential', { getClientCapabilities: async () => ({ 'extension:prf': false }) });
    expect(await prfKnownMissing()).toBe(true);
    vi.stubGlobal('PublicKeyCredential', { getClientCapabilities: async () => ({ 'extension:prf': true }) });
    expect(await prfKnownMissing()).toBe(false);
    vi.stubGlobal('PublicKeyCredential', {});
    expect(await prfKnownMissing()).toBe(false);
  });
  it('makes no passkey when the browser says it has no PRF', async () => {
    const create = vi.fn();
    vi.stubGlobal('PublicKeyCredential', { getClientCapabilities: async () => ({ 'extension:prf': false }) });
    vi.stubGlobal('navigator', { credentials: { create } });
    await expect(makeWallet()).rejects.toBeInstanceOf(NoPrf);
    expect(create).not.toHaveBeenCalled();
  });
  it('drops a passkey that turned out to have no PRF', async () => {
    const signal = vi.fn(async () => {});
    vi.stubGlobal('PublicKeyCredential', { signalUnknownCredential: signal });
    vi.stubGlobal('location', { hostname: 'h' });
    vi.stubGlobal('navigator', { credentials: { create: made(false) } });
    await expect(makeWallet()).rejects.toBeInstanceOf(NoPrf);
    expect(signal).toHaveBeenCalledWith({ rpId: 'h', credentialId: 'AQID' });
  });
  it('drops the new passkey when the second Face ID is refused', async () => {
    const signal = vi.fn(async () => {});
    vi.stubGlobal('PublicKeyCredential', { signalUnknownCredential: signal });
    vi.stubGlobal('location', { hostname: 'h' });
    vi.stubGlobal('navigator', { credentials: { create: made(true), get: notAllowed } });
    await expect(makeWallet()).rejects.toBeInstanceOf(Refused);
    expect(signal).toHaveBeenCalledTimes(1);
  });
});

describe('the faucet refusal (ux 79)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('says mobile data has its own address', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 429 }));
    await expect(askFaucet('https://f', 'X')).rejects.toThrow(/On Wi-Fi\? Turn it off and tap Get easynet test coins again/);
  });
});
