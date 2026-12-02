<script lang="ts">
  // The ticket a card or the queue opened, across the top of QA.army-Soldier's board (TicketFlowBoard), like the
  // animation's callout: its state and latest event; then, from its latest record, the epic and
  // feature its criteria were written from, each acceptance criterion with its result and the runs that
  // checked it, the verdict in QA.army-Soldier's words, his commentary and every run that counts (each opens its
  // run page), then any run he superseded with a rewritten test, struck through, with why;
  // the Jira comment its record would carry as the a2ui template: a heading over six label | value rows (a draft until QA.army-Soldier posts it,
  // never posted from here), and links to the ticket in Jira and its soldier-findings record. Each
  // criterion says where it came from (Ticket, Epic, Feature or QA.army-Soldier) and quotes those words, as text.
  // The review badge says what the outer loop did about the record, and a record that names no knowledge
  // QA.army-Soldier read says so, quietly. All of it the API's.
  import StatusSquare from './StatusSquare.svelte';
  import { jiraHref } from './boards.ts';
  import { AC_RESULT, EVENT_LABEL, acSourceLine, criterionSource, pillOf, runStatusKey, ticketText } from './global-view.ts';
  import { commentView } from './comment-draft.ts';
  import { commentCaption, commentLabel, reviewBadge } from './review-badge.ts';
  import { ago } from './model.ts';
  import type { GlobalTicket, GlobalTicketRun } from '../lib/global-payload.ts';
  import { runHref } from '../lib/routes.ts';

  let { ticket, board, now, onClose }: {
    ticket: GlobalTicket;
    board: string;
    /** The payload's time, for "ago". */
    now: number;
    onClose: () => void;
  } = $props();

  const record = $derived(ticket.record);
  const pill = $derived(pillOf(ticket));
  const badge = $derived(reviewBadge(ticket));
  const review = $derived(ticket.review);
  const comment = $derived(ticket.comment);
  const view = $derived(comment ? commentView(ticket.key, comment) : null);
  const from = $derived(acSourceLine(ticket));
  const short = (runId: string) => runId.slice(0, 8);
</script>

{#snippet runLink(run: GlobalTicketRun & { probe?: boolean })}
  <a class="qf-run" href={runHref(run.id)} aria-label="{run.probe ? 'Probe run' : 'Run'} {short(run.id)}: {run.label}" title="{run.probe ? 'Probe run' : 'Run'} {short(run.id)}: {run.label}">
    <StatusSquare status={runStatusKey(run.status) ?? 'ready'} decorative />
  </a>
{/snippet}

<section class="qf-detail" id="qf-detail-{board}" aria-labelledby="qf-detail-{board}-title" tabindex="-1">
  <header class="qf-detail__head">
    <h4 class="qf-detail__title" id="qf-detail-{board}-title"><span class="qf-ticket__key">{ticket.key}</span> {ticketText(ticket) || 'No summary yet'}</h4>
    <span class="qf-pill qf-tone-{pill.tone}">{pill.label}</span>
    {#if record}<span class="qf-review qf-review--{badge.tone}" title="The outer loop's review of this record">{badge.label}</span>{/if}
    <button class="qf-detail__close" type="button" aria-label="Close {ticket.key}" onclick={onClose}>×</button>
  </header>

  {#if ticket.event}
    <p class="qf-meta">Latest: {EVENT_LABEL[ticket.event.state]} · <time datetime={ticket.event.at} title={ticket.event.at}>{ago(ticket.event.at, now)}</time>{#if ticket.event.note} · {ticket.event.note}{/if}</p>
  {/if}
  {#if review}
    <p class="qf-meta qf-review-line">Review: {review.decision} by {review.reviewer} · <time datetime={review.at} title={review.at}>{ago(review.at, now)}</time> · {review.reason}{#if review.rerunInstruction} · re-run asked: {review.rerunInstruction}{/if}</p>
  {/if}
  {#if ticket.activeRuns.length}
    <div class="qf-ticket__runs"><span class="qf-ticket__label">now</span>{#each ticket.activeRuns as run (run.id)}{@render runLink(run)}{/each}</div>
  {/if}

  {#if record}
    {#if record.epic || record.feature}
      <p class="qf-context">
        {#if from}<span class="qf-chip qf-tone-soldier">{from}</span>{/if}
        {#if record.epic}<a class="qf-chip qf-tone-context" href={jiraHref(record.epic.key)} target="_blank" rel="noreferrer">Epic {record.epic.key} · {record.epic.summary}</a>{/if}
        {#if record.feature}<a class="qf-chip qf-tone-context" href={jiraHref(record.feature.key)} target="_blank" rel="noreferrer">Feature {record.feature.key} · {record.feature.summary}</a>{/if}
      </p>
    {/if}
    <ol class="qf-acs" aria-label="Acceptance criteria">
      {#each record.acceptanceCriteria as ac (ac.id)}
        <li class="qf-ac">
          <span class="qf-ac__id">{ac.id}</span>
          <span class="qf-ac__body">
            <span class="qf-ac__text">{ac.text}</span>
            {#if ac.quote}<q class="qf-ac__quote">{ac.quote}</q>{/if}
          </span>
          <span class="qf-ac__end">
            <span class="qf-chip qf-ac__source qf-tone-{ac.source === 'soldier' ? 'soldier' : ac.source === 'ticket' ? 'ticket' : 'context'}">{criterionSource(ac, record)}</span>
            <span class="qf-pill qf-tone-{AC_RESULT[ac.result].tone}">{AC_RESULT[ac.result].label}</span>
            {#each ac.runs as run (run.id)}{@render runLink(run)}{/each}
          </span>
        </li>
      {/each}
    </ol>
    <p class="qf-meta">{record.verdict} · {record.wording} · recorded <time datetime={record.recordedAt} title={record.recordedAt}>{ago(record.recordedAt, now)}</time>{#if !record.reached} · the runs didn't reach the check{/if}</p>
    {#if !ticket.knowledgeRead}<p class="qf-meta">No knowledge read</p>{/if}
    {#if record.commentary}<p class="qf-commentary">{record.commentary}</p>{/if}
    {#if record.runs.length}
      <div class="qf-ticket__runs"><span class="qf-ticket__label">runs</span>{#each record.runs as run (run.id)}{@render runLink(run)}{/each}</div>
    {/if}
    {#if record.superseded?.length}
      <ul class="qf-superseded" aria-label="Superseded runs, not counted">
        {#each record.superseded as run (run.id)}
          <li class="qf-superseded__run">
            {@render runLink(run)}
            <s class="qf-superseded__id">run {short(run.id)}</s>
            <span class="qf-superseded__why">superseded, not counted: {run.reason}</span>
          </li>
        {/each}
      </ul>
    {/if}
    {#if comment && view}
      <section class="qf-comment" aria-label="The Jira comment this record would carry">
        <p class="qf-comment__label"><span class="qf-pill qf-tone-{comment.posted ? 'passed' : 'muted'}">{commentLabel(comment)}</span><span class="qf-meta">{commentCaption({ key: ticket.key, review: ticket.review, comment })}</span></p>
        <p class="qf-comment__heading">{view.heading}</p>
        <div class="qf-comment__scroll">
          <table class="qf-comment__table">
            <tbody>
              {#each view.rows as row (row.label)}
                <tr>
                  <th scope="row" style:background={view.labelBackground}>{row.label}</th>
                  <td>
                    {#if row.value.kind === 'link'}
                      <a href={row.value.href} target="_blank" rel="noreferrer">{row.value.text}</a>
                    {:else if row.value.kind === 'verdict'}
                      <span class="qf-comment__verdict" role="img" aria-label={row.value.word}>{row.value.glyph}</span>
                    {:else if row.value.kind === 'lines'}
                      {#each row.value.lines as line}<div>{line}</div>{/each}
                    {:else}
                      {row.value.text}
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </section>
    {/if}
  {:else}
    <p class="qf-meta">No QA record yet: QA.army-Soldier records the verdict when he is done.</p>
  {/if}

  <p class="qf-links">
    <a href={jiraHref(ticket.key)} target="_blank" rel="noreferrer">{ticket.key} in Jira<span aria-hidden="true"> ↗</span></a>
    {#if record}<a href={record.findingsUrl} target="_blank" rel="noreferrer">soldier-findings record<span aria-hidden="true"> ↗</span></a>{/if}
  </p>
</section>
