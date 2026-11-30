<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { api, ApiError, describeFailure, type Project, type TestVersion, type TestAccount } from '../lib/api';
  let { project, groupId, onSaved }: { project: Project; groupId: string | null; onSaved: (test: TestVersion, groupId: string | null) => Promise<void> } = $props();
  let open = $state(false), busy = $state(false);
  let name = $state(''), pageUrl = $state(''), expected = $state(''), accountId = $state('');
  let accounts = $state<TestAccount[]>([]), error = $state(''), accountError = $state('');
  let chosenGroup: string | null = null;
  let draft = $state<TestVersion | null>(null);
  const digest = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    (byte) => byte.toString(16).padStart(2, '0')).join('');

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
      }
      const saved = await api.saveTestRevision(draft);
      await onSaved(saved, chosenGroup);
      open = false; draft = null; name = ''; pageUrl = ''; expected = ''; accountId = '';
    } catch (cause) {
      if (cause instanceof ApiError && cause.status && [400,403,404,422].includes(cause.status)) draft = null;
      error = describeFailure(cause, 'Test').detail;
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
    </select></label>
    {#if accountError}<p role="status">Test Accounts unavailable. {accountError}</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
    <div><button class="button" disabled={busy}>{busy ? 'Saving…' : draft ? 'Retry save' : 'Save Test'}</button>
      <button class="button" type="button" disabled={busy} onclick={() => { open = false; draft = null; }}>Cancel</button></div>
  </form>
{/if}

<style>
  form { display:grid; gap:10px; max-width:36rem; padding:16px; border:1px solid var(--line-soft); }
  label { display:grid; gap:4px; font-weight:600; } h4, p { margin:0; }
  input, select { padding:8px; min-width:0; border:1px solid var(--line); border-radius:0; color:var(--ink); background:var(--surface); }
  p { font-size:13px; color:var(--muted); } [role=alert] { color:var(--error); }
  div { display:flex; gap:8px; flex-wrap:wrap; }
</style>
