<script lang="ts">
  // One ticket on QA.army-Soldier's board (TicketFlowBoard), as the FEAT-9887 animation draws it: its key and
  // summary, coloured for its lane. In the writes-AC box it says what its criteria were written from;
  // in the tests box it shows the runs QA.army-Soldier is on now (probes on their own row); in the Fail, QA
  // Passed and waiting lanes, its state and the words of its record, and under the pill who it waits on
  // (the lifecycle's next move). Its key opens it in the board's detail panel (TicketDetail): criteria,
  // runs, Jira and the soldier-findings record. A ticket with a record wears its review badge (Not reviewed, Hold, Approved, Corrected) beside its AC count.
  import StatusSquare from './StatusSquare.svelte';
  import { acSourceLine, actorLine, cardTone, pillOf, runStatusKey, ticketText } from './global-view.ts';
  import { reviewBadge } from './review-badge.ts';
  import type { GlobalTicket, GlobalTicketRun } from '../lib/global-payload.ts';
  import { runHref } from '../lib/routes.ts';

  let { ticket, board, selected, onSelect }: {
    ticket: GlobalTicket;
    board: string;
    /** Its detail panel is open. */
    selected: boolean;
    onSelect: () => void;
  } = $props();

  const id = $derived(`qf-t-${board}-${ticket.key}`);
  const pill = $derived(pillOf(ticket));
  const tone = $derived(cardTone(ticket));
  const record = $derived(ticket.record);
  const badge = $derived(reviewBadge(ticket));
  const tests = $derived(ticket.activeRuns.filter((run) => !run.probe));
  const probes = $derived(ticket.activeRuns.filter((run) => run.probe));
  // The lane and state are the API's lifecycle's. A re-check shows its pill once it has a result, not while it waits to be picked up.
  const lane = $derived(ticket.lifecycle.attributes.lane);
  const stated = $derived(lane === 'fail' || lane === 'passed' || lane === 'waiting' || (lane === 'recheck' && ticket.lifecycle.state !== 'ready' && ticket.lifecycle.state !== 'claimed'));
  const waitingOn = $derived(actorLine(ticket));
  const short = (runId: string) => runId.slice(0, 8);
</script>

{#snippet runLink(run: GlobalTicketRun)}
  <a class="qf-run" href={runHref(run.id)} aria-label="Run {short(run.id)}: {run.label}" title="Run {short(run.id)}: {run.label}">
    <StatusSquare status={runStatusKey(run.status) ?? 'ready'} decorative />
  </a>
{/snippet}

<article class="qf-ticket qf-tone-{tone}" class:qf-ticket--selected={selected} {id} aria-labelledby="{id}-key">
  <button class="qf-ticket__head" type="button" aria-expanded={selected} aria-controls="qf-detail-{board}" onclick={onSelect}>
    <span class="qf-ticket__key" id="{id}-key">{ticket.key}</span>
    {#if ticket.queue === 'reproduce'}<span class="qf-mini">bug</span>{:else if ticket.queue === 'regress'}<span class="qf-mini">re-check</span>{/if}
    {#if record}<span class="qf-mini" title="{record.acceptanceCriteria.length} acceptance criteria">AC {record.acceptanceCriteria.length}</span>{/if}
    {#if record}<span class="qf-review qf-review--{badge.tone}" title="The outer loop's review of this record">{badge.label}</span>{/if}
    <span class="qf-ticket__text">{ticketText(ticket) || 'No summary yet'}</span>
  </button>

  {#if lane === 'ac'}
    <p class="qf-ticket__line">{acSourceLine(ticket) ?? 'writing acceptance criteria…'}</p>
  {/if}
  {#if lane === 'tests'}
    <div class="qf-ticket__runs">
      <span class="qf-ticket__label">{tests.length ? 'runs' : 'no run yet'}</span>
      {#each tests as run (run.id)}{@render runLink(run)}{/each}
    </div>
    {#if probes.length}
      <div class="qf-ticket__runs qf-ticket__runs--probe">
        <span class="qf-ticket__label">probe</span>
        {#each probes as run (run.id)}{@render runLink(run)}{/each}
      </div>
    {/if}
  {/if}
  {#if stated}
    <p class="qf-ticket__state"><span class="qf-pill qf-tone-{pill.tone}">{pill.label}</span>{#if record && ticket.lifecycle.state !== 'unfinished'}<span class="qf-ticket__words">{record.wording}</span>{/if}</p>
    {#if waitingOn}<p class="qf-ticket__state"><span class="qf-ticket__words">{waitingOn}</span></p>{/if}
  {/if}

</article>
