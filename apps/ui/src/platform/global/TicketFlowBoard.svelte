<script lang="ts">
  // QA.army-Soldier on one board, as the FEAT-9887 animation draws it (soldier-app-jira-flow.mp4), from the API:
  // GET /v1/x/global's ticket QA for the board, and the board's stored tests. Nothing is invented: a
  // board with no tickets is an empty board.
  //   - the stats row: the board's counts over each ticket's current state;
  //   - the lanes, left to right: Ready for QA and Open bugs, "QA.army-Soldier · writes AC" (epic and feature),
  //     "QA.army-Soldier · tests" (the ticket under test, its runs, probes on their own row), QA Passed / Done,
  //     and under it "Done → re-check": Done stories due a re-check on today's build and what each
  //     re-check found (a red Regression, an amber Flaky, or Still holds);
  //     below them the Fail lane, back to In Progress with the evidence on the ticket; above them
  //     what waits on a human or a build (couldn't reach, waiting for build, skipped, unfinished);
  //   - the registry: every test the board's projects keep, QA.army-Soldier's (↺) among them, tomorrow's
  //     regression; each opens its latest run, or the test on its board;
  //   - QA.army-Soldier's QA queue on the right: every ticket and its state, newest change first.
  // A ticket moves between lanes as QA.army-Soldier's events and records change it (a crossfade, then a flip),
  // and doesn't move at all under prefers-reduced-motion. A ticket's key, or its row in the queue,
  // opens it across the top of the board (TicketDetail): its criteria, runs and records.
  import { flip } from 'svelte/animate';
  import { crossfade, fade } from 'svelte/transition';
  import FlowTicket from './FlowTicket.svelte';
  import TicketDetail from './TicketDetail.svelte';
  import StatusSquare from './StatusSquare.svelte';
  import { STATS, lanesOf, pillOf, ticketNumber, ticketText, type RegistryTest } from './global-view.ts';
  import { ago } from './model.ts';
  import type { GlobalTicket, GlobalTicketBoard } from '../lib/global-payload.ts';
  import { runHref, workspaceTestHref } from '../lib/routes.ts';

  let { board, registry, generatedAt }: {
    board: GlobalTicketBoard;
    /** The board's stored tests. */
    registry: readonly RegistryTest[];
    generatedAt: string;
  } = $props();

  const still = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const MOVE_MS = still ? 0 : 450;
  const [send, receive] = crossfade({ duration: MOVE_MS, fallback: (node) => fade(node, { duration: still ? 0 : 200 }) });

  /** The ticket open in the detail panel, by key: it stays open as the ticket moves between lanes. */
  let selected = $state<string | null>(null);
  const lanes = $derived(lanesOf(board));
  const detail = $derived(selected ? (board.tickets.find((ticket) => ticket.key === selected) ?? null) : null);
  const now = $derived(Date.parse(generatedAt) || Date.now());
  const underTest = $derived(lanes.tests.map((ticket) => ticket.key).join(', '));
  /** Opens a ticket in the detail panel and takes focus there; the same ticket again closes it. */
  function select(key: string, fromCard: boolean) {
    if (fromCard && selected === key) return close();
    selected = key;
    requestAnimationFrame(() => {
      const panel = document.getElementById(`qf-detail-${board.board}`);
      panel?.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'nearest' });
      panel?.focus({ preventScroll: true });
    });
  }

  /** Closes the panel and puts focus back on the ticket's card. */
  function close() {
    const key = selected;
    selected = null;
    if (key) requestAnimationFrame(() => document.querySelector<HTMLElement>(`#qf-t-${board.board}-${CSS.escape(key)} .qf-ticket__head`)?.focus());
  }

  const registryHref = (test: RegistryTest) => (test.runId ? runHref(test.runId) : workspaceTestHref(test.id));
  const registryLabel = (test: RegistryTest) => `${test.title}${test.ticket ? ` (${test.ticket})` : ''}: ${test.label}`;
</script>

{#snippet lane(tickets: readonly GlobalTicket[], empty: string | null)}
  <ul class="qf-tickets">
    {#each tickets as ticket (ticket.key)}
      <li in:receive={{ key: ticket.key }} out:send={{ key: ticket.key }} animate:flip={{ duration: MOVE_MS }}>
        <FlowTicket {ticket} board={board.board} selected={selected === ticket.key} onSelect={() => select(ticket.key, true)} />
      </li>
    {:else}
      {#if empty}<li class="qf-empty">{empty}</li>{/if}
    {/each}
  </ul>
{/snippet}

<div class="qf-board">
  <header class="qf-head">
    <h3 class="qf-title">QA.army-Soldier on the {board.board} board</h3>
    <p class="qf-lede">Jira tickets in, evidence-backed verdicts out. QA.army-Soldier writes the acceptance criteria from the Epic and Feature, tests each ticket on the TEST build through the API, and records the verdict here and on the ticket.</p>
    <dl class="qf-stats">
      {#each STATS as stat (stat.key)}
        <div class="qf-stat"><dt>{stat.label}</dt><dd>{board.counts[stat.key]}</dd></div>
      {/each}
    </dl>
  </header>

  <div class="qf-stage">
    <div class="qf-flow">
      <p class="qf-env"><span class="qf-chip">TEST env · through the API · updated <time datetime={generatedAt}>{ago(generatedAt, Date.now())}</time></span></p>
      {#if detail}<TicketDetail ticket={detail} board={board.board} {now} onClose={close} />{/if}

      <section class="qf-waiting" aria-labelledby="qf-{board.board}-waiting">
        <h4 class="qf-lane__name" id="qf-{board.board}-waiting">Waiting on a human or a build: couldn't reach, waiting for build, skipped, unfinished</h4>
        {@render lane(lanes.waiting, null)}
      </section>

      <div class="qf-lanes">
        <section class="qf-lane" aria-labelledby="qf-{board.board}-ready">
          <h4 class="qf-lane__name" id="qf-{board.board}-ready">Ready for QA</h4>
          {@render lane(lanes.ready, null)}
          <h4 class="qf-lane__name qf-lane__name--sub" id="qf-{board.board}-bugs">Open bugs</h4>
          {@render lane(lanes.bugs, null)}
        </section>

        <section class="qf-box" aria-labelledby="qf-{board.board}-ac">
          <h4 class="qf-box__name" id="qf-{board.board}-ac">QA.army-Soldier · writes AC</h4>
          <p class="qf-box__chips" aria-hidden="true"><span class="qf-file">epic</span><span>›</span><span class="qf-file">feature</span></p>
          {@render lane(lanes.ac, '—')}
          <p class="qf-box__hint">reads epic + feature, writes the ticket's acceptance criteria</p>
        </section>

        <section class="qf-box qf-box--tests" aria-labelledby="qf-{board.board}-tests">
          <h4 class="qf-box__name" id="qf-{board.board}-tests">QA.army-Soldier · tests<span class="qf-dot" class:qf-dot--on={lanes.tests.length > 0} aria-hidden="true"></span></h4>
          <p class="qf-box__hint">{underTest ? `under test: ${underTest} on TEST` : 'idle'}</p>
          {@render lane(lanes.tests, null)}
          <p class="qf-box__hint">each ticket's test stays in the board's project, and runs again tomorrow</p>
        </section>

        <section class="qf-lane qf-lane--passed" aria-labelledby="qf-{board.board}-passed">
          <h4 class="qf-lane__name" id="qf-{board.board}-passed">QA Passed · Done</h4>
          {@render lane(lanes.passed, null)}
          <h4 class="qf-lane__name qf-lane__name--sub" id="qf-{board.board}-recheck">Done → re-check</h4>
          {@render lane(lanes.recheck, null)}
        </section>
      </div>

      <section class="qf-fail" aria-labelledby="qf-{board.board}-fail">
        <h4 class="qf-lane__name" id="qf-{board.board}-fail">Fail — back to In Progress with evidence on the ticket</h4>
        {@render lane(lanes.fail, null)}
      </section>

      <section class="qf-registry" aria-labelledby="qf-{board.board}-registry">
        <h4 class="qf-lane__name" id="qf-{board.board}-registry">Test registry — every test stays in the board's project; each one QA.army-Soldier wrote (↺) is tomorrow's regression</h4>
        <ul class="qf-registry__list">
          {#each registry as test (test.id)}
            <li>
              <a class="qf-file qf-file--test" class:qf-file--soldier={test.soldier} href={registryHref(test)} title={registryLabel(test)} aria-label={registryLabel(test)}>
                <StatusSquare status={test.status ?? 'ready'} size="sm" decorative />
                <span class="qf-file__name">{test.soldier ? '↺ ' : ''}{test.title}</span>
              </a>
            </li>
          {:else}
            <li class="qf-empty">No tests in this board's projects yet.</li>
          {/each}
        </ul>
      </section>
    </div>

    <aside class="qf-queue" aria-labelledby="qf-{board.board}-queue">
      <h4 class="qf-queue__name" id="qf-{board.board}-queue">QA.army-Soldier's QA queue <span class="qf-queue__open">{board.counts.open} open</span></h4>
      <ul class="qf-queue__list">
        {#each board.tickets as ticket (ticket.key)}
          {@const pill = pillOf(ticket)}
          <li animate:flip={{ duration: MOVE_MS }}>
            <button class="qf-queue__item" type="button" aria-expanded={selected === ticket.key} aria-controls="qf-detail-{board.board}" onclick={() => select(ticket.key, false)} title="{ticket.key}: {ticketText(ticket)}">
              <span class="qf-queue__key">{ticketNumber(ticket.key)}</span>
              <span class="qf-queue__text">{ticketText(ticket) || ticket.key}</span>
              <span class="qf-pill qf-tone-{pill.tone}">{pill.label}</span>
            </button>
          </li>
        {:else}
          <li class="qf-empty">No tickets yet. QA.army-Soldier's tickets appear here as he picks them up.</li>
        {/each}
      </ul>
    </aside>
  </div>

  <ul class="qf-legend" aria-label="Colours">
    <li><span class="qf-swatch qf-tone-ticket"></span>ticket</li>
    <li><span class="qf-swatch qf-tone-context"></span>epic / feature context · needs a human · waiting for build · flaky on re-check</li>
    <li><span class="qf-swatch qf-tone-soldier"></span>QA.army-Soldier · AC and tests</li>
    <li><span class="qf-swatch qf-tone-passed"></span>QA Passed</li>
    <li><span class="qf-swatch qf-tone-fail"></span>Fail → In Progress · Regression</li>
  </ul>
</div>
