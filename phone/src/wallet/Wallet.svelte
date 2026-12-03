<script lang="ts">
  // FreeBank's phone wallet, phase 1: plain sECX on easynet only, keys on this phone
  // (gateway/docs/distribution/PHONE_WALLET_PHASE1.md). Legal's conditions (note 2026-12-01-from-legal-phone-wallet-host):
  // easynet only in the build, its own words, the restore line, the L3 line, no mainnet.
  import { onDestroy, onMount } from 'svelte';
  import Qr from '../components/Qr.svelte';
  import Scanner from '../components/Scanner.svelte';
  import Copy from '../components/Copy.svelte';
  import { ios, standalone } from '../lib/homescreen';
  import Words from './Words.svelte';
  import { addressOf, publicKeys, rootOfEntropy, unhex, wipeRoot, wordsOf, wordsProblem } from '../lib/wallet/keys';
  import { NoPrf, Refused, sealKey, unseal } from '../lib/wallet/seal';
  import { PhoneServer, type WalletView } from '../lib/wallet/server';
  import { check, fmt, sign, type Checked, type OwnKey } from '../lib/wallet/sign';
  import { askToKeep, deleteWallet, loadWallet, saveWallet, type ServerChoice, type WalletRecord } from '../lib/wallet/store';
  import {
    askFaucet,
    inviteLink,
    makeWallet,
    nextChange,
    nextReceive,
    payeeOf,
    readInvite,
    satsOf,
    TOPUP,
    useServer,
    type Invite,
    type Listed,
  } from '../lib/wallet/flow';

  export let invite: Invite | null = null;
  export let inviteError = '';
  export let listed: Listed[] = [];
  export let faucet = '';
  /** The commit this page was built from (deploy-wallet.sh), to compare with the public repo. */
  export let commit = 'dev';

  // An iPhone gives a Home Screen icon its own storage: a wallet made in Safari isn't in the Home Screen app.
  const iphoneInSafari = ios() && !standalone();
  const L3 = 'easynet is a public test network. Its coins, notes and tokens have no value, and it may be restarted. Never pay for them or accept them as payment.';
  const RESTORE_LINE = 'Test network only. Never type recovery words that hold real coins (eCash, bitcoin or any other) into this page.';
  const NO_PRF =
    "This phone's browser can't lock a wallet with Face ID, a fingerprint or the screen lock here, so this page won't make one. Try Safari on iPhone (iOS 18 or later) or Chrome on Android.";
  /** The no-PRF line, said for an iPhone in its own terms (ux's 81). */
  function noPrfLine(): string {
    if (!ios()) return NO_PRF;
    const m = /OS (\d+)_/.exec(navigator.userAgent);
    if (m && Number(m[1]) < 18) return 'This iPhone needs iOS 18 or later for this wallet: Settings › General › Software Update.';
    return "This iPhone can't lock a wallet with Face ID here. It needs iOS 18 or later. If a password manager other than Apple's Passwords offered to save the passkey, try Apple's Passwords.";
  }
  // A refused Face ID, in plain words (ux's 78). After the second, the way back: the words.
  let refusals = 0;
  const LOST =
    " If this phone has lost the wallet's passkey (clearing the browser can do that), bring the wallet back with your twelve words: Settings › Remove this wallet from this phone, then I have my words.";
  function refusedLine(nothingSent: boolean): string {
    refusals++;
    return `Face ID didn't open your wallet.${nothingSent ? ' Nothing was sent.' : ''} Try again.${refusals >= 2 ? LOST : ''}`;
  }

  type Screen = 'loading' | 'first' | 'make' | 'restore' | 'server' | 'words' | 'home' | 'receive' | 'send' | 'review' | 'sent' | 'settings' | 'showwords' | 'invite';
  let screen: Screen = 'loading';
  let w: WalletRecord | null = null;
  let view: WalletView | null = null;
  let error = '';
  let busy = false;
  let shownWords = '';
  let serverAfter: Screen = 'home';

  // ---- loading ----
  onMount(async () => {
    try {
      w = await loadWallet();
    } catch {
      w = null;
    }
    screen = !w ? 'first' : !w.server ? 'server' : 'home';
    if (w?.server) refresh();
    document.addEventListener('visibilitychange', onVisible);
  });
  let timer: ReturnType<typeof setInterval> | undefined = setInterval(() => {
    if (document.visibilityState === 'visible' && w?.token && (screen === 'home' || screen === 'receive')) refresh();
  }, 30_000);
  onDestroy(() => {
    clearInterval(timer);
    timer = undefined;
    document.removeEventListener('visibilitychange', onVisible);
  });
  function onVisible() {
    if (document.visibilityState === 'visible' && w?.token) refresh();
  }

  /** Move to another screen; the old screen's error goes with it (ux's 78). */
  function go(to: Screen) {
    error = '';
    sharedNote = '';
    screen = to;
  }

  function server(): PhoneServer {
    return new PhoneServer(w!.server!.base, w!.token);
  }

  // The block a pending payment was first seen at: once two later blocks come without it, Home says so (ux's 76, 102).
  let pendingSince: number | null = null;
  async function refresh() {
    if (!w?.token) return;
    try {
      view = await server().wallet();
      const waiting = view.pending > 0 || (view.sending ?? 0) > 0;
      pendingSince = !waiting ? null : pendingSince ?? view.tip;
      if (w.expecting && view.txs.some((t) => t.category === 'receive')) {
        w = { ...w, expecting: undefined };
        await saveWallet(w);
      }
      error = '';
    } catch (e) {
      error = (e as Error).message;
    }
  }

  $: used = new Set(view?.used ?? []);
  $: receiveAddress = w ? nextReceive(w, used) : '';
  $: host = w?.server ? new URL(w.server.base).host : '';
  $: chosenBy = !w?.server ? '' : w.server.by === 'link' ? `came with ${w.server.from}'s link` : w.server.by === 'list' ? "from this page's list" : 'chosen by you';
  $: receiving = view?.txs.some((t) => t.category === 'receive') ?? false;
  // Not at the first block after it: the node bids once per eCash block, as it arrives, so a payment made after that
  // bid always waits for the next FreeBank block (FB-23). Only when the one after that comes without it too, as the
  // desktop's receipt does (ux's FRICTION 102).
  $: missedBlock = view !== null && pendingSince !== null && view.tip > pendingSince + 1;

  // ---- make and restore ----
  async function make(words?: string) {
    error = '';
    busy = true;
    try {
      const made = await makeWallet(words);
      restoreText = '';
      w = made.record;
      shownWords = made.words ?? '';
      askToKeep();
      if (invite) {
        const ok = await chooseServer({ base: invite.server, by: 'link', from: invite.name });
        if (!ok) {
          error = `${invite.name}'s server didn't answer. Pick another; ${invite.name} can still pay you.`;
          serverAfter = 'home';
          screen = 'server';
        }
      } else {
        serverAfter = 'home';
        screen = 'server';
      }
    } catch (e) {
      if (e instanceof NoPrf) noPrf = true;
      error =
        e instanceof NoPrf ? noPrfLine() : e instanceof Refused ? "Face ID didn't finish, so no wallet was made. Try again." : (e as Error).message;
    } finally {
      busy = false;
    }
  }
  /** Set once this phone has shown it can't seal a wallet: Make and Bring back stay grey (ux's 81). */
  let noPrf = false;

  let restoreText = '';
  $: restoreProblem = restoreText.trim() ? wordsProblem(restoreText) : null;

  // ---- the server ----
  let otherServer = '';
  async function chooseServer(choice: ServerChoice): Promise<boolean> {
    if (!w) return false;
    error = '';
    busy = true;
    try {
      const old = w.server && w.token ? new PhoneServer(w.server.base, w.token) : null;
      w = await useServer(w, choice);
      if (old) old.forget().catch(() => {});
      if (invite && !w.expecting && !receiving) {
        w = { ...w, expecting: invite.name };
        await saveWallet(w);
      }
      await refresh();
      if (!invite && !w.restored && !w.faucet && faucet && serverAfter === 'home') await getCoins();
      screen = serverAfter;
      return true;
    } catch (e) {
      error = (e as Error).message;
      return false;
    } finally {
      busy = false;
    }
  }
  function useOther() {
    const base = otherServer.trim().replace(/\/+$/, '');
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(base)) {
      error = 'A server address looks like https://example.com';
      return;
    }
    chooseServer({ base, by: 'you' });
  }

  // ---- coins ----
  let faucetNote = '';
  async function getCoins() {
    if (!w) return;
    faucetNote = '';
    try {
      const r = await askFaucet(faucet, nextReceive(w, used));
      w = { ...w, faucet: { at: Date.now(), txid: r.txid } };
      await saveWallet(w);
    } catch (e) {
      faucetNote = (e as Error).message;
    }
  }

  // ---- words ----
  async function wordsChecked() {
    if (!w) return;
    shownWords = '';
    w = { ...w, checked: true };
    await saveWallet(w);
    screen = 'home';
  }
  async function openWords(then: Screen) {
    if (!w) return;
    error = '';
    try {
      const key = await sealKey(w.id, w.cred);
      refusals = 0;
      const e = await unseal(key, w.sealed, w.id, w.cred);
      shownWords = wordsOf(e);
      e.fill(0);
      screen = then;
    } catch (e) {
      error = e instanceof NoPrf ? noPrfLine() : e instanceof Refused ? refusedLine(false) : (e as Error).message;
    }
  }

  // ---- send ----
  let scanning = false;
  function scanned(text: string): { value: string } | { wrong: string } {
    try {
      return { value: payeeOf(text).address };
    } catch (e) {
      return { wrong: (e as Error).message };
    }
  }
  let to = '';
  let amountText = '';
  let sendAll = false;
  let checked: Checked | null = null;
  let sentTxid = '';
  async function review() {
    if (!w || !w.checked) return; // Send stays locked until the words are checked, not only in the UI (PW-N2)
    error = '';
    busy = true;
    try {
      const payee = payeeOf(to).address;
      const sats = sendAll ? ('all' as const) : satsOf(amountText);
      const ch = nextChange(w, used);
      const b = await server().build(payee, sats, ch.pub);
      const own: OwnKey[] = [
        ...w.receive.map((pub, k) => ({ chain: 0 as const, k, pub })),
        ...w.change.map((pub, k) => ({ chain: 1 as const, k, pub })),
      ];
      checked = check(b, payee, sats, { chain: 1, k: ch.k, pub: ch.pub }, own, b.tip);
      screen = 'review';
    } catch (e) {
      error = `${(e as Error).message} Nothing was sent.`;
    } finally {
      busy = false;
    }
  }
  async function pay() {
    if (!w || !checked || !w.checked) return;
    error = '';
    sentTxid = '';
    busy = true;
    let entropy: Uint8Array | null = null;
    let root = null;
    let atServer = false;
    try {
      const key = await sealKey(w.id, w.cred);
      refusals = 0;
      entropy = await unseal(key, w.sealed, w.id, w.cred);
      root = rootOfEntropy(entropy);
      const s = sign(checked, root);
      // Keep keys ahead of use while the words are open: a fresh batch once fewer than 5 are left unused.
      const usedNow = new Set([...used, ...checked.keys.map((k) => addressOf(unhex(k.pub)))]);
      const freeChange = w.change.filter((p) => !usedNow.has(addressOf(unhex(p)))).length;
      const freeReceive = w.receive.filter((p) => !usedNow.has(addressOf(unhex(p)))).length;
      const more = {
        receive: freeReceive < 5 ? publicKeys(root, 0, w.receive.length, TOPUP) : [],
        change: freeChange < 6 ? publicKeys(root, 1, w.change.length, TOPUP) : [],
      };
      atServer = true;
      sentTxid = await server().broadcast(s.hex, s.txid);
      if (more.receive.length || more.change.length) {
        await server().keys(more.receive, more.change);
        w = { ...w, receive: [...w.receive, ...more.receive], change: [...w.change, ...more.change] };
        await saveWallet(w);
      }
      screen = 'sent';
      to = '';
      amountText = '';
      sendAll = false;
      checked = null;
      refresh();
    } catch (e) {
      // "Or change server" only when the server was the trouble (ux's 78).
      const msg = (e as Error).message;
      error =
        e instanceof NoPrf
          ? noPrfLine()
          : e instanceof Refused
            ? refusedLine(true)
            : sentTxid
              ? msg
              : atServer
                ? `${msg} Nothing was sent. Try again, or change server.`
                : `${msg} Nothing was sent.`;
    } finally {
      entropy?.fill(0);
      if (root) wipeRoot(root);
      busy = false;
    }
  }

  // ---- invite ----
  let inviteName = '';
  $: myInvite = w?.server && inviteName.trim() ? inviteLink(location.origin + location.pathname, inviteName.trim().slice(0, 30), w.server.base, null) : '';

  // ---- settings ----
  let confirmForget = false;
  let forgotNote = '';
  async function forgetHere() {
    confirmForget = false;
    if (!w?.token) return;
    try {
      await server().forget();
    } catch {
      /* the server may be gone; forget locally anyway */
    }
    w = { ...w, token: undefined, server: undefined };
    await saveWallet(w);
    forgotNote = 'The server has forgotten this phone. Your coins stay yours: choose a server to see them again.';
    serverAfter = 'home';
    screen = 'server';
  }
  let confirmRemove = false;
  async function removeWallet() {
    if (w?.token) server().forget().catch(() => {});
    await deleteWallet();
    w = null;
    view = null;
    confirmRemove = false;
    screen = 'first';
  }

  // Where the phone has no share sheet, copy instead and say so (ux's 80).
  let sharedNote = '';
  async function share(text: string) {
    sharedNote = '';
    if (!navigator.share) {
      try {
        await navigator.clipboard.writeText(text);
        sharedNote = 'Copied. Paste it into a message.';
      } catch {
        sharedNote = "This browser can't share or copy here. Show the code instead.";
      }
      return;
    }
    try {
      await navigator.share({ text });
    } catch {
      /* cancelled */
    }
  }

  /** An address in groups of four, for reading against another screen. */
  function grouped(a: string): string {
    return a.replace(/(.{4})/g, '$1 ').trim();
  }
  $: restoredRecently = !!w?.restored && Date.now() - (w?.created ?? 0) < 3_600_000;
  $: faucetFresh = !!w?.faucet && Date.now() - w.faucet.at < 2 * 3_600_000;

  function when(t: number): string {
    return new Date(t * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
</script>

<main class="page">
  <header class="top">
    <span class="brand">☉ FreeBank</span>
    <span class="net">easynet test wallet</span>
  </header>

  {#if error}<p class="error card" role="alert">{error}</p>{/if}

  {#if screen === 'loading'}
    <div class="spinner" aria-label="Loading"></div>
  {:else if screen === 'first'}
    <section class="stack">
      {#if inviteError}<p class="error">{inviteError}</p>{/if}
      {#if invite}
        <h2>{invite.name} wants to pay you</h2>
        <p>
          FreeBank is money you hold on your own phone. Make a wallet here, then show {invite.name} your code{invite.sats ? ` for ${fmt(invite.sats)} sECX` : ''}.
        </p>
      {:else}
        <h2>A FreeBank wallet on this phone</h2>
        <p>FreeBank is money you hold on your own phone. This wallet keeps its keys here, locked by your phone's Face ID, fingerprint or screen lock, and nobody else can move them.</p>
      {/if}
      <p class="muted small">{L3}</p>
      {#if iphoneInSafari && !noPrf}
        <p class="card small" data-testid="homescreen-first">
          <b>On iPhone, put this page on your Home Screen first, then make your wallet there.</b> Tap Share, then Add to
          Home Screen. Safari clears a page's wallet after a week away; the Home Screen app keeps its own, so a wallet
          made here in Safari wouldn't be in it.
        </p>
      {/if}
      <button class="primary full" disabled={busy || noPrf} on:click={() => make()}>{busy ? 'Making your wallet…' : 'Make my wallet'}</button>
      <button class="full" disabled={busy || noPrf} on:click={() => go('restore')}>I have my words</button>
      <p class="muted small">If you made a wallet here before and it's gone, your browser may have cleared it after a week away. Your twelve words bring it back.</p>
    </section>
  {:else if screen === 'restore'}
    <form class="stack" on:submit|preventDefault={() => make(restoreText)}>
      <h2>Bring back your wallet</h2>
      <p class="warn card">{RESTORE_LINE}</p>
      <label for="restore">Your twelve words, in order</label>
      <textarea
        id="restore"
        rows="4"
        class="mono"
        bind:value={restoreText}
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
        data-testid="restore-words"
      ></textarea>
      {#if restoreProblem}<p class="error">{restoreProblem}</p>{/if}
      <button class="primary full" type="submit" disabled={busy || noPrf || !restoreText.trim() || !!restoreProblem}>{busy ? 'Bringing it back…' : 'Bring it back'}</button>
      <button class="plain full" type="button" on:click={() => go('first')}>Back</button>
    </form>
  {:else if screen === 'server'}
    <section class="stack">
      <h2>Choose a server</h2>
      {#if forgotNote}<p class="card">{forgotNote}</p>{/if}
      <p>The wallet needs a server to see the network and send your payments. The server you use sees your IP address, your addresses and your balances. You can change it.</p>
      {#each listed as s}
        <button class="full server" disabled={busy} on:click={() => chooseServer({ base: s.base, by: 'list' })}>
          <span class="mono">{new URL(s.base).host}</span>
          <span class="muted small">{s.who}</span>
        </button>
      {/each}
      <form class="stack" on:submit|preventDefault={useOther}>
        <label for="other">Another server</label>
        <input id="other" class="mono" placeholder="https://" bind:value={otherServer} autocomplete="off" autocapitalize="off" spellcheck="false" />
        <button class="full" type="submit" disabled={busy || !otherServer.trim()}>Use this server</button>
      </form>
      {#if busy}<div class="spinner" aria-label="Connecting"></div>{/if}
    </section>
  {:else if screen === 'words'}
    <Words words={shownWords} on:done={wordsChecked} />
  {:else if screen === 'showwords'}
    <Words words={shownWords} check={false} on:back={() => ((shownWords = ''), go('settings'))} />
  {:else if screen === 'home' && w}
    <section class="stack">
      <div class="card balance">
        <div class="muted small">Balance</div>
        <div class="big" data-testid="balance">{view ? fmt(BigInt(view.confirmed)) : '…'} <span class="unit">sECX</span></div>
        {#if view && view.pending > 0}<div class="pending">+{fmt(BigInt(view.pending))} sECX on its way · pending until the next block or the one after (usually 10 to 40 minutes). You can close this page.</div>{/if}
        {#if view && (view.sending ?? 0) > 0}<div class="pending">−{fmt(BigInt(view.sending ?? 0))} sECX sending · pending until the next block or the one after</div>{/if}
        {#if missedBlock}<div class="muted small">Two blocks came without it. It usually goes in the next one, within 10 to 40 minutes.</div>{/if}
        {#if view && restoredRecently && view.pending === 0 && !(view.sending ?? 0)}<div class="muted small">Payments still waiting for a block show here once they're in one.</div>{/if}
      </div>

      {#if w.expecting && !receiving}
        <div class="card stack">
          <p><b>Waiting for {w.expecting} to pay{invite?.sats ? ` ${fmt(invite.sats)} sECX` : ''}.</b> Show or send {w.expecting} your code again.</p>
          <Qr text={receiveAddress} label="Your FreeBank address" />
          <p class="mono addr small">{grouped(receiveAddress)}</p>
          <div class="row">
            <button class="full" on:click={() => share(receiveAddress)}>Send this to {w.expecting}</button>
          </div>
          {#if sharedNote}<p class="muted small">{sharedNote}</p>{/if}
        </div>
      {:else if faucetFresh && !receiving}
        <p class="card">easynet's faucet is sending you test coins. They arrive with the next block or the one after (usually 10 to 40 minutes).</p>
      {/if}
      {#if faucetNote}<p class="card warn">{faucetNote}</p>{/if}

      {#if !w.checked}
        <div class="card stack">
          <p><b>While you wait: write down your twelve words.</b> They are the only way back to this wallet. Send stays locked until you've checked them.</p>
          <button class="primary full" on:click={() => (shownWords ? (screen = 'words') : openWords('words'))}>Show my words</button>
        </div>
      {/if}

      <div class="row">
        <button class="full" on:click={() => go('receive')}>Receive</button>
        <button class="full" disabled={!w.checked} on:click={() => go('send')}>Send</button>
      </div>
      {#if !w.faucet && !w.restored && faucet}<button class="plain full" on:click={getCoins}>Get easynet test coins</button>{/if}

      {#if view && view.txs.length}
        <h3>Recent</h3>
        <ul class="txs">
          {#each [...view.txs].reverse() as t}
            <li>
              <span>{t.category === 'receive' ? 'Received' : t.sats === 0 ? 'Moved within this wallet' : 'Sent'}</span>
              <span class="amt"><span class="mono">{t.sats > 0 ? '+' : ''}{fmt(BigInt(t.sats))}</span>{#if t.fee}<span class="muted small">fee {fmt(BigInt(t.fee))}</span>{/if}</span>
              <span class="muted small">{t.confirmations > 0 ? when(t.time) : 'pending'}</span>
            </li>
          {/each}
        </ul>
      {/if}

      <p class="muted small server-line">Server: <span class="mono">{host}</span>, {chosenBy}. <button class="plain" on:click={() => ((serverAfter = 'home'), go('server'))}>Change</button></p>
      <div class="row">
        <button class="plain" on:click={() => go('invite')}>Invite someone</button>
        <button class="plain" on:click={() => go('settings')}>Settings</button>
      </div>
    </section>
  {:else if screen === 'receive' && w}
    <section class="stack">
      <h2>Receive sECX</h2>
      <Qr text={receiveAddress} label="Your FreeBank address" />
      <p class="mono addr" data-testid="address">{receiveAddress}</p>
      <div class="row">
        <Copy text={receiveAddress} label="Copy" />
        <button class="full" on:click={() => share(receiveAddress)}>Share</button>
      </div>
      {#if sharedNote}<p class="muted small">{sharedNote}</p>{/if}
      <p class="muted small">Only send sECX on easynet to this address.</p>
      <button class="plain full" on:click={() => go('home')}>Back</button>
    </section>
  {:else if screen === 'send' && w}
    {#if scanning}
      <Scanner
        hint="Point the camera at the FreeBank address."
        accept={scanned}
        on:value={(e) => ((to = e.detail), (scanning = false))}
        on:cancel={() => (scanning = false)}
        on:failed={(e) => ((error = e.detail.text), (scanning = false))}
      />
    {:else}
      <form class="stack" on:submit|preventDefault={review}>
        <h2>Send sECX</h2>
        <label for="to">To</label>
        <input id="to" class="mono" bind:value={to} placeholder="X…" autocomplete="off" autocapitalize="off" spellcheck="false" data-testid="send-to" />
        <button class="full" type="button" on:click={() => (scanning = true)}>Scan a code</button>
        <label for="amt">Amount (sECX)</label>
        {#if sendAll}
          <p class="card">Everything: {view ? fmt(BigInt(view.confirmed)) : '…'} sECX, less the fee. <button class="plain" type="button" on:click={() => (sendAll = false)}>Type an amount</button></p>
        {:else}
          <input id="amt" class="mono" bind:value={amountText} inputmode="decimal" autocomplete="off" data-testid="send-amount" />
          {#if view}<p class="muted small">You have {fmt(BigInt(view.confirmed))} sECX. <button class="plain" type="button" on:click={() => ((sendAll = true), (amountText = ''))}>Send all</button></p>{/if}
        {/if}
        <button class="primary full" type="submit" disabled={busy || !to.trim() || (!sendAll && !amountText.trim())}>{busy ? 'Building…' : 'Continue'}</button>
        <button class="plain full" type="button" on:click={() => ((error = ''), (sendAll = false), (screen = 'home'))}>Cancel</button>
      </form>
    {/if}
  {:else if screen === 'review' && checked}
    <section class="stack">
      <h2>Check before you pay</h2>
      <dl class="card review" data-testid="review">
        <dt>To</dt><dd class="mono addr">{grouped(checked.payee)}</dd>
        <dt>Amount</dt><dd>{fmt(checked.amount)} sECX</dd>
        <dt>Fee</dt><dd>{fmt(checked.fee)} sECX</dd>
        <dt>Total</dt><dd><b>{fmt(checked.spent)} sECX</b></dd>
        {#if view}<dt>Left in your wallet</dt><dd>{fmt(BigInt(view.confirmed) - checked.spent)} sECX</dd>{/if}
      </dl>
      <p class="muted small">This phone read these from the payment itself before signing. It arrives with the next block or the one after (usually 10 to 40 minutes on easynet).</p>
      <button class="primary full" disabled={busy} on:click={pay}>{busy ? 'Paying…' : 'Pay with Face ID'}</button>
      <button class="plain full" on:click={() => ((checked = null), (error = ''), (screen = 'send'))}>Back</button>
    </section>
  {:else if screen === 'sent'}
    <section class="stack">
      <h2>Sent</h2>
      <p>Your payment is on its way. It confirms with the next block or the one after (usually 10 to 40 minutes on easynet).</p>
      <p class="muted small">Payment id</p>
      <p class="mono small addr">{sentTxid}</p>
      <button class="primary full" on:click={() => ((error = ''), (screen = 'home'))}>Done</button>
    </section>
  {:else if screen === 'invite' && w}
    <section class="stack">
      <h2>Invite someone</h2>
      <p>They open your link, make a wallet on their phone, and show you their code. Then you pay it.</p>
      <label for="iname">Your name, as they'll see it</label>
      <input id="iname" bind:value={inviteName} maxlength="30" autocomplete="off" />
      {#if myInvite}
        <Qr text={myInvite} label="Your invite link" />
        <div class="row">
          <Copy text={myInvite} label="Copy link" />
          <button class="full" on:click={() => share(myInvite)}>Share</button>
        </div>
        {#if sharedNote}<p class="muted small">{sharedNote}</p>{/if}
        <p class="muted small">The link carries your name and your server, nothing else.</p>
      {/if}
      <button class="plain full" on:click={() => go('home')}>Back</button>
    </section>
  {:else if screen === 'settings' && w}
    <section class="stack">
      <h2>Settings</h2>
      <button class="full" on:click={() => openWords('showwords')}>Show my twelve words</button>
      <div class="card stack">
        <p>Server: <span class="mono">{host}</span>, {chosenBy}.</p>
        <p class="muted small">{view ? `Answering · block ${view.tip}` : error ? 'Not answering' : 'Checking…'}</p>
        <button class="full" on:click={() => ((serverAfter = 'settings'), go('server'))}>Change server</button>
        {#if !confirmForget}
          <button class="full" on:click={() => (confirmForget = true)}>Forget me on this server</button>
        {:else}
          <p class="small">The server deletes its list of this wallet's addresses. Your coins stay yours; you'll choose a server again to see them.</p>
          <button class="full" on:click={forgetHere}>Forget me</button>
          <button class="plain full" on:click={() => (confirmForget = false)}>Keep it</button>
        {/if}
        <p class="muted small">The server keeps a list of this wallet's addresses until it forgets you, or after 30 days without a visit.</p>
      </div>
      {#if !confirmRemove}
        <button class="danger full" on:click={() => (confirmRemove = true)}>Remove this wallet from this phone</button>
      {:else}
        <div class="card stack">
          {#if !w.checked}<p class="error"><b>You haven't checked your twelve words yet.</b> Show them and check them first.</p>{/if}
          <p><b>Only with your twelve words written down.</b> Without them, the coins in this wallet are gone for good.</p>
          <button class="danger full" on:click={removeWallet}>Remove it</button>
          <button class="plain full" on:click={() => (confirmRemove = false)}>Keep it</button>
        </div>
      {/if}
      <p class="muted small">{L3}</p>
      <p class="muted small">This page: build <span class="mono" data-testid="commit">{commit}</span>.</p>
      <button class="plain full" on:click={() => go('home')}>Back</button>
    </section>
  {/if}
</main>

<style>
  .page {
    max-width: 480px;
    margin: 0 auto;
    padding: 16px;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: 16px;
  }
  .brand {
    font-weight: 700;
    color: var(--accent);
  }
  .net {
    color: var(--warn);
    font-size: 13px;
    font-weight: 600;
  }
  .balance .big {
    font-size: 34px;
    font-weight: 700;
  }
  .unit {
    font-size: 16px;
    color: var(--muted);
  }
  .pending {
    color: var(--warn);
    font-size: 14px;
    margin-top: 6px;
  }
  .row {
    display: flex;
    gap: 10px;
  }
  .addr {
    overflow-wrap: anywhere;
  }
  .server {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    text-align: left;
  }
  .warn {
    color: var(--warn);
  }
  textarea {
    width: 100%;
    border: 1px solid var(--border);
    background: var(--inset);
    color: var(--text);
    border-radius: 10px;
    padding: 10px;
    font-size: 16px;
  }
  .txs {
    list-style: none;
    padding: 0;
  }
  .txs li {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 0;
    border-bottom: 1px solid var(--border);
  }
  .amt {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
  }
  .txs li > span:first-child {
    flex: 1;
  }
  .review {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 8px 14px;
  }
  .review dt {
    color: var(--muted);
  }
  .server-line .plain {
    min-height: auto;
    padding: 0 4px;
    color: var(--accent);
  }
</style>
