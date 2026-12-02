<script lang="ts">
  // The twelve words: shown once Face ID opens them, then three asked back (security's review 1.2: a string only to
  // show them, never on the clipboard; the inputs don't teach the keyboard).
  import { createEventDispatcher, onDestroy } from 'svelte';

  export let words: string;
  /** false when only showing them again from Settings. */
  export let check = true;

  const dispatch = createEventDispatcher<{ done: void; back: void }>();
  let list = words.split(' ');
  let stage: 'show' | 'ask' = 'show';
  let asked: number[] = [];
  let answers = ['', '', ''];
  let wrong = '';

  function pick(): number[] {
    const all = Array.from({ length: list.length }, (_, i) => i);
    const out: number[] = [];
    const r = crypto.getRandomValues(new Uint32Array(3));
    for (let i = 0; i < 3; i++) out.push(all.splice(r[i] % all.length, 1)[0]);
    return out.sort((a, b) => a - b);
  }

  function ask() {
    asked = pick();
    answers = ['', '', ''];
    wrong = '';
    stage = 'ask';
  }

  function submit() {
    const bad = asked.findIndex((p, i) => answers[i].trim().toLowerCase() !== list[p]);
    if (bad < 0) {
      dispatch('done');
      return;
    }
    wrong = `Word ${asked[bad] + 1} doesn't match. Look at your words again.`;
    stage = 'show';
  }

  onDestroy(() => {
    list = [];
    words = '';
    answers = ['', '', ''];
  });
</script>

{#if stage === 'show'}
  <section class="stack">
    <h2>Your twelve words</h2>
    <p>Write them on paper, in order, and keep it safe. They are the only way back to this wallet if this phone is lost or its browser clears the page.</p>
    <p class="muted small">Your wallet's keys are yours alone. Nobody, including FreeBank's developers, can recover your funds or reverse a payment.</p>
    <p class="muted small">You can see them again in Settings, after Face ID. Don't keep them in a screenshot or a note on this phone.</p>
    {#if wrong}<p class="error" role="alert">{wrong}</p>{/if}
    <ol class="words" data-testid="words">
      {#each list as w, i}<li><span class="n">{i + 1}</span> <span class="mono">{w}</span></li>{/each}
    </ol>
    {#if check}
      <button class="primary full" on:click={ask}>I've written them down</button>
    {:else}
      <button class="primary full" on:click={() => dispatch('back')}>Done</button>
    {/if}
  </section>
{:else}
  <form class="stack" on:submit|preventDefault={submit}>
    <h2>Check three of them</h2>
    {#each asked as p, i}
      <div>
        <label for="w{i}">Word {p + 1}</label>
        <input
          id="w{i}"
          class="mono"
          bind:value={answers[i]}
          autocomplete="off"
          autocorrect="off"
          autocapitalize="off"
          spellcheck="false"
          inputmode="text"
          data-testid="check-word"
        />
      </div>
    {/each}
    <button class="primary full" type="submit">Check</button>
    <button class="plain full" type="button" on:click={() => (stage = 'show')}>Show my words again</button>
  </form>
{/if}

<style>
  .words {
    list-style: none;
    padding: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px 16px;
  }
  .words li {
    background: var(--inset);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 8px 10px;
    font-size: 17px;
  }
  .n {
    color: var(--muted);
    display: inline-block;
    min-width: 1.6em;
  }
</style>
