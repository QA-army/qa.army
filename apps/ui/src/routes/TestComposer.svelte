<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, ApiError, describeFailure, type Project, type TestVersion, type TestAccount } from '../lib/api';
  let { project, groupId, onSaved }: { project: Project; groupId: string | null; onSaved: (test: TestVersion, groupId: string | null) => Promise<void> } = $props();
  let open = $state(false), busy = $state(false);
  let name = $state(''), pageUrl = $state(''), expected = $state(''), accountId = $state('');
  let accounts = $state<TestAccount[]>([]), error = $state(''), accountError = $state('');
  let chosenGroup = $state<string | null>(null);
  let draft = $state<TestVersion | null>(null), restored = $state(false);
  // One unacknowledged first revision per Workspace and Project. It holds the immutable Test body
  // (account reference by id only) and the group chosen when it was frozen.
  const storageKey = $derived(['qa-army-test-draft', project.workspaceId, project.id].join('/'));
  const digest = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
  function forget() {
    try { sessionStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
    draft = null; restored = false;
  }
  onMount(() => {
    let stored: string | null = null;
    try { stored = sessionStorage.getItem(storageKey); } catch { return; }
    if (!stored) return;
    try {
      const record: { test: TestVersion; groupId: string | null } = JSON.parse(stored);
      const test = record.test, step = test?.steps?.[0];
      if (test.workspaceId !== project.workspaceId || test.projectId !== project.id || test.revision !== 1 ||
          typeof test.id !== 'string' || !test.id || !step || (record.groupId !== null && typeof record.groupId !== 'string') ||
          (test.testAccountId !== undefined && typeof test.testAccountId !== 'string')) throw new Error();
      draft = test; chosenGroup = record.groupId; restored = true;
      name = test.name; pageUrl = step.url; expected = step.expectedText; accountId = test.testAccountId ?? '';
      void begin();
      error = 'The last save has no acknowledgement. Retry to finish saving this Test' +
        (record.groupId ? ' and its Test Group assignment' : '') + '. The retry uses the original Test ID.';
    } catch {
      void begin();
      error = 'An unsaved Test from before a refresh could not be read. Check Saved Tests before creating it again.';
      try { sessionStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
    }
  });

  async function begin() {
    open = true; error = ''; accountError = '';
    pageUrl ||= project.origin + '/';
    try { accounts = (await api.listTestAccounts(project.workspaceId, project.id)).filter(account => !account.revoked); }
    catch (cause) { accountError = describeFailure(cause, 'Test Accounts').detail; }
  }
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true; error = '';
    try {
      if (!draft) {
        chosenGroup = groupId;
        const url = new URL(pageUrl, project.origin);
        if (url.origin !== project.origin || url.username || url.password) throw new Error('Choose a page on the Project origin.');
        const text = expected.trim();
        if (!text || !name.trim()) throw new Error('Enter a Test name and the visible text you observed.');
        const source = { url: url.href, excerpt: text, digest: await digest(text), observedAt: new Date().toISOString() };
        const steps = [{ id: 'visible-text', label: 'Check visible text', url: url.href, expectedText: text, source }];
        draft = { id: crypto.randomUUID(), workspaceId: project.workspaceId, projectId: project.id, revision: 1,
          name: name.trim(), steps, memoryRevisions: [], contextDigest: await digest(JSON.stringify([steps, accountId])),
          ...(accountId ? { testAccountId: accountId } : {}) };
        try { sessionStorage.setItem(storageKey, JSON.stringify({ test: draft, groupId: chosenGroup })); }
        catch { /* storage unavailable: retry still works until refresh */ }
      }
      const saved = await api.saveTestRevision(draft);
      await onSaved(saved, chosenGroup);
      forget(); open = false; name = ''; pageUrl = ''; expected = ''; accountId = '';
    } catch (cause) {
      error = describeFailure(cause, 'Test').detail;
      if (cause instanceof ApiError && cause.status && [400,403,404,422].includes(cause.status)) {
        forget(); error += ' Nothing was kept for retry; review the fields and save again.';
      } else if (draft) error += ' Retry save reuses the same Test' + (chosenGroup ? ' and Test Group' : '') + '.';
    }
    finally { busy = false; }
  }
</script>

{#if !open}
  <button class="button" onclick={begin}>New Test</button>
{:else}
  <form onsubmit={save} aria-label="New Test">
    <h4>New Test</h4>
    <label>Test name<input required maxlength="200" bind:value={name} disabled={busy || !!draft} /></label>
    <label>Page URL<input required type="url" bind:value={pageUrl} disabled={busy || !!draft} /></label>
    <label>Observed page text<input required maxlength="1000" bind:value={expected} disabled={busy || !!draft} /></label>
    <p>The Run checks that this text is visible. The Test records the excerpt you observed and its SHA-256.</p>
    <label>Test Account<select bind:value={accountId} disabled={busy || !!draft || !!accountError}>
      <option value="">No account</option>
      {#each accounts as account (account.id)}<option value={account.id}>{account.name}</option>{/each}
      {#if accountId && !accounts.some(account => account.id === accountId)}<option value={accountId}>Saved Test Account {accountId}</option>{/if}
    </select></label>
    {#if accountError}<p role="status">Test Accounts unavailable. {accountError}</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
    <div><button class="button" disabled={busy}>{busy ? 'Saving…' : draft ? 'Retry save' : 'Save Test'}</button>
      <button class="button" type="button" disabled={busy} onclick={() => { open = false; forget(); }}>{draft ? 'Discard' : 'Cancel'}</button></div>
    {#if draft}<p>{restored ? 'Restored after refresh. ' : ''}Discarding stops retrying. If the save already reached the API, the Test stays in Saved Tests{chosenGroup ? ' and may remain in the default Test Group' : ''}.</p>{/if}
  </form>
{/if}

<style>
  form { display:grid; gap:10px; max-width:36rem; padding:16px; border:1px solid var(--line-soft); }
  label { display:grid; gap:4px; font-weight:600; } h4, p { margin:0; }
  input, select { padding:8px; min-width:0; border:1px solid var(--line); border-radius:0; color:var(--ink); background:var(--surface); }
  p { font-size:13px; color:var(--muted); } [role=alert] { color:var(--error); }
  div { display:flex; gap:8px; flex-wrap:wrap; }
</style>
