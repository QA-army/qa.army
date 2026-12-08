<!-- SPDX-License-Identifier: MIT · Copyright (c) 2026 QA.army -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { api, describeFailure, type Project, type TestAccount, type TestVersion } from '../lib/api';
  import Notice from '../components/Notice.svelte';

  let { project, workspaceId, projects = [], onSavedTest }: { project?: Project; workspaceId?: string; projects?: Project[]; onSavedTest?: () => Promise<void> } = $props();
  const activeWorkspaceId = $derived(project?.workspaceId ?? workspaceId ?? '');
  const availableProjects = $derived(project ? [project] : projects);
  const newId = () => 'tac_' + crypto.randomUUID().replaceAll('-', '');
  let id = $state('');
  let accounts = $state<TestAccount[]>([]);
  let tests = $state<TestVersion[]>([]);
  let loading = $state(true), busy = $state(false), error = $state(''), message = $state('');
  let selectedScope = $state<'workspace' | 'project' | null>(null);
  const scope = $derived(selectedScope ?? (project ? 'project' : 'workspace'));
  let targetProjectId = $state('');
  let name = $state(''), loginUrl = $state(''), usernameLabel = $state('Username');
  let passwordLabel = $state('Password'), submitLabel = $state('Sign in'), identityText = $state('');
  let selectedAccount = $state(''), selectedTest = $state(''), revokeId = $state('');
  const active = $derived(accounts.filter(a => !a.revoked));
  const latest = $derived.by(() => {
    const result = new Map<string, TestVersion>();
    for (const test of tests) if ((result.get(test.id)?.revision ?? 0) < test.revision) result.set(test.id, test);
    return [...result.values()];
  });
  const projectName = (pid?: string) => pid ? (availableProjects.find((item) => item.id === pid)?.name ?? pid) : 'Workspace';

  async function refresh() {
    if (project) {
      [accounts, tests] = await Promise.all([
        api.listTestAccounts(project.workspaceId, project.id), api.listTests(project.workspaceId, project.id)
      ]);
    } else {
      accounts = await api.listWorkspaceTestAccounts(activeWorkspaceId);
      tests = [];
    }
  }
  async function load() {
    loading = true;
    error = '';
    try { await refresh(); }
    catch (cause) { error = describeFailure(cause, 'Test Accounts').detail; }
    finally { loading = false; }
  }
  onMount(() => { id = newId(); loginUrl = project ? project.origin + '/' : (projects[0]?.origin ? projects[0].origin + '/' : ''); void load(); });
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
      const origin = new URL(loginUrl).origin;
      const chosenProject = scope === 'project' ? (project?.id ?? targetProjectId) : undefined;
      await api.saveTestAccount({
        id, workspaceId: activeWorkspaceId,
        ...(chosenProject ? { projectId: chosenProject, scope: 'project' as const } : { scope: 'workspace' as const }),
        name: name.trim(), loginUrl, allowedOrigins: [project && chosenProject ? project.origin : origin],
        usernameLabel, passwordLabel, submitLabel, identityText,
      });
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
      if (onSavedTest) await onSavedTest();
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
  <div class="panel__head"><h3 id="account-heading">{project ? 'Test Accounts' : 'Workspace Test Accounts'}</h3></div>
  <div class="panel__body">
    {#if error}<Notice kind="unavailable" title="Test Accounts request failed" detail={error} onRetry={load} />{/if}
    {#if message}<p role="status">{message}</p>{/if}
    {#if loading}<p role="status">Loading accounts…</p>
    {:else}
      {#if accounts.length}
        <ul class="accounts">
          {#each accounts as account (account.id)}
            <li>
              <span class="scope-tag">{account.projectId ? `Project: ${projectName(account.projectId)}` : 'Workspace'}</span>
              <strong>{account.name}</strong>
              <code>{account.id}</code>
              <span>{account.loginUrl}</span>
              {#if account.revoked}<span>Revoked</span>
              {:else if project && !account.projectId}<span class="muted">Managed at Workspace</span>
              {:else if revokeId === account.id}
                <button class="button" disabled={busy} onclick={() => revoke(account)}>Confirm revocation</button>
                <button class="button" disabled={busy} onclick={() => revokeId = ''}>Cancel</button>
              {:else}<button class="button" disabled={busy} onclick={() => revokeId = account.id}>Revoke</button>{/if}
            </li>
          {/each}
        </ul>
      {:else if !error}<p>No staging accounts are saved {project ? 'in this Project or Workspace' : 'in this Workspace'}.</p>{/if}
      <form onsubmit={create}>
        <h4>Save a staging account</h4>
        <p>{project ? `Register the login form on ${project.origin}, or share an account across the Workspace.` : 'Register a staging login form shared across all Projects in this Workspace, or scoped to one Project.'} The runner resolves credentials from your local secret store by account ID.</p>
        <label>Scope
          <select value={scope} onchange={(e) => { selectedScope = e.currentTarget.value as 'workspace' | 'project'; }}>
            <option value="workspace">Workspace (shared across all Projects)</option>
            {#if project || availableProjects.length}
              <option value="project">{project ? `Project (${project.name})` : 'Specific Project'}</option>
            {/if}
          </select>
        </label>
        {#if !project && scope === 'project'}
          <label>Project
            <select required bind:value={targetProjectId}>
              <option value="">Choose a Project</option>
              {#each availableProjects as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
            </select>
          </label>
        {/if}
        <label>Account name<input required maxlength="100" bind:value={name} /></label>
        <label>Login URL<input required type="url" bind:value={loginUrl} /></label>
        <label>Username field label<input required maxlength="150" bind:value={usernameLabel} /></label>
        <label>Password field label<input required maxlength="150" bind:value={passwordLabel} /></label>
        <label>Submit button label<input required maxlength="150" bind:value={submitLabel} /></label>
        <label>Signed-in confirmation text<input required maxlength="320" bind:value={identityText} /></label>
        <button class="button" disabled={busy || (!project && scope === 'project' && !targetProjectId)}>Save account</button>
      </form>
      {#if project && active.length && latest.length}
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
  .scope-tag { padding: 2px 6px; border: 1px solid var(--line-soft); font: 500 11px var(--font-mono); text-transform: uppercase; }
  li { display:flex; flex-wrap:wrap; gap:.6rem; align-items:center; }
  code, li span { overflow-wrap:anywhere; }
  form { margin:1.25rem 0; max-width:34rem; }
  label { display:grid; gap:.2rem; }
  input, select { padding:.45rem; min-width:0; border:1px solid var(--line); border-radius:0; }
  form button { justify-self:start; }
</style>
