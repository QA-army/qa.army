<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import type { Run } from '../lib/api';
  import { follow, workspaceHref } from '../lib/router.svelte';
  import RunDisclosure from '../components/RunDisclosure.svelte';

  let { run }: { run: Run } = $props();

  // A Run is tied to exact fact versions when it is admitted. The worker copies their text onto the
  // Run as it starts. This says only that: it never claims that a check relied on a fact.
  const pins = $derived(run.admission.memoryRevisions);
  const facts = $derived(run.suppliedMemory ?? null);
  const ran = $derived(run.state === 'running' || run.steps.some((step) => step.status !== 'pending' && step.status !== 'skipped'));

  const count = (total: number, noun: string) => `${total} ${noun}${total === 1 ? '' : 's'}`;
  const summaryText = $derived.by(() => {
    if (!facts) return run.state === 'queued' ? count(pins.length, 'fact') : ran ? 'Not recorded' : 'Not loaded';
    const skills = facts.filter((item) => item.kind === 'hermes_skill').length;
    const plain = facts.length - skills;
    return [plain ? count(plain, 'fact') : '', skills ? count(skills, 'skill') : ''].filter(Boolean).join(' · ') + ' attached';
  });
  const note = $derived(facts ? 'Saved as it was when this Run started.'
    : run.state === 'queued' ? 'The full text appears here when the Run starts.'
    : ran ? 'This Run has no record of its facts being loaded.'
    : 'This Run ended before its facts were loaded.');
  // Open the list that holds these facts: Workspace or Project, facts or skills.
  const memoryHref = $derived.by(() => {
    const tab = facts?.length && facts.every((item) => item.kind === 'hermes_skill') ? 'skill-review' : 'memory';
    return facts?.length && facts.every((item) => !item.projectId)
      ? workspaceHref(run.workspaceId, null, null, 'overview', null, tab)
      : workspaceHref(run.workspaceId, run.projectId, null, tab);
  });
</script>

{#if pins.length}
  <RunDisclosure title="Facts linked to this Run">
    {#snippet status()}{summaryText}{/snippet}
    <div class="facts">
      {#if facts}
        {#each facts as fact (`${fact.id}@${fact.revision}`)}
          <p class="fact"><span class="fact__text">{fact.text}</span><span class="note">{fact.kind === 'hermes_skill' ? 'Skill · ' : ''}{fact.id} · version {fact.revision}</span></p>
        {/each}
      {:else}
        {#each pins as pin (`${pin.id}@${pin.revision}`)}
          <p class="fact"><span class="fact__text">{pin.id}</span><span class="note">Version {pin.revision}</span></p>
        {/each}
      {/if}
      <p class="note">{note}</p>
      {#if facts || run.state !== 'queued'}<a href={memoryHref} onclick={follow}>Open in Memory</a>{/if}
    </div>
  </RunDisclosure>
{/if}

<style>
  .facts { display: grid; gap: 8px; justify-items: start; font: 12px/1.5 var(--font-body); }
  .facts p { margin: 0; overflow-wrap: anywhere; }
  .fact { display: grid; gap: 2px; }
  .fact__text { color: var(--text); font-size: 13px; }
  .note { color: var(--muted); font-size: 12px; }
  a { display: inline-flex; align-items: center; min-height: 24px; color: var(--text); text-decoration: underline; text-underline-offset: 2px; }
  a:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 2px; }
  @media (max-width: 900px) { a { min-height: 44px; } }
</style>
