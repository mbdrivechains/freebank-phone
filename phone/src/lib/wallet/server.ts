// The phone wallet's server (fbphoned, distribution phone-server/): what the phone asks it, and nothing it trusts
// beyond chain state. Sends are checked and signed on the phone (sign.ts). Receive addresses come from the phone's own
// keys, never from an answer here. Easynet only: a server whose genesis isn't easynet's FreeBank genesis is refused
// (legal's condition 1, security's review 2.7). An easynet reset changes the genesis, and this page with it.
export const EASYNET_GENESIS = 'dbccb30dfa6c9081ea038e042175b9bf77f7db1ba0dd5c7a95eecb6604e4a529'; // fb4bea0f, 2026-11-29

export interface ServerInfo {
  network: string;
  genesis: string;
  tip: number;
}

/** One line per transaction: `sats` is what left (negative) or came in, change already netted; `fee` a send's. */
export interface WalletTx {
  txid: string;
  category: 'send' | 'receive' | string;
  sats: number;
  fee: number;
  confirmations: number;
  time: number;
  address?: string;
}

export interface WalletView {
  /** Spendable, the wallet's own change included at once. */
  confirmed: number;
  /** Others' payments still waiting for a block. */
  pending: number;
  /** This wallet's own sends still waiting for a block (amount and fee). */
  sending?: number;
  used: string[];
  txs: WalletTx[];
  tip: number;
}

export class ServerError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class PhoneServer {
  constructor(
    readonly base: string,
    public token?: string,
    private readonly fetchFn: typeof fetch = (...a) => fetch(...a),
  ) {
    // http only for walks: a page served on localhost, or a script with no page at all (PW-N5).
    const walk = typeof location === 'undefined' || location.hostname === 'localhost';
    const ok = /^https:\/\/[^/]+$/.test(base) || (walk && /^http:\/\/(127\.0\.0\.1|localhost|172\.\d+\.\d+\.\d+)(:\d+)?$/.test(base));
    if (!ok) throw new Error('A server address starts with https:// and has no path.');
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let r: Response;
    try {
      r = await this.fetchFn(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new ServerError("The server didn't answer. Check this phone is online, or choose another server.", 0);
    }
    let j: unknown;
    try {
      j = await r.json();
    } catch {
      throw new ServerError("The server's answer couldn't be read.", r.status);
    }
    if (!r.ok) {
      const e = (j as { error?: unknown }).error;
      throw new ServerError(typeof e === 'string' ? e.slice(0, 300) : 'The server refused.', r.status);
    }
    return j as T;
  }

  /** The server's network, checked: easynet's FreeBank chain or nothing. */
  async info(): Promise<ServerInfo> {
    const i = await this.call<ServerInfo>('GET', '/v1/info');
    if (i.network !== 'easynet' || i.genesis !== EASYNET_GENESIS)
      throw new ServerError("This server isn't on FreeBank's easynet, the only network this page works on.", 0);
    return i;
  }

  async register(receive: string[], change: string[], restore: boolean): Promise<string> {
    const { token } = await this.call<{ token: string }>('POST', '/v1/register', { receive, change, restore });
    if (typeof token !== 'string' || token.length < 40) throw new ServerError('The server sent a bad sign-in.', 0);
    this.token = token;
    return token;
  }

  keys(receive: string[], change: string[]): Promise<{ receive: number; change: number }> {
    return this.call('POST', '/v1/keys', { receive, change });
  }

  wallet(): Promise<WalletView> {
    return this.call('GET', '/v1/wallet');
  }

  /** Build a send of `sats`, or of everything (`'all'`: the fee comes off the payment, no change). */
  build(to: string, sats: bigint | 'all', changePub: string): Promise<{ tx: string; prev: string[]; tip: number }> {
    if (sats === 'all') return this.call('POST', '/v1/build', { to, all: true, change: changePub });
    if (sats > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('That amount is too big.');
    return this.call('POST', '/v1/build', { to, sats: Number(sats), change: changePub });
  }

  /** Broadcast; the txid the server reports must be the one worked out on the phone. */
  async broadcast(tx: string, txid: string): Promise<string> {
    const r = await this.call<{ txid: string }>('POST', '/v1/broadcast', { tx });
    if (r.txid !== txid) throw new ServerError("The server reported a different payment than the one signed here.", 0);
    return r.txid;
  }

  forget(): Promise<{ ok: boolean }> {
    return this.call('POST', '/v1/forget');
  }
}
