<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { describeFailure, type Run, type RunLocation } from '../lib/api';
  import { cleanupLabel, formatTime, receiptLabel, type Label } from '../lib/model';
  import { downloadBytes, fetchReceipt, selfCheck, type CheckResult, type ReceiptCopy } from '../lib/receipt';
  import StatusBadge from '../components/StatusBadge.svelte';

  let { run, location }: { run: Run; location: RunLocation } = $props();

  // Three distinct outcomes: a receipt that exists, one this browser checked for consistency,
  // and one verified offline against the candidate's release record. Only the last is verification.
  let copy = $state<ReceiptCopy | null>(null);
  let loading = $state(false);
  let failure = $state<ReturnType<typeof describeFailure> | null>(null);
  let checks = $state<CheckResult[] | null>(null);
  let checking = $state(false);
  let copied = $state<string | null>(null);
  let panelEl = $state<HTMLElement | null>(null);
  const controller = new AbortController();
  onDestroy(() => controller.abort());

  async function load() {
    loading = true; failure = null;
    try { copy = await fetchReceipt(location, controller.signal); }
    catch (error) { if (!controller.signal.aborted) failure = describeFailure(error, 'the receipt'); }
    finally { loading = false; }
    return copy;
  }
  async function download() {
    const value = copy ?? await load();
    if (value) downloadBytes(value.bytes, `${run.runId}-receipt.json`, 'application/json');
  }
  async function check() {
    checking = true; checks = null;
    try {
      const value = copy ?? await load();
      if (value) {
        checks = await selfCheck(run, value, controller.signal);
        if (checks && !controller.signal.aborted) {
          await tick();
          panelEl?.scrollIntoView?.({ block: 'start', behavior: 'auto' });
        }
      }
    } finally { checking = false; }
  }
  const command = $derived(`qa-army-verify-receipt --receipt ${run.runId}-receipt.json --evidence evidence --revision <REVISION_FROM_RELEASE_RECORD> --artifact-digest <ARTIFACT_DIGEST_FROM_RELEASE_RECORD>`);
  async function copyCommand() {
    try { await navigator.clipboard.writeText(command); copied = 'Command copied.'; }
    catch { copied = 'Copy failed. Select the command text instead.'; }
  }
  const passed = $derived(checks !== null && checks.every((item) => item.ok));
  const stateLabel = $derived.by((): Label => {
    if (checks) return passed ? { text: 'Consistent · not verified', tone: 'neutral' } : { text: 'Mismatch', tone: 'error' };
    return receiptLabel(run.receiptState);
  });
  const available = $derived(run.receiptState === 'available');
</script>

<section class="panel" bind:this={panelEl} aria-labelledby="receipt-heading">
  <div class="panel__head">
    <h2 id="receipt-heading">Receipt</h2>
    <StatusBadge size="sm" label={stateLabel} prefix="Receipt" />
  </div>
  <div class="panel__body receipt">
    {#if !available}
      <p class="small muted">
        {run.receiptState === 'pending' ? 'The receipt is written after the verdict, evidence and cleanup settle.'
          : run.receiptState === 'unavailable' ? 'No receipt was produced for this Run.'
          : 'Receipt state was not reported.'}
      </p>
    {:else}
      <div class="actions">
        <button class="button" type="button" onclick={download} disabled={loading}>{loading ? 'Reading…' : 'Download receipt'}</button>
        <button class="button" type="button" onclick={check} disabled={checking}>{checking ? 'Checking…' : 'Check in this browser'}</button>
      </div>
      {#if failure}<p class="small error" role="alert">{failure.title} {failure.detail}</p>{/if}
      {#if copy}
        <dl class="facts">
          <div><dt>Verdict</dt><dd>{copy.receipt.verdict}</dd></div>
          <div><dt>Finished</dt><dd>{formatTime(copy.receipt.finishedAt)}</dd></div>
          <div><dt>Integrity</dt><dd class="mono">{copy.receipt.integrity}</dd></div>
          <div><dt>Receipt SHA-256</dt><dd class="mono">{copy.sha256 ?? 'Not computed in this browser'}</dd></div>
          <div><dt>Claims revision</dt><dd class="mono">{copy.receipt.admission.candidate.revision}</dd></div>
          <div><dt>Claims artifact</dt><dd class="mono">{copy.receipt.admission.candidate.artifactDigest}</dd></div>
        </dl>
      {/if}
      {#if checks}
        <div class="checks" role="status">
          <p class="small"><strong>{passed ? 'The receipt is consistent with this Run and the evidence this server serves.' : 'The receipt does not match this Run or its served evidence.'}</strong>
            This self-check uses data from the same server, so it is not proof of provenance or candidate binding.</p>
          <ul>
            {#each checks as item (item.label)}
              <li class:fail={!item.ok}><span class="mark" aria-hidden="true">{item.ok ? '✓' : '×'}</span><span><strong>{item.label}</strong><span class="visually-hidden">{item.ok ? ' passed' : ' failed'}</span> — {item.detail}</span></li>
            {/each}
          </ul>
        </div>
      {/if}
      <details class="verify">
        <summary>Verify offline against the release record</summary>
        <p class="small">Download the receipt and each evidence file into a folder named <span class="mono">evidence</span>. Take the expected revision and artifact digest from the candidate's release record, not from this page, then run:</p>
        <pre class="command">{command}</pre>
        <p class="small muted">When a trusted channel recorded the receipt digest, add <span class="mono">--receipt-sha256 &lt;TRUSTED_SHA256&gt;</span>. Exit code 0 means the receipt verified; 1 means a mismatch. Producer authentication needs a separate signature or attestation.</p>
        <button class="button" type="button" onclick={copyCommand}>Copy command</button>
        {#if copied}<span class="small" role="status">{copied}</span>{/if}
      </details>
    {/if}
    <p class="cleanup small"><span class="overline">Cleanup</span> <StatusBadge size="sm" label={cleanupLabel(run.cleanupState)} prefix="Cleanup" /></p>
  </div>
</section>

<style>
  .small { font-size: 12px; line-height: 1.35; }
  .error { color: var(--error); }
  .receipt { display: grid; gap: 8px; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .facts { display: grid; gap: 2px; margin: 0; font-size: 12px; line-height: 1.3; }
  .facts div { display: grid; grid-template-columns: 108px minmax(0, 1fr); gap: 6px; }
  .facts dd.mono { font-size: 11px; line-height: 1.25; }
  dt { color: var(--muted); }
  dd { margin: 0; overflow-wrap: anywhere; }
  .checks { display: grid; gap: 6px; padding: 8px 10px; background: var(--surface-subtle); border: 1px solid var(--line-soft); }
  .checks p { margin: 0; font-size: 12px; line-height: 1.35; }
  .checks ul { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; font-size: 11.5px; line-height: 1.3; }
  .checks li { display: grid; grid-template-columns: 14px minmax(0, 1fr); gap: 5px; overflow-wrap: anywhere; }
  .mark { color: var(--success); font-weight: 700; }
  .fail .mark { color: var(--error); }
  .verify { display: grid; gap: 6px; }
  .verify summary { cursor: pointer; color: var(--ink); font-weight: 600; font-size: 13px; }
  .verify[open] { gap: 6px; }
  .verify > * + * { margin-top: 6px; }
  .command { padding: 8px 10px; background: var(--ink); color: var(--background); font-size: 11.5px; }
  .cleanup { display: flex; align-items: center; gap: 8px; padding-top: 6px; border-top: 1px solid var(--line-soft); margin: 0; }
  @media (max-width: 520px) { .facts div { grid-template-columns: minmax(0, 1fr); gap: 0; } }
</style>
