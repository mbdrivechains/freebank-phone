<script lang="ts">
  // Your notes, house by house (desktop v0.2.5, `notes`), with what can be done with each: send, redeem, demand.
  import { createEventDispatcher, onMount } from 'svelte';
  import { typeLabel, type NoteHolding, type PaymentKind, type PhoneClient, type Status } from '../lib/api';
  import { fmtEcx, fmtGrams } from '../lib/format';
  import Back from './Back.svelte';

  export let client: PhoneClient;
  export let status: Status;
  const dispatch = createEventDispatcher<{
    back: void;
    houses: void;
    act: { holding: NoteHolding; kind: PaymentKind };
  }>();

  let notes: NoteHolding[] | null = cache;
  let loading = false;
  let error = '';

  async function load() {
    if (loading) return;
    loading = true;
    error = '';
    try {
      notes = cache = await client.notes();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    if (status === 'connected') load();
  });
  let last: Status | null = null;
  $: if (status !== last) {
    if (status === 'connected' && last !== null) load();
    last = status;
  }

  // A gram-notes chain (desktop v0.7.1 says so): notes count grams of gold, and this page moves them only in sECX, so
  // they're shown in grams and moved from the desktop for now.
  $: grams = !!notes?.some((n) => n.unit === 'mg');
  $: plain = !!notes?.length && notes.every((n) => n.unit !== 'mg');

  /** Notes not under demand: they can be sent or demanded. */
  const free = (n: NoteHolding) =>
    n.unit === 'mg'
      ? Math.max(0, (n.units_mg ?? 0) - (n.demanded_mg ?? 0))
      : Math.max(0, Math.round((n.amount - n.demanded) * 1e8) / 1e8);
  const redeemable = (n: NoteHolding) => (n.unit === 'mg' ? n.redeemable_mg ?? 0 : n.redeemable);
</script>

<script context="module" lang="ts">
  let cache: NoteHolding[] | null = null;
</script>

<Back title="Notes" on:back={() => dispatch('back')} />

<section class="stack" data-testid="notes">
  <div class="head">
    <p class="muted small">
      {grams
        ? 'Notes are claims on a house, counted in grams of gold and paid in sECX at a rate each house sets itself and can lower at any time.'
        : plain
          ? 'Notes are claims on a house, paid in sECX, one for one.'
          : 'Notes are claims on a house.'}
    </p>
    <button class="plain refresh" on:click={load} disabled={loading || status !== 'connected'} aria-label="Refresh">
      {#if loading}<span class="spinner"></span>{:else}↻{/if}
    </button>
  </div>

  {#if error}<p class="error small" data-testid="notes-error">{error}</p>{/if}

  {#if notes && notes.length === 0}
    <p class="muted">You hold no notes yet.</p>
  {:else if notes}
    {#each notes as n (n.house)}
      <div class="card stack note" data-testid="note">
        <div class="top">
          <div>
            <div class="name">{n.name ?? `House #${n.house}`}</div>
            <div class="muted small">House #{n.house}</div>
          </div>
          <div class="badges">
            <span class="badge s-{n.state}">{n.state_name}</span>
            {#if typeLabel(n.type)}<span class="badge members" data-testid="note-type">{typeLabel(n.type)}</span>{/if}
          </div>
        </div>
        {#if n.unit === 'mg'}
          <div class="big">{fmtGrams(n.units_mg)} <span class="unit">g</span></div>
          {#if (n.demanded_mg ?? 0) > 0}
            <p class="small muted">{fmtGrams(n.demanded_mg)} g under demand.</p>
          {/if}
        {:else}
        <div class="big">{fmtEcx(n.amount)} <span class="unit">sECX</span></div>
        {#if n.demanded > 0}
          <p class="small muted">
            {fmtEcx(n.demanded)} sECX under demand{n.state === 'd' ? `, in the payout queue${n.rate_bps ? ` at ${n.rate_bps / 100}% a year` : ''}` : ''}.
          </p>
        {/if}
        {/if}
        <div class="acts">
          <!-- A redeem-only house's notes go only back to the house (or onto the holder's own key, done on the desktop). -->
          {#if n.type !== 'redeem'}
            <button disabled={free(n) <= 0 || status !== 'connected'} on:click={() => dispatch('act', { holding: n, kind: 'note-send' })}>Send</button>
          {/if}
          <button disabled={!n.can_redeem || redeemable(n) <= 0 || status !== 'connected'} on:click={() => dispatch('act', { holding: n, kind: 'note-redeem' })}>Redeem</button>
          <button disabled={!n.can_demand || free(n) <= 0 || status !== 'connected'} on:click={() => dispatch('act', { holding: n, kind: 'note-demand' })}>Demand</button>
        </div>
      </div>
    {/each}
  {:else if status !== 'connected'}
    <p class="muted">Waiting for your desktop…</p>
  {:else if !error}
    <p class="muted"><span class="spinner"></span></p>
  {/if}

  <button class="full" on:click={() => dispatch('houses')}>All houses</button>
</section>

<style>
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .refresh {
    font-size: 22px;
    min-width: 48px;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 8px;
  }
  .name {
    font-weight: 650;
    font-size: 17px;
  }
  .big {
    font-size: 28px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .big .unit {
    font-size: 16px;
    color: var(--accent);
  }
  .acts {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
</style>
