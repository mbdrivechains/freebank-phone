// The wallet's seal: its 16 bytes of entropy (the twelve words) sealed with a key that only this phone's passkey can
// give, through WebAuthn's PRF extension. Security's review 1.2 (gateway/docs/security/reviews/
// 2026-12-01-phone-wallet-phase1.md) sets the rules:
// - no PRF, no wallet: PRF is proved with a real get() and a test seal before any words are shown;
// - user verification required, and its flag checked in the authenticator data;
// - allowCredentials holds this wallet's credential only; the rpId is this exact hostname;
// - the salt is SHA-256("FreeBank phone wallet seal v1" ‖ wallet id); HKDF-SHA256 makes a non-extractable
//   AES-256-GCM key; a fresh 96-bit nonce each seal; the additional data is the version, credential and wallet id.
// Only the entropy is sealed. Public keys and the server's token are kept in the clear.

type Bytes = Uint8Array<ArrayBuffer>;

const VERSION = 1;
const SALT_LABEL = 'FreeBank phone wallet seal v1';
const enc = new TextEncoder();

export class NoPrf extends Error {}
/** Face ID (or the fingerprint) was cancelled, timed out, or found no passkey for this wallet: the browser can't say
 * which (WebAuthn's NotAllowedError covers all three on purpose). */
export class Refused extends Error {}

/** WebAuthn's refusals as Refused; anything else as it came. */
async function asked<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'AbortError')) throw new Refused(e.name);
    throw e;
  }
}

/** True only when the browser says outright that it has no PRF (getClientCapabilities, where it exists): then no
 * passkey is made at all. Unknown means try, as before. */
export async function prfKnownMissing(): Promise<boolean> {
  const pkc = (globalThis as { PublicKeyCredential?: { getClientCapabilities?: () => Promise<Record<string, boolean>> } })
    .PublicKeyCredential;
  try {
    const caps = await pkc?.getClientCapabilities?.();
    return caps?.['extension:prf'] === false;
  } catch {
    return false;
  }
}

/** Ask the phone to drop a passkey this page made but can't use (signalUnknownCredential, where it exists), so a
 * refused wallet doesn't leave a stray passkey behind. Best effort; never throws. */
export async function dropPasskey(cred: string): Promise<void> {
  const pkc = (globalThis as { PublicKeyCredential?: { signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void> } })
    .PublicKeyCredential;
  try {
    await pkc?.signalUnknownCredential?.({ rpId: location.hostname, credentialId: cred });
  } catch {
    /* not supported, or the phone declined: nothing more to do */
  }
}

function b64u(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64u(s: string): Bytes {
  const t = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(t, (c) => c.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) out.set(p, i), (i += p.length);
  return out;
}

function random(n: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(n));
}

export async function saltFor(walletId: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', concat(enc.encode(SALT_LABEL), enc.encode(walletId))));
}

export function newWalletId(): string {
  return b64u(random(16));
}

/** Make this wallet's passkey (one Face ID). Returns its credential id. */
export async function createWalletPasskey(walletId: string): Promise<string> {
  const salt = await saltFor(walletId);
  const c = (await asked(navigator.credentials.create({
    publicKey: {
      rp: { id: location.hostname, name: 'FreeBank easynet wallet' },
      user: { id: random(16), name: 'FreeBank easynet wallet', displayName: 'FreeBank easynet wallet' },
      challenge: random(32),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
      timeout: 120_000,
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  }))) as PublicKeyCredential | null;
  if (!c) throw new Refused('none');
  const cred = b64u(new Uint8Array(c.rawId));
  const ext = c.getClientExtensionResults() as { prf?: { enabled?: boolean } };
  if (ext.prf && ext.prf.enabled === false) {
    await dropPasskey(cred);
    throw new NoPrf('no prf');
  }
  return cred;
}

/** One Face ID: the seal key for this wallet. Throws NoPrf when the phone gives no PRF result. */
export async function sealKey(walletId: string, cred: string): Promise<CryptoKey> {
  const salt = await saltFor(walletId);
  const a = (await asked(navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: fromB64u(cred) }],
      userVerification: 'required',
      timeout: 120_000,
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  }))) as PublicKeyCredential | null;
  if (!a) throw new Refused('none');
  const ad = new Uint8Array((a.response as AuthenticatorAssertionResponse).authenticatorData);
  if (ad.length < 33 || (ad[32] & 0x04) === 0) throw new Error("This phone didn't check it was you. Try again.");
  const out = (a.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf?.results?.first;
  if (!out || out.byteLength < 32) throw new NoPrf('no prf');
  const ikm = await crypto.subtle.importKey('raw', out, 'HKDF', false, ['deriveKey']);
  new Uint8Array(out).fill(0);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: concat(enc.encode(SALT_LABEL), enc.encode(walletId)) },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export interface Sealed {
  v: number;
  n: string; // nonce
  ct: string; // ciphertext and tag
}

function adFor(walletId: string, cred: string): Bytes {
  return concat(new Uint8Array([VERSION]), enc.encode(cred), new Uint8Array([0]), enc.encode(walletId));
}

export async function seal(key: CryptoKey, secret: Uint8Array, walletId: string, cred: string): Promise<Sealed> {
  const plain = new Uint8Array(secret) as Bytes;
  const n = random(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: n, additionalData: adFor(walletId, cred) }, key, plain),
  );
  plain.fill(0);
  return { v: VERSION, n: b64u(n), ct: b64u(ct) };
}

/** The sealed secret, or a loud failure: a wrong passkey never yields a wrong seed. The caller wipes the result. */
export async function unseal(key: CryptoKey, s: Sealed, walletId: string, cred: string): Promise<Uint8Array> {
  if (s.v !== VERSION) throw new Error('This wallet was saved by a newer page.');
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(s.n), additionalData: adFor(walletId, cred) }, key, fromB64u(s.ct)),
    );
  } catch {
    throw new Error("This phone's passkey didn't open the wallet. Use your words to bring it back.");
  }
}

/** Prove the seal works on this phone: seal and unseal a test value with a fresh Face ID. */
export async function proveSeal(walletId: string, cred: string): Promise<CryptoKey> {
  const key = await sealKey(walletId, cred);
  const test = random(16);
  const back = await unseal(key, await seal(key, test, walletId, cred), walletId, cred);
  if (back.length !== 16 || !back.every((x, i) => x === test[i])) throw new NoPrf('seal test failed');
  return key;
}
