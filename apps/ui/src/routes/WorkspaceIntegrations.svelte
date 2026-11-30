<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, describeFailure } from '../lib/api';
  import Notice from '../components/Notice.svelte';

  type Engines = Awaited<ReturnType<typeof api.listEngines>>;
  type Load = { state: 'loading' } | { state: 'ready'; engines: Engines } | { state: 'failed'; failure: ReturnType<typeof describeFailure> };
  let result = $state<Load>({ state: 'loading' });
  const hasWeb = $derived(result.state === 'ready' &&
    result.engines.some(engine => engine.name === 'temporal' && engine.adapter.name === 'e2e' && engine.adapter.target === 'web'));

  async function load() {
    result = { state: 'loading' };
    try { result = { state: 'ready', engines: await api.listEngines() }; }
    catch (error) { result = { state: 'failed', failure: describeFailure(error, 'local execution engines') }; }
  }

  onMount(() => { void load(); });
</script>

<section class="integrations" aria-labelledby="integrations-heading">
  <h3 id="integrations-heading">Integrations</h3>
  <section class="panel" aria-labelledby="engines-heading">
    <div class="panel__head"><h4 id="engines-heading">Execution engines</h4></div>
    <div class="panel__body">
      {#if result.state === 'loading'}
        <Notice kind="loading" title="Loading local execution engines…" />
      {:else if result.state === 'failed'}
        <Notice kind={result.failure.kind} title={result.failure.title} detail={result.failure.detail} onRetry={load} />
      {:else if result.engines.length === 0}
        <p>No execution engines are configured.</p>
      {:else}
        <ul class="engines">
          {#each result.engines as engine}
            <li><strong>{engine.adapter.name} · {engine.adapter.target}</strong>
              <span class="muted">{engine.name} · Adapter {engine.adapter.version}</span></li>
          {/each}
        </ul>
        {#if hasWeb}
          <p class="odr"><strong>OpenDeviceRouter</strong> manages local Chromium sessions. Session closure is recorded in Run evidence.</p>
        {/if}
      {/if}
    </div>
  </section>
  <section class="panel" aria-labelledby="clients-heading">
    <div class="panel__head"><h4 id="clients-heading">Local developer tools</h4></div>
    <div class="panel__body clients">
      <div><strong>CLI</strong><p>Verify a Git diff with a configured candidate and coverage map.</p><code>npm run pr:test</code></div>
      <div><strong>stdio MCP</strong><p>Inspect and run a configured checkout diff or read its Run evidence.</p><code>npm run mcp:local</code></div>
    </div>
  </section>
</section>

<style>
  .integrations { display: grid; gap: 12px; }
  h3, h4, p { margin: 0; }
  .engines { display: grid; gap: 8px; list-style: none; padding: 0; margin: 0; }
  .engines li { display: grid; gap: 2px; font-size: 14px; }
  .odr { margin-top: 12px; font-size: 14px; }
  .clients { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; font-size: 14px; }
  .clients div { display: grid; gap: 4px; }
  .clients code { color: var(--ink); }
  @media (max-width: 640px) { .clients { grid-template-columns: 1fr; } }
</style>
