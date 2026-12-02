<script lang="ts">
  // Jira QA, in the Global workspace: QA.army-Soldier on each board he works (APP, OLY and SBM always; another
  // board once it has a ticket), one tab each, as the FEAT-9887 flow (TicketFlowBoard). All of it is the
  // API's: POST /v1/x/tickets/{key}/events and /records, read back through GET /v1/x/global.
  // It is the page's back room (flow.css .qa-card--backroom): last, closed until opened, and faded until
  // the pointer or the keyboard focus is in it.
  import './flow.css';
  import TicketFlowBoard from './TicketFlowBoard.svelte';
  import type { RegistryTest } from './global-view.ts';
  import type { GlobalTicketBoard } from '../lib/global-payload.ts';

  let { boards, registry, generatedAt, expanded, onToggle }: {
    boards: readonly GlobalTicketBoard[];
    /** Each board's stored tests, by board key. */
    registry: Readonly<Record<string, readonly RegistryTest[]>>;
    generatedAt: string;
    expanded: boolean;
    onToggle: () => void;
  } = $props();

  let selected = $state('APP');
  const current = $derived(boards.find((board) => board.board === selected) ?? boards[0]);
  const total = $derived(boards.reduce((sum, board) => sum + board.counts.tickets, 0));
  const open = $derived(boards.reduce((sum, board) => sum + board.counts.open, 0));

  // Arrow keys, Home and End move between the tabs, as a tablist's do.
  function onTabKey(event: KeyboardEvent, index: number) {
    const last = boards.length - 1;
    const next = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
    if (next < 0) return;
    event.preventDefault();
    selected = boards[next]!.board;
    document.getElementById(`qf-tab-${selected}`)?.focus();
  }
</script>

<section class="qa-card qa-card--jira qa-card--backroom" aria-labelledby="qa-jira-name">
  <header class="qa-card__head">
    <button class="qa-toggle qa-card__toggle" type="button" aria-expanded={expanded} aria-controls="qa-jira-body" onclick={onToggle}>
      <svg class="qa-caret" aria-hidden="true" viewBox="0 0 10 10" width="9" height="9"><path d="M2 3.5h6L5 7.5z" fill="currentColor" /></svg>
      <span class="qa-avatar" aria-hidden="true">DQ</span>
      <span class="qa-card__name" id="qa-jira-name">Jira QA</span>
      <span class="qa-tag">QA.army-Soldier · {total === 1 ? '1 ticket' : `${total} tickets`} · {open} open</span>
    </button>
  </header>

  {#if expanded}
    <div class="qa-card__body qf-body" id="qa-jira-body">
      <div class="qf-tabs" role="tablist" aria-label="Boards QA.army-Soldier works">
        {#each boards as board, index (board.board)}
          {@const on = board.board === current?.board}
          <button class="qf-tab" role="tab" type="button" id="qf-tab-{board.board}" aria-selected={on} aria-controls="qf-panel" tabindex={on ? 0 : -1}
            onclick={() => { selected = board.board; }} onkeydown={(event) => onTabKey(event, index)}>
            {board.board}<span class="qf-tab__count">{board.counts.tickets}</span>
          </button>
        {/each}
      </div>
      {#if current}
        <div class="qf-panel" role="tabpanel" id="qf-panel" aria-labelledby="qf-tab-{current.board}">
          {#key current.board}
            <TicketFlowBoard board={current} registry={registry[current.board] ?? []} {generatedAt} />
          {/key}
        </div>
      {/if}
    </div>
  {/if}
</section>
