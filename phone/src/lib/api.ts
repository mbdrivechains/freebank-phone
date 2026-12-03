// The phone's client for the desktop's narrow door (relay/PROTOCOL.md, "Session handshake"
// and "Requests"): keeps one session up (reconnecting with backoff), numbers requests from a
// random start, matches replies, and keeps held sends open until the desktop's final answer
// (which must carry the hold's confirm id) or 11 minutes, whichever comes first.

import { writable, type Readable } from 'svelte/store';
import { b64u, exportPub, fromB64u, genKeyPair, phoneSessionSecret, Session, type Bytes } from './crypto';
import { OfflineError, type Connect, type Transport } from './relay';
import { note } from './activity';

export type Status = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'denied';

export interface Balance {
  confirmed: number;
  pending: number;
}
export interface Tx {
  txid: string;
  category: string;
  amount: number;
  confirmations: number;
  time: number;
  address?: string;
  /** Desktop v0.7.12: a coinbase line's kind ("deposit", "refund", "won"); v0.7.13: "float", a hosted wallet's sECX
   *  from its house for payment fees; null or absent otherwise. */
  kind?: string | null;
  /** Desktop v0.7.13: a note payment it can tell (notes still held, or a phone's note send): its house and notes, in
   *  mg on a gram-notes chain, else sats. `amount` is then only the 0.00001 sECX the notes ride on. */
  notes?: { house: number; name: string | null; units: number; unit: 'mg' | 'sat' } | null;
}
export interface NodeStatus {
  blocks: number;
  synced: boolean;
  limit_left: number;
  /** Face ID (desktop v0.2.1): this phone has a passkey; each send asks for it too. */
  face_id?: boolean;
  face_id_sends?: boolean;
  /** Desktop v0.2.5: it answers notes, houses and the note actions. */
  credit?: boolean;
  /** Desktop v0.2.5: turning Face ID on here waits for another phone's approval first ("Approve sends on my phone"). */
  add_asks?: boolean;
  /** Desktop v0.2.8: this phone's wallet is kept at a house ("Hosted wallets"), and where its setup is. */
  hosted?: boolean;
  /** Desktop v0.7.13: a hosted phone's note actions in grams (`units_mg`) too. */
  notes_mg?: boolean;
  /** Desktop v0.7.13: how long a block takes on the desktop's network, "usually 10 to 40 minutes". */
  block_wait?: string;
  /** Desktop v0.7.14: what notes are counted in on its chain, for a wallet that holds none yet. */
  note_unit?: 'mg' | 'sat';
  house?: number;
  house_name?: string | null;
  step?: string;
  /** step "failed": why */
  why?: string;
  /** Over Nostr (desktop v0.6.0): the desktop's relays now. */
  relays?: string[];
}

/** A members-only or redeem-only house this desktop's wallet runs (desktop v0.2.8, `houses-mine`). */
export interface MyHouse {
  house: number;
  name: string | null;
  type: HouseType;
}

/** A phone asking to join at a house from this phone's invite (desktop v0.2.8): allow it with Face ID over
 *  `challenge` if its comparison code matches the one the other phone shows. */
export interface AllowAsk {
  id: string;
  name: string;
  /** "042 917" */
  code: string;
  house: number;
  /** The house's name, when the desktop sends it. */
  house_name?: string | null;
  challenge: string;
  cred: string;
  secs?: number;
  /** How many other phones opened the same invite: more than 0 means someone else may be using it. */
  others?: number;
  /** ms, by this phone's clock */
  deadline: number;
}

/** A members-only house's notes go only to its members' addresses: this wallet's member address there
 *  (relay/PROTOCOL.md, "Member addresses"). */
export interface MemberAddress {
  house: number;
  name: string | null;
  address: string;
}

/** A house's notes this wallet holds (desktop v0.2.5, `notes`). Amounts are sECX: one note unit is one sat. */
export interface NoteHolding {
  house: number;
  name: string | null;
  /** o open, s stressed, d suspended, i insolvent, w wound down; and its name */
  state: string;
  state_name: string;
  amount: number;
  /** under demand: in the payout queue (suspended house) or a formal demand (open house) */
  demanded: number;
  /** what can be redeemed now (while suspended, only the demanded notes) */
  redeemable: number;
  can_redeem: boolean;
  can_demand: boolean;
  /** the yearly rate on demands queued while the house is suspended, in basis points (1000 = 10%) */
  rate_bps: number | null;
  /** desktop v0.2.6 with node v0.2.19: who may hold the house's notes (absent: open) */
  type?: HouseType;
  /** desktop v0.7.1: the chain's note unit; on "mg" the notes count grams of gold and the amounts above are not sECX */
  unit?: 'mg' | 'sat';
  units_mg?: number | null;
  demanded_mg?: number | null;
  /** desktop v0.7.2: what can be redeemed now, in mg, and the house's bid (sats a gram; null: no current rate) */
  redeemable_mg?: number | null;
  price_sats_per_gram?: number | null;
}

/** Node v0.2.19: "open" (anyone), "members" (its notes go only to its members), "redeem" (members only, and notes pass
 *  only back to the house or to the holder's own key). */
export type HouseType = 'open' | 'members' | 'redeem';

/** The badge for a house that isn't open, or null. */
export function typeLabel(t: HouseType | undefined): string | null {
  return t === 'members' ? 'Members only' : t === 'redeem' ? 'Redeem only' : null;
}

/** One house of the directory (desktop v0.2.5, `houses`). */
export interface HouseInfo {
  house: number;
  name: string | null;
  state: string;
  state_name: string;
  /** last attested reserves against notes outstanding, in basis points */
  ratio_bps: number | null;
  outstanding: number;
  reserves: number | null;
  attested_at: number | null;
  rate_bps: number | null;
  type?: HouseType;
  /** desktop v0.7.1: the chain's note unit; on "mg", notes out in mg, the counted till against notes and the spread */
  unit?: 'mg' | 'sat';
  notes_out_mg?: number | null;
  till_ratio_bps?: number | null;
  spread_bps?: number | null;
}

/** What the desktop asks this phone to approve (desktop v0.2.5, "Approve sends on my phone"): a send from the desktop,
 * another payment ("action": notes, bills, pools), something that would weaken the setting ("change"), or a change
 * the recovery words made that waits a day ("scheduled": approving makes it now, declining cancels it). Face ID signs
 * `challenge`, made for this one approval. */
export interface ApprovalAsk {
  id: string;
  what: 'send' | 'action' | 'change' | 'scheduled';
  /** sECX: a send's amount, an action's cost, a scheduled change's new amount (null: off) */
  amount: number | null;
  address: string;
  text: string | null;
  challenge: string;
  cred: string;
  /** unix seconds, by the desktop's clock */
  expires: number;
  /** seconds left when the desktop sent it (desktop v0.2.5 on) */
  secs?: number;
  /** ms, by this phone's clock: when the desktop stops waiting (counted from when it arrived) */
  deadline: number;
}

/** A payment from this phone: sECX (`send`), or a house's notes sent, redeemed or demanded. */
export type PaymentKind = 'send' | 'note-send' | 'note-redeem' | 'note-demand';
export interface Payment {
  kind: PaymentKind;
  /** a note action's house */
  house?: number;
  /** empty for a redeem or a demand */
  address: string;
  /** sECX: a send's amount, or (a note action in grams) what the notes are worth, for the screens */
  amount: number;
  /** desktop v0.7.2: a note action on a gram-notes chain moves whole mg of notes (sent instead of `amount`) */
  units_mg?: number;
}
/** The methods whose reply may be held for the desktop (PROTOCOL.md, held sends). */
const PAYMENTS = new Set<string>(['send', 'note-send', 'note-redeem', 'note-demand']);
/** Requests that change nothing at the desktop: asked again, once, when it restarted and never saw them (ux's
 *  FRICTION 101). A list of reads, not "all but payments": moving a wallet home, say, moves money too. */
const READS = new Set<string>(['status', 'balance', 'history', 'receive', 'notes', 'houses', 'houses-mine', 'auth-start']);

/** A WebAuthn assertion, each part b64u (passkey.ts). */
export interface AssertionParts {
  ad: string;
  cdj: string;
  sig: string;
}
export type SendResult = { txid: string };

/** Why the desktop is holding a send: over the day's limit, or the desktop wallet is locked. */
export type HeldWhy = 'limit' | 'locked';

/** The page's own limit on a held send: the desktop gives up after 10 minutes (PROTOCOL.md, held sends). */
export const HELD_TIMEOUT_MS = 11 * 60_000;
export const HELD_EXPIRED = 'Not confirmed on your desktop in time. Check History before trying again.';

export class DeniedError extends Error {
  constructor() {
    super('This phone was removed on the desktop.');
  }
}
/** The outcome is unknown: the payment may or may not have gone out. */
export class LostError extends Error {}
/** The desktop restarted and said it doesn't know this channel: the new process never saw what was asked on it (the
 *  old one may have, before it quit, so only reads are asked again). */
export class UnheardError extends LostError {}
/** The desktop wants Face ID before it answers this session (relay/PROTOCOL.md, "Face ID: passkeys"). */
export class LockedError extends Error {}
/** Daemon mode: the desktop is starting its node because this phone asked (relay/PROTOCOL.md, "Wake on demand"). */
export class StartingError extends Error {}
export class NotConnectedError extends Error {
  constructor() {
    super('Your desktop is not reachable right now.');
  }
}

export interface ClientOptions {
  baseDelayMs?: number; // first reconnect delay
  maxDelayMs?: number;
  handshakeTimeoutMs?: number;
  requestTimeoutMs?: number;
  readyTimeoutMs?: number; // how long call() waits for a session before failing
  heldTimeoutMs?: number; // how long a held send may wait for its final reply
  /** Each `status` reply (desktop v0.6.0: over Nostr it carries the relays, which the pairing follows). */
  onStatus?: (st: NodeStatus) => void;
}

interface Held {
  confirmId: string;
  why: HeldWhy;
  at: number; // Date.now() when the page learned of the hold
}

interface Pending {
  method: string;
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  onHeld?: (confirmId: string, why: HeldWhy) => void;
  held: Held | null;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * The first request id of a page load: a random safe integer in [1, 2^52], so ids stay safe integers for 2^52
 * requests, and a late final reply meant for an earlier page load can't match a request of this one.
 */
export function randomStartId(): number {
  const [hi, lo] = globalThis.crypto.getRandomValues(new Uint32Array(2));
  return (hi & 0xfffff) * 2 ** 32 + lo + 1;
}

/** `{"pending":"<confirm id>","why":…}` without a txid: the desktop is holding the send. */
function isHeldReply(ok: any): boolean {
  return !!ok && typeof ok === 'object' && 'pending' in ok && !('txid' in ok);
}

export interface Identity {
  pPriv: CryptoKey;
  pPub: string; // b64u
  d: string; // b64u D_pub
}

export class PhoneClient {
  private readonly _status = writable<Status>('idle');
  readonly status: Readable<Status> = { subscribe: this._status.subscribe };
  /** The desktop asked for Face ID (a new session of a phone with a passkey); false once it is given. */
  private readonly _locked = writable(false);
  readonly locked: Readable<boolean> = { subscribe: this._locked.subscribe };
  /** Approvals the desktop asked for and still waits on (desktop v0.2.5). */
  private readonly _approvals = writable<ApprovalAsk[]>([]);
  readonly approvals: Readable<ApprovalAsk[]> = { subscribe: this._approvals.subscribe };
  /** Phones asking to join at a house from this phone's invite (desktop v0.2.8). */
  private readonly _allows = writable<AllowAsk[]>([]);
  /** Someone asked to join from this phone's invite while its Face ID had lapsed (desktop v0.7.12, ux's FRICTION 51):
   * the desktop says only that, and the Lock screen says why it asks. Cleared once the card arrives. */
  private readonly _joinWaiting = writable(false);
  readonly joinWaiting: Readable<boolean> = { subscribe: this._joinWaiting.subscribe };
  readonly allows: Readable<AllowAsk[]> = { subscribe: this._allows.subscribe };
  private statusNow: Status = 'idle';

  private transport: Transport | null = null;
  private session: Session | null = null;
  /** Frames heard on this page's links, counted (a count, not a time: an answer and the next request can share a
   *  millisecond). */
  private heard = 0;
  private nextId = randomStartId();
  private readonly pending = new Map<number, Pending>();
  private stopped = true;
  private wake: (() => void) | null = null;
  private attempt = 0;
  private readyWaiters: (() => void)[] = [];
  private readonly o: Required<ClientOptions>;

  constructor(
    private readonly id: Identity,
    private readonly connect: Connect,
    opts: ClientOptions = {},
  ) {
    this.o = {
      baseDelayMs: 1000,
      maxDelayMs: 30_000,
      handshakeTimeoutMs: 15_000,
      requestTimeoutMs: 30_000,
      readyTimeoutMs: 12_000,
      heldTimeoutMs: HELD_TIMEOUT_MS,
      onStatus: () => {},
      ...opts,
    };
  }

  private setStatus(s: Status) {
    if (s !== this.statusNow) note(`link: ${s}`);
    this.statusNow = s;
    this._status.set(s);
    if (s === 'connected') {
      const w = this.readyWaiters;
      this.readyWaiters = [];
      w.forEach((f) => f());
    }
  }

  get current(): Status {
    return this.statusNow;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    void this.loop();
  }

  stop() {
    this.stopped = true;
    this._approvals.set([]);
    this._allows.set([]);
    this.transport?.close();
    this.wake?.();
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new LostError('Stopped.'));
      this.pending.delete(id);
    }
  }

  /** The page is going away (or into the back-forward cache): end the connection now, saying bye over Nostr, so the
   * desktop doesn't keep it (desktop v0.6.0, review M2). The loop connects again when the page comes back. */
  drop() {
    this.transport?.close();
  }

  /** Reconnect now if we are waiting to (page became visible, network came back). */
  kick() {
    this.expireHeld();
    this.attempt = 0;
    this.wake?.();
  }

  /**
   * Fail held sends whose time is up by the wall clock. Phones pause a background page's timers, so the timer
   * set when the send was held can fire late; this runs when the page comes back.
   */
  expireHeld() {
    const now = Date.now();
    for (const [id, p] of this.pending) {
      if (p.held && now - p.held.at >= this.o.heldTimeoutMs) this.expire(id, p);
    }
  }

  private expire(id: number, p: Pending) {
    if (this.pending.get(id) !== p) return;
    this.finish(id, p);
    p.reject(new LostError(HELD_EXPIRED));
  }

  private async loop() {
    while (!this.stopped) {
      if (this.statusNow !== 'offline') this.setStatus(this.attempt === 0 && this.statusNow === 'idle' ? 'connecting' : 'reconnecting');
      let t: Transport | null = null;
      let why = '';
      try {
        t = await this.connect();
        if (this.stopped) {
          t.close();
          break;
        }
        const ended = new Promise<string>((res) => (t!.onEnd = res));
        const hs = await this.handshake(t, ended);
        this.session = hs.session;
        this.transport = t;
        this.attempt = 0;
        t.onFrame = (f) => {
          this.heard++;
          this.onFrame(f);
        };
        // A new session: the desktop tells it again whatever it still waits for, once this phone passed Face ID.
        this._approvals.set([]);
        this._allows.set([]);
        hs.early.forEach((f) => this.onFrame(f));
        this.setStatus('connected');
        why = await ended;
      } catch (e) {
        t?.close();
        if (e instanceof DeniedError) {
          this.stopped = true;
          this.setStatus('denied');
          this.dropPending(e, true);
          return;
        }
        if (e instanceof OfflineError) this.setStatus('offline');
        else note(`link: ${(e as Error)?.message ?? e}`);
      } finally {
        this.transport = null;
        this.session = null;
      }
      const dropped = 'The connection dropped before your desktop answered. Check your history before trying again.';
      this.dropPending(why === 'desktop restarted' ? new UnheardError(dropped) : new LostError(dropped), false);
      if (this.stopped) break;
      if (this.statusNow === 'connected') this.setStatus('reconnecting');
      const delay = Math.min(this.o.maxDelayMs, this.o.baseDelayMs * 2 ** this.attempt) * (0.75 + Math.random() * 0.5);
      this.attempt = Math.min(this.attempt + 1, 10);
      await new Promise<void>((res) => {
        const timer = setTimeout(res, delay);
        this.wake = () => {
          clearTimeout(timer);
          res();
        };
      });
      this.wake = null;
    }
    if (this.statusNow !== 'denied') this.setStatus('idle');
  }

  private async handshake(t: Transport, ended: Promise<string>): Promise<{ session: Session; early: any[] }> {
    const eP = await genKeyPair(false);
    const ePub = await exportPub(eP.publicKey);
    // The first frame is the handshake reply; anything after it is kept for the session.
    const early: any[] = [];
    let got = false;
    let first!: (f: any) => void;
    const reply = new Promise<any>((res) => (first = res));
    t.onFrame = (f) => {
      if (got) early.push(f);
      else {
        got = true;
        first(f);
      }
    };
    t.send({ t: 'hello', p: this.id.pPub, e: b64u(ePub) });
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Over Nostr no relay says the desktop is away: no answer to `hello` reads as the relay's "offline" (v0.6.0).
    const closed = ended.then((why) => {
      throw why === 'offline' ? new OfflineError() : new Error('closed during handshake');
    });
    closed.catch(() => {});
    const msg = await Promise.race([
      reply,
      closed,
      new Promise((_, rej) => (timer = setTimeout(() => rej(new Error('handshake timed out')), this.o.handshakeTimeoutMs))),
    ]).finally(() => clearTimeout(timer));
    if (msg?.t === 'denied') throw new DeniedError();
    if (msg?.t !== 'hello-ok' || typeof msg.e !== 'string') throw new Error('bad handshake reply');
    const secret = await phoneSessionSecret({
      pPriv: this.id.pPriv,
      pPub: fromB64u(this.id.pPub),
      ePriv: eP.privateKey,
      ePub,
      dPub: fromB64u(this.id.d),
      eDPub: fromB64u(msg.e),
    });
    return { session: await Session.phone(secret), early };
  }

  private onFrame(f: any) {
    const s = this.session, t = this.transport;
    if (!s || !t) return;
    if (f?.t === 'denied') {
      // Revoked mid-session.
      this.stopped = true;
      this.setStatus('denied');
      this.dropPending(new DeniedError(), true);
      t.close();
      return;
    }
    if (f?.t !== 'm' || typeof f.ct !== 'string') return;
    s.open(f.ct).then(
      (msg) => this.onReply(msg),
      () => t.close(), // out of order or tampered: the session is over
    );
  }

  private onReply(msg: any) {
    // The desktop asks for an approval, or stops waiting for one (desktop v0.2.5): not replies to a request.
    if (msg && typeof msg === 'object' && msg.approve && typeof msg.approve.id === 'string') {
      const a = msg.approve as ApprovalAsk;
      // Counted from now: this phone's clock may not agree with the desktop's.
      a.deadline = typeof a.secs === 'number' ? Date.now() + a.secs * 1000 : a.expires * 1000;
      this._approvals.update((l) => [...l.filter((x) => x.id !== a.id), a]);
      note('approval: asked');
      return;
    }
    if (msg && typeof msg === 'object' && typeof msg['approve-done'] === 'string') {
      const id = msg['approve-done'];
      this._approvals.update((l) => l.filter((x) => x.id !== id));
      return;
    }
    // A phone asks to join at a house from this phone's invite (desktop v0.2.8), or the desktop stops waiting.
    if (msg && typeof msg === 'object' && msg['allow-waiting'] === true) {
      this._joinWaiting.set(true);
      this._locked.set(true);
      note('allow: waiting for Face ID');
      return;
    }
    if (msg && typeof msg === 'object' && msg.allow && typeof msg.allow.id === 'string') {
      this._joinWaiting.set(false);
      const a = msg.allow as AllowAsk;
      a.deadline = Date.now() + (typeof a.secs === 'number' ? a.secs : 600) * 1000;
      this._allows.update((l) => [...l.filter((x) => x.id !== a.id), a]);
      note('allow: asked');
      return;
    }
    if (msg && typeof msg === 'object' && typeof msg['allow-done'] === 'string') {
      const id = msg['allow-done'];
      this._allows.update((l) => l.filter((x) => x.id !== id));
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.id !== 'number') return; // no id: nothing to match
    const p = this.pending.get(msg.id);
    if (!p) return;
    // A held send's final reply repeats its confirm id. Accept it only for the request the desktop held under
    // that id; anything else carrying `pending` (an earlier page load's, another hold's) is not ours.
    if (p.held) {
      if (!('pending' in msg) || msg.pending !== p.held.confirmId) return;
    } else if ('pending' in msg) {
      return;
    }
    if ('err' in msg) {
      this.finish(msg.id, p);
      if (msg.auth === 'open') {
        this._locked.set(true);
        p.reject(new LockedError(String(msg.err)));
      } else if (msg.starting === true) p.reject(new StartingError(String(msg.err)));
      else p.reject(new Error(String(msg.err)));
    } else if (!p.held && PAYMENTS.has(p.method) && isHeldReply(msg.ok)) {
      const confirmId = msg.ok.pending;
      if (typeof confirmId !== 'string' || !confirmId) {
        this.finish(msg.id, p);
        p.reject(new LostError('Your desktop sent an answer this page does not understand. Check History before trying again.'));
        return;
      }
      const why: HeldWhy = msg.ok.why === 'locked' ? 'locked' : 'limit';
      p.held = { confirmId, why, at: Date.now() };
      clearTimeout(p.timer);
      p.timer = setTimeout(() => this.expire(msg.id, p), this.o.heldTimeoutMs);
      p.onHeld?.(confirmId, why);
    } else {
      this.finish(msg.id, p);
      p.resolve(msg.ok);
    }
  }

  private finish(id: number, p: Pending) {
    clearTimeout(p.timer);
    this.pending.delete(id);
  }

  /** Reject open requests. Held sends survive a dropped connection unless `all`. */
  private dropPending(e: Error, all: boolean) {
    for (const [id, p] of this.pending) {
      if (p.held && !all) continue;
      this.finish(id, p);
      p.reject(e);
    }
  }

  private ready(): Promise<void> {
    if (this.statusNow === 'connected') return Promise.resolve();
    if (this.statusNow === 'denied') return Promise.reject(new DeniedError());
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        this.readyWaiters = this.readyWaiters.filter((f) => f !== ok);
        rej(new NotConnectedError());
      }, this.o.readyTimeoutMs);
      const ok = () => {
        clearTimeout(timer);
        res();
      };
      this.readyWaiters.push(ok);
    });
  }

  /** Number of held sends still waiting for the desktop. */
  get heldCount(): number {
    let n = 0;
    for (const p of this.pending.values()) if (p.held) n++;
    return n;
  }

  /** A request, with its outcome noted for "Include recent activity" (lib/activity.ts). */
  async call<T = any>(method: string, a: Record<string, unknown> = {}, onHeld?: (confirmId: string, why: HeldWhy) => void): Promise<T> {
    const held = onHeld && ((c: string, why: HeldWhy) => (note(`${method}: held (${why})`), onHeld(c, why)));
    const r = this.callRaw<T>(method, a, held).catch((e) => {
      // The desktop restarted and never saw this (ux's FRICTION 101): a read is asked again on the new channel.
      if (e instanceof UnheardError && READS.has(method)) return this.callRaw<T>(method, a, held);
      throw e;
    });
    r.then(
      (v) => {
        note(`${method}: ok`);
        if (method === 'status') this.o.onStatus(v as NodeStatus);
      },
      (e) => note(`${method}: ${(e as Error)?.message ?? e}`),
    );
    return r;
  }

  private async callRaw<T = any>(
    method: string,
    a: Record<string, unknown> = {},
    onHeld?: (confirmId: string, why: HeldWhy) => void,
  ): Promise<T> {
    await this.ready();
    const s = this.session!, t = this.transport!;
    const id = this.nextId++;
    const heardBefore = this.heard;
    return new Promise<T>((resolve, reject) => {
      const p: Pending = { method, resolve, reject, onHeld, held: null };
      p.timer = setTimeout(() => {
        this.finish(id, p);
        // Nothing at all heard since this was sent: the desktop no longer knows this channel (it restarted, and over
        // Nostr a frame on a channel it doesn't know gets no answer). End it, so the link starts again with hello,
        // rather than stay "Connected" to nobody (ux's FRICTION 101).
        if (this.transport === t && this.heard === heardBefore) {
          note('link: no answer at all; starting again');
          t.close();
        }
        reject(new LostError(PAYMENTS.has(method)
          ? 'Your desktop did not answer in time. Check your history before trying again.'
          : 'Your desktop did not answer in time.'));
      }, this.o.requestTimeoutMs);
      this.pending.set(id, p);
      // seal() resolves in counter order, so these sends go out in counter order.
      s.seal({ id, m: method, a }, true).then(
        (ct) => t.send({ t: 'm', ct }),
        (e) => {
          this.finish(id, p);
          reject(e);
        },
      );
    });
  }

  balance = () => this.call<Balance>('balance');
  history = (count = 10) => this.call<Tx[]>('history', { count: Math.min(50, count) });
  /** A new address; an owner's desktop also lists this wallet's member addresses at members-only houses. */
  receive = () => this.call<{ address: string; members?: MemberAddress[] }>('receive');
  nodeStatus = () => this.call<NodeStatus>('status');
  /** `auth`: Face ID over a `for: "send"` challenge, when this phone chose Face ID before each send. */
  send = (address: string, amount: number, onHeld?: (confirmId: string, why: HeldWhy) => void, auth?: AssertionParts) =>
    this.pay({ kind: 'send', address, amount }, onHeld, auth);
  /** A payment: sECX, or (desktop v0.2.5) a house's notes. The same guard as a send: Face ID when chosen, the daily
   * limit, the desktop's approval above it. */
  pay = (p: Payment, onHeld?: (confirmId: string, why: HeldWhy) => void, auth?: AssertionParts) => {
    // A note action in grams (desktop v0.7.2) sends whole mg; everything else, its sECX amount.
    const a: Record<string, unknown> = typeof p.units_mg === 'number' ? { units_mg: p.units_mg } : { amount: p.amount };
    if (p.kind === 'send' || p.kind === 'note-send') a.address = p.address;
    if (p.kind !== 'send') a.house = p.house;
    if (auth) a.auth = auth;
    return this.call<SendResult>(p.kind, a, onHeld);
  };
  /** Desktop v0.2.5: this wallet's notes by house, and the house directory. */
  notes = () => this.call<NoteHolding[]>('notes');
  houses = () => this.call<HouseInfo[]>('houses');

  // Face ID (relay/PROTOCOL.md, "Face ID: passkeys"). `invite` (desktop v0.2.8): making an invite to a house.
  authStart = (purpose: 'open' | 'send' | 'add' | 'change' | 'invite') =>
    this.call<{ challenge: string; cred?: string }>('auth-start', { for: purpose });
  async auth(x: AssertionParts) {
    await this.call<object>('auth', { ...x });
    this._joinWaiting.set(false); // a card still waiting came before this reply (tell_allows)
    this._locked.set(false);
  }
  async passkeyAdd(pk: string, cred: string, sends: boolean, x: AssertionParts) {
    await this.call<object>('passkey-add', { pk, cred, sends, ...x });
    this._locked.set(false);
  }
  /** Changing Face ID takes Face ID: `auth` is an assertion over a `for: "change"` challenge. */
  passkeySet = (sends: boolean, auth: AssertionParts) => this.call<object>('passkey-set', { sends, auth });

  /** The desktop took this phone's passkey away (Remove Face ID): if a request now goes through, unlock. */
  async unlockIfOpen(): Promise<boolean> {
    try {
      await this.call('status');
      this._locked.set(false);
      return true;
    } catch {
      return false;
    }
  }
  passkeyRemove = (auth: AssertionParts) => this.call<object>('passkey-remove', { auth });
  /** Answer an approval: Face ID over its challenge, or a decline. Either way its card goes, also when the desktop
   * no longer waits for it. */
  async approve(id: string, auth: AssertionParts) {
    await this.answer(id, { id, auth });
  }
  async decline(id: string) {
    await this.answer(id, { id, decline: true });
  }
  private async answer(id: string, a: Record<string, unknown>) {
    try {
      await this.call<object>('approve', a);
    } catch (e) {
      if (!/no longer waiting/.test((e as Error).message)) throw e;
    }
    this.dismiss(id);
  }
  /** Put a card away until the desktop asks again (its next session): "Not now", or the time ran out. */
  dismiss(id: string) {
    this._approvals.update((l) => l.filter((x) => x.id !== id));
  }

  // ----- Hosted wallets (desktop v0.2.8; relay/PROTOCOL.md, "Hosted wallets") -----

  /** The members-only and redeem-only houses this desktop's wallet runs: where this phone can invite people. */
  housesMine = () => this.call<MyHouse[]>('houses-mine');
  /** An invite to `house`, signed by this phone's Face ID over a `for: "invite"` challenge. */
  invite = (house: number, auth: AssertionParts) => this.call<{ url: string; secs: number }>('invite', { house, auth });
  /** Let the phone asking to join in: Face ID over the challenge its card carries. Its card goes either way. */
  async allow(id: string, auth: AssertionParts) {
    await this.answerAllow(id, { id, auth });
  }
  async declineAllow(id: string) {
    await this.answerAllow(id, { id, decline: true });
  }
  private async answerAllow(id: string, a: Record<string, unknown>) {
    try {
      await this.call<object>('allow', a);
    } catch (e) {
      if (!/no longer waiting/.test((e as Error).message)) throw e;
    }
    this.dismissAllow(id);
  }
  dismissAllow(id: string) {
    this._allows.update((l) => l.filter((x) => x.id !== id));
  }

  /** A hosted phone: its recovery words, while `status.step` is "words". */
  words = () => this.call<{ words: string[] }>('words');
  /** The words are written down: Face ID over a `for: "change"` challenge; the desktop then joins the house. */
  wordsOk = (auth: AssertionParts) => this.call<object>('words-ok', { auth });
  /** Move the money to the phone's own computer, at `address` (its new desktop's): Face ID over a `for: "change"`
   *  challenge. The house adds the address to its members, sends the notes and coins there, and says "moved". */
  moveHome = (address: string, auth: AssertionParts) => this.call<object>('move-home', { address, auth });
  /** Stop a move home that can't finish (back to an ordinary hosted wallet). */
  moveStop = (auth: AssertionParts) => this.call<object>('move-stop', { auth });
  /** To the new computer, before moving: it shows the address and says whether it is its wallet's (desktop v0.2.8). */
  moveNotice = (address: string, houseName: string) => this.call<{ mine: boolean }>('move-notice', { address, house_name: houseName });
}

export type { Bytes };
