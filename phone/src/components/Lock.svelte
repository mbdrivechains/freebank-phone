<script lang="ts">
  // The desktop asks for Face ID before it answers this session (this phone added a passkey). Safari asks only from
  // a tap, so the challenge is fetched first and the button goes straight to the prompt.
  import { onDestroy, onMount } from 'svelte';
  import { LostError, UnheardError, type PhoneClient } from '../lib/api';
  import { assertPasskey, passkeyError } from '../lib/passkey';
  import { joiningHouse } from '../lib/hosted';
  import { parsePayText, type PayRequest } from '../lib/paylink';
  import { fmtEcx } from '../lib/format';

  export let client: PhoneClient;
  /** A payment link the page was opened with, waiting behind the lock: it says whom it pays (ux, 12-02). */
  export let pay: string | null = null;
  let payReq: PayRequest | null = null;
  $: try {
    payReq = pay ? parsePayText(pay, location.origin) : null;
  } catch {
    payReq = null;
  }
  const joinWaiting = client.joinWaiting;

  let ch: { challenge: string; cred?: string } | null = null;
  let at = 0;
  let busy = false;
  let error = '';
  let connected = false;

  // A challenge lasts 2 minutes: a fresh one every 90 s while locked, and as the page shows again (a phone stops
  // timers while the page is hidden), so one tap opens it however long it waited (ux, 12-02). Never while a tap is
  // being checked: a new challenge replaces the one Face ID is signing.
  const FRESH_MS = 90_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    if (connected && !busy && Date.now() - at >= FRESH_MS) fetchChallenge();
  };
  const onVisible = () => document.visibilityState === 'visible' && refresh();
  onMount(() => {
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });
  onDestroy(() => clearTimeout(timer));

  async function fetchChallenge() {
    clearTimeout(timer);
    try {
      ch = await client.authStart('open');
      at = Date.now();
      error = '';
      timer = setTimeout(refresh, FRESH_MS);
      // No passkey any more (the desktop removed it): nothing to unlock.
      if (!ch.cred && (await client.unlockIfOpen())) return;
    } catch (e) {
      ch = null;
      error = (e as Error).message;
    }
  }
  // A challenge belongs to one session: fetch one on each (re)connection, the first included.
  const off = client.status.subscribe((s) => {
    connected = s === 'connected';
    if (connected) fetchChallenge();
  });
  onDestroy(off);

  async function unlock() {
    if (!ch) return;
    if (!ch.cred) {
      error = 'Your desktop has no Face ID for this phone. Open FreeBank again.';
      return;
    }
    // A challenge lasts 2 minutes: an old one is replaced, and the next tap uses the new one.
    if (Date.now() - at > 100_000) {
      await fetchChallenge();
      error = 'Tap again.';
      return;
    }
    busy = true;
    error = '';
    try {
      await client.auth(await assertPasskey(ch.challenge, ch.cred));
    } catch (e) {
      // The desktop went before the Face ID reached it (it restarted, or the app took over from its background part):
      // nothing was paid or sent, so not "check your history" (ux's FRICTION 104). The link starts again and brings
      // a new challenge.
      error = e instanceof UnheardError ? 'FreeBank restarted on your computer before that reached it. Tap Unlock again.'
        : e instanceof LostError ? 'The connection dropped before your computer answered. Tap Unlock again.'
        : passkeyError(e);
      await fetchChallenge(); // each challenge is good once
    } finally {
      busy = false;
    }
  }
</script>

<section class="card stack center" data-testid="locked">
  <h2>FreeBank is locked</h2>
  {#if payReq}
    <p data-testid="locked-pay"><b>Paying {payReq.name || 'a shop'}{payReq.amount !== null ? ` ${fmtEcx(payReq.amount)} sECX` : ''}.</b> Unlock to check the payment and confirm it.</p>
  {:else if $joiningHouse}
    <!-- Locked, the page can't ask whether the join has gone through since (ux, 12-03: "Joining…" after it was in). -->
    <p data-testid="locked-joining"><b>You were joining {$joiningHouse} when this locked.</b> Unlock to see whether you're in.</p>
  {:else if $joinWaiting}
    <p data-testid="locked-join"><b>Someone is asking to join your house.</b> Unlock to see who, and let them in.</p>
  {:else}
    <p>Your desktop asks for Face ID, your fingerprint or your phone's passcode before it answers this phone.</p>
  {/if}
  <button class="primary full" on:click={unlock} disabled={busy || !ch}>{busy ? 'Checking…' : 'Unlock with Face ID'}</button>
  {#if error}<p class="error small">{error}</p>{/if}
  {#if !ch && !busy}<button class="full" on:click={fetchChallenge}>Try again</button>{/if}
</section>

<style>
  .center {
    text-align: center;
    padding: 28px 18px;
  }
</style>
