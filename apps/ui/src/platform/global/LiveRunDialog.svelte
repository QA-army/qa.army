<script lang="ts">
  // Asks before one real run starts. Confirming sends POST /v1/tests/{id}/runs with platform android,
  // through the API (a BrowserStack Android phone against TEST), and on 202 opens the new run's page.
  // This is the only place #/workspaces starts a run, and only when its button is pressed. Cancel
  // comes first, so it has the focus when the dialog opens; the run button never does.
  import { readWorkspaceHost } from './host.ts';
  import { startRun } from '../lib/api.ts';
  import { runHref } from '../lib/routes.ts';
  import type { LiveTest } from './boards.ts';
  const workspaceHost = readWorkspaceHost();

  let { request, onClose }: {
    /** The test, and "SBM · Storefront Android (real TEST)" for context. */
    request: { readonly test: LiveTest; readonly scope: string } | null;
    onClose: () => void;
  } = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  let starting = $state(false);
  let error = $state<string | null>(null);

  // Open on a new request, with no error from the last one; close when the page clears it.
  $effect(() => {
    if (!dialog) return;
    if (request) {
      starting = false;
      error = null;
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const current = request;
    if (!current || starting) return;
    starting = true;
    error = null;
    try {
      const host = workspaceHost();
      if (host) await host.startRun(current.test.id);
      else {
        const { runId } = await startRun(current.test.id, 'android');
        window.location.hash = runHref(runId);
      }
    } catch (failure) {
      error = failure instanceof Error ? failure.message : 'The run could not be started.';
      starting = false;
    }
  }
</script>

<!-- While the run is being started, Esc and the backdrop don't close it: the page is about to change. -->
<dialog bind:this={dialog} class="qa-dialog" aria-labelledby="qa-live-run-title" aria-describedby="qa-live-run-what" onclose={onClose}
  oncancel={(event) => { if (starting) event.preventDefault(); }}
  onclick={(event) => { if (event.target === dialog && !starting) dialog?.close(); }}>
  {#if request}
    <form class="qa-dialog__form" novalidate onsubmit={submit}>
      <h2 id="qa-live-run-title">Run on TEST</h2>
      <p class="qa-dialog__context">{request.scope}</p>
      <p class="qa-live-run__test">{request.test.title}</p>
      <p class="qa-dialog__hint" id="qa-live-run-what">{workspaceHost() ? 'The run page opens once the test is queued.' : 'One real run on a BrowserStack Android phone against TEST, through the API. Its run page opens once it is queued.'}</p>
      {#if error}<p class="qa-dialog__error" role="alert">{error}</p>{/if}

      <div class="qa-dialog__actions">
        <button class="qa-dialog__btn" type="button" disabled={starting} onclick={() => dialog?.close()}>Cancel</button>
        <button class="qa-dialog__btn qa-dialog__btn--primary" type="submit" disabled={starting}>{starting ? 'Starting…' : 'Run on TEST'}</button>
      </div>
    </form>
  {/if}
</dialog>
