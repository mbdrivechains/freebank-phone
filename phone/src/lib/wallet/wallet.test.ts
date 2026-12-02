import { describe, expect, it } from 'vitest';
import { p2tr, Transaction } from '@scure/btc-signer';
import { addressOf, EASYNET, hex, keyAt, newWords, publicKeys, rootOf, scriptsOf, unhex, wordsProblem } from './keys';
import { check, fmt, sign, type Build, type OwnKey } from './sign';
import { toBitcoin, toFreeBank, txidOf } from './fbtx';
import { payeeOf } from './flow';
import { payeeScript } from './sign';

// A fixed test phrase (BIP39's own test vector): never real coins.
const WORDS = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('words', () => {
  it('makes twelve valid words', () => {
    const w = newWords();
    expect(w.split(' ')).toHaveLength(12);
    expect(wordsProblem(w)).toBeNull();
  });
  it("refuses the desktop's 24, and says why", () => {
    const w24 = Array(23).fill('abandon').concat('art').join(' ');
    expect(wordsProblem(w24)).toMatch(/24 words/);
  });
  it('refuses a wrong word or count', () => {
    expect(wordsProblem('abandon '.repeat(11) + 'abandon')).toMatch(/don't fit/);
    expect(wordsProblem('abandon '.repeat(6) + 'abandn ' + 'abandon '.repeat(4) + 'about')).toMatch(/Word 7 isn't/);
    expect(wordsProblem('abandon about')).toMatch(/12/);
  });
  it('takes words typed loosely', () => {
    expect(wordsProblem('  ' + WORDS.toUpperCase().replace(/ /g, '   ') + ' ')).toBeNull();
  });
});

describe('keys', () => {
  const root = rootOf(WORDS);
  it("matches BIP39's and BIP32's published vector for these words (empty passphrase)", () => {
    expect(root.privateExtendedKey).toBe(
      'xprv9s21ZrQH143K3GJpoapnV8SFfukcVBSfeCficPSGfubmSFDxo1kuHnLisriDvSnRRuL2Qrg5ggqHKNVpxR86QEC8w35uxmGoggxtQTPvfUu',
    );
  });
  it('gives P2PKH addresses with easynet\'s prefix', () => {
    expect(addressOf(unhex(publicKeys(root, 0, 0, 1)[0]))).toMatch(/^X/);
  });
  it('derives receive and change apart, hardened, the same each time', () => {
    const r = publicKeys(root, 0, 0, 3);
    const c = publicKeys(root, 1, 0, 3);
    expect(new Set([...r, ...c]).size).toBe(6);
    expect(publicKeys(rootOf(WORDS), 0, 0, 3)).toEqual(r);
    expect(hex(keyAt(root, 0, 2).publicKey!)).toBe(r[2]);
  });
});

// A made-up spend: a previous transaction paying 0.5 sECX to receive key 0, spent to a payee with change.
function setup(kind = 0, fbVersion = 2) {
  const root = rootOf(WORDS);
  const recv = keyAt(root, 0, 0);
  const chg = keyAt(root, 1, 0);
  const own: OwnKey[] = [
    { chain: 0, k: 0, pub: hex(recv.publicKey!) },
    { chain: 1, k: 0, pub: hex(chg.publicKey!) },
  ];
  const payee = addressOf(keyAt(root, 0, 7).publicKey!); // someone else's, as far as this test knows
  const prev = new Transaction({ version: fbVersion, allowUnknownVersion: true });
  prev.addOutput({ script: scriptsOf(recv.publicKey!)[kind], amount: 50_000_000n });
  prev.addInput({ txid: new Uint8Array(32).fill(1), index: 0, finalScriptSig: new Uint8Array([0x51]) });
  // In FreeBank's layout: a version 3 gets its replay byte, and the txid is over that.
  const prevFb = toFreeBank(prev.toBytes(true, false), 0x3f);
  const prevHex = hex(prevFb);
  const prevId = txidOf(prevFb);
  const build = (outs: { script: Uint8Array; amount: bigint }[], prevs = [prevHex], version = fbVersion): Build => {
    const t = new Transaction({ version, allowUnknownOutputs: true, allowUnknownVersion: true });
    t.addInput({ txid: unhex(prevId), index: 0 });
    for (const o of outs) t.addOutput(o);
    return { tx: hex(toFreeBank(t.toBytes(true, false), 0x3f)), prev: prevs };
  };
  const payeeOut = (amount: bigint) => ({ script: scriptsOf(keyAt(root, 0, 7).publicKey!)[0], amount });
  const changeOut = (amount: bigint) => ({ script: scriptsOf(chg.publicKey!)[0], amount });
  return { root, own, payee, build, payeeOut, changeOut, prevHex };
}

describe('check and sign', () => {
  it('reads payee, change and fee from the transaction itself, and signs', () => {
    const s = setup();
    const c = check(s.build([s.payeeOut(30_000_000n), s.changeOut(19_990_000n)]), s.payee, 30_000_000n, s.own[1], s.own);
    expect([c.amount, c.change, c.fee, c.spent]).toEqual([30_000_000n, 19_990_000n, 10_000n, 30_010_000n]);
    const signed = sign(c, s.root);
    expect(signed.hex).toMatch(/^02000000/);
    expect(signed.txid).toMatch(/^[0-9a-f]{64}$/);
  });
  it("signs FreeBank's version 3: the replay byte out to sign, back in to send, and the txid over it", () => {
    const s = setup(0, 3);
    const b = s.build([s.payeeOut(30_000_000n), s.changeOut(19_990_000n)]);
    expect(b.tx.slice(0, 10)).toBe('030000003f');
    const c = check(b, s.payee, 30_000_000n, s.own[1], s.own);
    expect(c.fee).toBe(10_000n);
    const signed = sign(c, s.root);
    expect(signed.hex.slice(0, 10)).toBe('030000003f');
    const { btc, replay } = toBitcoin(unhex(signed.hex));
    expect(replay).toBe(0x3f);
    const t = Transaction.fromRaw(btc, { allowUnknownVersion: true });
    expect(signed.txid).toBe(txidOf(toFreeBank(t.toBytes(true, false), 0x3f)));
    expect(signed.txid).not.toBe(t.id); // Bitcoin's txid of the same transaction leaves the byte out
  });
  it('refuses a version 3 whose replay byte is not 0x3f', () => {
    const s = setup(0, 3);
    const b = s.build([s.payeeOut(30_000_000n), s.changeOut(19_990_000n)]);
    expect(() => check({ ...b, tx: b.tx.slice(0, 8) + '40' + b.tx.slice(10) }, s.payee, 30_000_000n, s.own[1], s.own)).toThrow(/never signs/);
  });
  it.each([1, 2])('signs a segwit coin too (script form %i)', (kind) => {
    const s = setup(kind);
    const c = check(s.build([s.payeeOut(30_000_000n), s.changeOut(19_990_000n)]), s.payee, 30_000_000n, s.own[1], s.own);
    expect(sign(c, s.root).hex.length).toBeGreaterThan(200);
  });
  it('sends everything: one output to the payee, nothing back', () => {
    const s = setup();
    const c = check(s.build([s.payeeOut(49_995_000n)]), s.payee, 'all', s.own[1], s.own);
    expect([c.amount, c.change, c.fee]).toEqual([49_995_000n, 0n, 5_000n]);
    expect(() => check(s.build([s.payeeOut(29_990_000n), s.changeOut(20_000_000n)]), s.payee, 'all', s.own[1], s.own)).toThrow(/kept some back/);
  });
  it('refuses an output nobody asked for', () => {
    const s = setup();
    const extra = { script: scriptsOf(keyAt(s.root, 0, 9).publicKey!)[0], amount: 1_000n };
    expect(() => check(s.build([s.payeeOut(30_000_000n), extra]), s.payee, 30_000_000n, s.own[1], s.own)).toThrow(/didn’t ask/);
  });
  it('refuses a different amount', () => {
    const s = setup();
    expect(() => check(s.build([s.payeeOut(29_000_000n), s.changeOut(20_990_000n)]), s.payee, 30_000_000n, s.own[1], s.own)).toThrow(
      /amount/,
    );
  });
  it('refuses a fee above the cap', () => {
    const s = setup();
    expect(() => check(s.build([s.payeeOut(30_000_000n), s.changeOut(10_000_000n)]), s.payee, 30_000_000n, s.own[1], s.own)).toThrow(
      /fee/,
    );
  });
  it("refuses a previous transaction that isn't the coin spent", () => {
    const s = setup();
    const other = new Transaction({ version: 2 });
    other.addOutput({ script: scriptsOf(unhex(s.own[0].pub))[0], amount: 90_000_000n });
    other.addInput({ txid: new Uint8Array(32).fill(2), index: 0, finalScriptSig: new Uint8Array([0x51]) });
    expect(() =>
      check(s.build([s.payeeOut(30_000_000n), s.changeOut(19_990_000n)], [hex(other.toBytes(true, false))]), s.payee, 30_000_000n, s.own[1], s.own),
    ).toThrow(/doesn't match/);
  });
  it('says plainly when a coin came from a credit operation', () => {
    const s = setup();
    const b = s.build([s.payeeOut(30_000_000n), s.changeOut(19_990_000n)]);
    const credit = '0c000000' + b.prev[0].slice(8); // version 12 (a note op) in front of the same coin
    expect(() => check({ ...b, prev: [credit] }, s.payee, 30_000_000n, s.own[1], s.own)).toThrow(/credit operation/);
  });
  it('refuses a credit version', () => {
    const s = setup();
    expect(() => check(s.build([s.payeeOut(30_000_000n), s.changeOut(19_990_000n)], undefined, 7), s.payee, 30_000_000n, s.own[1], s.own)).toThrow(
      /never signs/,
    );
  });
  it('refuses a time locktime and a far-off height', () => {
    const s = setup();
    const b = s.build([s.payeeOut(30_000_000n), s.changeOut(19_990_000n)]);
    const t = Transaction.fromRaw(unhex(b.tx));
    const withLock = (n: number) => {
      const u = new Transaction({ version: 2, lockTime: n });
      u.addInput({ txid: t.getInput(0).txid!, index: 0, sequence: 0xfffffffe });
      for (let o = 0; o < t.outputsLength; o++) u.addOutput(t.getOutput(o) as { script: Uint8Array; amount: bigint });
      return { tx: hex(u.toBytes(true, false)), prev: b.prev };
    };
    expect(() => check(withLock(1_800_000_000), s.payee, 30_000_000n, s.own[1], s.own)).toThrow(/later time/);
    expect(() => check(withLock(900), s.payee, 30_000_000n, s.own[1], s.own, 250)).toThrow(/later time/);
    expect(check(withLock(250), s.payee, 30_000_000n, s.own[1], s.own, 250).fee).toBe(10_000n);
  });
  it('refuses an OP_RETURN, even beside the right payee and change', () => {
    const s = setup();
    const opret = { script: new Uint8Array([0x6a, 0x04, 1, 2, 3, 4]), amount: 0n };
    expect(() => check(s.build([s.payeeOut(30_000_000n), s.changeOut(19_990_000n), opret]), s.payee, 30_000_000n, s.own[1], s.own)).toThrow(
      /didn’t ask/,
    );
  });
  it('refuses change to a key that is not the expected change key', () => {
    const s = setup();
    const otherChange = { script: scriptsOf(keyAt(s.root, 1, 5).publicKey!)[0], amount: 19_990_000n };
    expect(() => check(s.build([s.payeeOut(30_000_000n), otherChange]), s.payee, 30_000_000n, s.own[1], s.own)).toThrow(/didn’t ask/);
  });
  it('refuses an address from another network', () => {
    const s = setup();
    expect(() => check(s.build([s.payeeOut(30_000_000n)]), 'ecash:qq', 30_000_000n, s.own[1], s.own)).toThrow(/easynet address/);
  });
});

describe('payees', () => {
  it('refuses witness v1 (fbk1p…), which freebankd won\'t relay', () => {
    const root = rootOf(WORDS);
    const tr = p2tr(keyAt(root, 0, 0).publicKey!.slice(1), undefined, EASYNET).address!;
    expect(tr.startsWith('fbk1p')).toBe(true);
    expect(() => payeeScript(tr)).toThrow(/can't pay that kind/);
    expect(() => payeeOf(tr)).toThrow(/isn't a FreeBank easynet address/);
    expect(payeeOf(addressOf(keyAt(root, 0, 1).publicKey!)).address).toMatch(/^X/);
    const a = addressOf(keyAt(root, 0, 1).publicKey!);
    expect(payeeOf(a.replace(/(.{4})/g, '$1 ')).address).toBe(a); // copied in groups of four (ux's 80)
  });
});

describe('fmt', () => {
  it('shows sECX', () => {
    expect([fmt(30_000_000n), fmt(10_000n), fmt(100_000_000n), fmt(1n)]).toEqual(['0.30', '0.0001', '1.00', '0.00000001']);
  });
});

