<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, describeFailure, type Project, type TestAccount, type TestVersion } from '../lib/api';
  import Notice from '../components/Notice.svelte';

  let { project, onSavedTest }: { project: Project; onSavedTest: () => Promise<void> } = $props();
  const newId = () => 'tac_' + crypto.randomUUID().replaceAll('-', '');
  let id = $state('');
  let accounts = $state<TestAccount[]>([]);
  let tests = $state<TestVersion[]>([]);
  let loading = $state(true), busy = $state(false), error = $state(''), message = $state('');
  let name = $state(''), loginUrl = $state(''), usernameLabel = $state('Username');
  let passwordLabel = $state('Password'), submitLabel = $state('Sign in'), identityText = $state('');
  let selectedAccount = $state(''), selectedTest = $state(''), revokeId = $state('');
  const active = $derived(accounts.filter(a => !a.revoked));
  const latest = $derived.by(() => {
    const result = new Map<string, TestVersion>();
    for (const test of tests) if ((result.get(test.id)?.revision ?? 0) < test.revision) result.set(test.id, test);
    return [...result.values()];
  });

  async function refresh() {
    [accounts, tests] = await Promise.all([
      api.listTestAccounts(project.workspaceId, project.id), api.listTests(project.workspaceId, project.id)
    ]);
  }
  async function load() {
    loading = true;
    error = '';
    try { await refresh(); }
    catch (cause) { error = describeFailure(cause, 'Test Accounts').detail; }
    finally { loading = false; }
  }
  onMount(() => { id = newId(); loginUrl = project.origin + '/'; void load(); });
  async function change(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    error = ''; message = '';
    try { await action(); await refresh(); }
    catch (cause) { error = describeFailure(cause, 'Test Accounts').detail; }
    finally { busy = false; }
  }
  function create(event: SubmitEvent) {
    event.preventDefault();
    void change(async () => {
      await api.saveTestAccount({ id, workspaceId: project.workspaceId, projectId: project.id, name: name.trim(),
        loginUrl, allowedOrigins: [project.origin], usernameLabel, passwordLabel, submitLabel, identityText });
      selectedAccount = id;
      message = 'Account saved. Provision its credentials in the local runner secret store.';
      id = newId(); name = ''; identityText = '';
    });
  }
  function assign(event: SubmitEvent) {
    event.preventDefault();
    const test = latest.find(t => t.id === selectedTest);
    if (!test || !active.some(a => a.id === selectedAccount) || selectedAccount === test.testAccountId) return;
    void change(async () => {
      await api.saveTestRevision({ ...test, revision: test.revision + 1, testAccountId: selectedAccount });
      await onSavedTest();
      message = 'Saved Test revision ' + (test.revision + 1) + ' with the selected account.';
    });
  }
  function revoke(account: TestAccount) {
    void change(async () => {
      await api.revokeTestAccount(account);
      if (selectedAccount === account.id) selectedAccount = '';
      revokeId = '';
      message = 'Account revoked. Remove its local secret from the runner when it is no longer needed.';
    });
  }
</script>

<section class="panel" aria-labelledby="account-heading">
  <div class="panel__head"><h3 id="account-heading">Test Accounts</h3></div>
  <div class="panel__body">
    {#if error}<Notice kind="unavailable" title="Test Accounts request failed" detail={error} onRetry={load} />{/if}
    {#if message}<p role="status">{message}</p>{/if}
    {#if loading}<p role="status">Loading accounts…</p>
    {:else}
      {#if accounts.length}
        <ul class="accounts">
          {#each accounts as account (account.id)}
            <li>
              <strong>{account.name}</strong>
              <code>{account.id}</code>
              <span>{account.loginUrl}</span>
              {#if account.revoked}<span>Revoked</span>
              {:else if revokeId === account.id}
                <button class="button" disabled={busy} onclick={() => revoke(account)}>Confirm revocation</button>
                <button class="button" disabled={busy} onclick={() => revokeId = ''}>Cancel</button>
              {:else}<button class="button" disabled={busy} onclick={() => revokeId = account.id}>Revoke</button>{/if}
            </li>
          {/each}
        </ul>
      {:else if !error}<p>No staging accounts are saved in this Project.</p>{/if}
      <form onsubmit={create}>
        <h4>Save a staging account</h4>
        <p>Register the login form on {project.origin}. The runner resolves credentials from your local secret store by account ID.</p>
        <label>Account name<input required maxlength="100" bind:value={name} /></label>
        <label>Login URL<input required type="url" bind:value={loginUrl} /></label>
        <label>Username field label<input required maxlength="150" bind:value={usernameLabel} /></label>
        <label>Password field label<input required maxlength="150" bind:value={passwordLabel} /></label>
        <label>Submit button label<input required maxlength="150" bind:value={submitLabel} /></label>
        <label>Signed-in confirmation text<input required maxlength="320" bind:value={identityText} /></label>
        <button class="button" disabled={busy}>Save account</button>
      </form>
      {#if active.length && latest.length}
        <form onsubmit={assign}>
          <h4>Use an account in a Test</h4>
          <label>Saved Test<select required aria-label="Saved Test" bind:value={selectedTest}>
            <option value="">Choose a Test</option>
            {#each latest as test (test.id)}<option value={test.id}>{test.name}</option>{/each}
          </select></label>
          <label>Test Account<select required aria-label="Test Account" bind:value={selectedAccount}>
            <option value="">Choose an account</option>
            {#each active as account (account.id)}<option value={account.id}>{account.name}</option>{/each}
          </select></label>
          <button class="button" disabled={busy || !selectedTest || !selectedAccount || latest.find(t => t.id === selectedTest)?.testAccountId === selectedAccount}>
            Save Test revision
          </button>
        </form>
      {/if}
    {/if}
  </div>
</section>

<style>
  .accounts, form { display:grid; gap:.65rem; }
  .accounts { padding:0; }
  li { display:flex; flex-wrap:wrap; gap:.6rem; align-items:center; }
  code, li span { overflow-wrap:anywhere; }
  form { margin:1.25rem 0; max-width:34rem; }
  label { display:grid; gap:.2rem; }
  input, select { padding:.45rem; min-width:0; border:1px solid var(--line); border-radius:0; }
  form button { justify-self:start; }
</style>
