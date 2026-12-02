<script lang="ts">
  // One small dialog for the board's "+" buttons: a new project, test group or test.
  //   project → POST /v1/projects, named "<KEY> <name>" so it lands on the board (lib/board-projects.ts).
  //   group   → kept in this tab: the API has no groups yet, so a group is saved by its first test
  //             (settings.group). An empty group is gone on reload.
  //   test    → POST /v1/tests: a plain-language mobile test, on, with settings.group and settings.app.
  //             On a project that is drafts only, it creates the project first. Nothing here starts a run.
  // A test is a title and its steps (StepEditor): small boxes, each a kind from the run page's chips
  // and its words. The agent finds the way on the screen, so steps are goals, not click paths
  // (backend/scripts/journeys.ts).
  //
  // A native <dialog> opened with showModal(): the browser traps focus, closes on Esc and puts
  // focus back on the button that opened it.
  import { tick } from 'svelte';
  import { createProject, createTest } from '../lib/api.ts';
  import { APPS } from './boards.ts';
  import StepEditor from './StepEditor.svelte';
  import { MAX_STEPS, missingText, nameKey, toApiSteps, type CreateRequest, type CreateResult, type DraftStep } from './create-dialog.ts';

  let { request, onClose, onCreated }: {
    request: CreateRequest | null;
    onClose: () => void;
    onCreated: (result: CreateResult) => void;
  } = $props();

  const COPY = {
    project: { title: 'New project', label: 'Project name', placeholder: 'e.g. Payments', action: 'Create project' },
    group: { title: 'New test group', label: 'Test group name', placeholder: 'e.g. Game launch', action: 'Create test group' },
    test: { title: 'New test', label: 'Title', placeholder: '', action: 'Create test' },
  } as const;
  const APP_KEYS = Object.keys(APPS);

  let dialog: HTMLDialogElement | undefined = $state();
  let name = $state('');
  /** Act, then Verify: a test ends on a check of the screen. */
  const START_STEPS: readonly DraftStep[] = [{ id: 1, kind: 'ACT', title: '' }, { id: 2, kind: 'ASSERT', title: '' }];
  let steps = $state.raw<readonly DraftStep[]>(START_STEPS);
  let app = $state<string | null>(null);
  let attempted = $state(false);
  let saving = $state(false);
  let failure = $state<string | null>(null);
  /** A project this dialog created for a test that then failed: a retry reuses it, never makes a second. */
  let madeProject: string | null = null;

  const copy = $derived(request ? COPY[request.kind] : COPY.group);
  const testApp = $derived(request?.kind === 'test' ? request.project.app ?? app : null);
  const context = $derived(
    !request ? '' : request.kind === 'project' ? `In ${request.board.name}.` : request.kind === 'group' ? `In ${request.project.name}.` : `In ${request.project.name} › ${request.group}.`,
  );
  // What else happens, said before it does.
  const hint = $derived.by(() => {
    if (!request) return null;
    if (request.kind === 'project') return name.trim() ? `Created in the API as “${request.board.key} ${name.trim()}”.` : null;
    if (request.kind === 'group') return 'Saved with its first test.';
    if (!request.project.apiId) return `Also creates the project “${request.board.key} ${request.project.name}” in the API. It has no setup test yet (region, log in), so its runs start logged out.`;
    return null;
  });
  const parsed = $derived(toApiSteps(steps));
  const missing = $derived(missingText(steps));
  const endsOnCheck = $derived(steps.at(-1)?.kind === 'ASSERT');
  const error = $derived.by((): { field: 'name' | 'steps' | 'app'; message: string } | null => {
    if (!request) return null;
    if (!name.trim()) return { field: 'name', message: request.kind === 'test' ? 'Enter a title.' : 'Enter a name.' };
    if (request.kind !== 'test') {
      if (request.takenNames.has(nameKey(name))) return { field: 'name', message: `“${name.trim()}” already exists here.` };
      return null;
    }
    if (name.trim().length > 500) return { field: 'name', message: 'Keep the title under 500 characters.' };
    if (!testApp) return { field: 'app', message: 'Pick the app it runs against.' };
    if (missing) {
      const number = steps.indexOf(missing) + 1;
      return { field: 'steps', message: `Step ${number} needs words: ${missing.kind === 'ASSERT' ? 'what the player should see' : 'what the player does'}.` };
    }
    if (parsed.length === 0) return { field: 'steps', message: 'Add at least one step.' };
    if (parsed.length > MAX_STEPS) return { field: 'steps', message: `At most ${MAX_STEPS} steps.` };
    return null;
  });
  const shown = $derived(attempted ? error : null);

  // Open on a new request, starting blank; close when the page clears it.
  $effect(() => {
    if (!dialog) return;
    if (request) {
      const prefix = request.kind === 'test' && request.project.app ? `${APPS[request.project.app]?.prefix}: ` : '';
      name = prefix;
      steps = START_STEPS;
      app = null;
      attempted = false;
      saving = false;
      failure = null;
      madeProject = null;
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  });

  async function save(target: CreateRequest): Promise<CreateResult> {
    const trimmed = name.trim();
    if (target.kind === 'group') return { kind: 'group', board: target.board.key, project: target.project.slug, name: trimmed };
    if (target.kind === 'project') {
      await createProject(`${target.board.key} ${trimmed}`);
      return { kind: 'project', name: trimmed };
    }
    const projectId = target.project.apiId ?? madeProject ?? (madeProject = (await createProject(`${target.board.key} ${target.project.name}`)).id);
    const test = await createTest({ projectId, title: trimmed, steps: parsed, group: target.group, app: testApp });
    return { kind: 'test', title: trimmed, testId: test.id };
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!request || saving) return;
    attempted = true;
    if (error) {
      await tick();
      const target = error.field === 'steps' ? (missing ? `qa-dialog-steps-step-${missing.id}` : null) : `qa-dialog-${error.field}`;
      if (target) document.getElementById(target)?.focus();
      return;
    }
    saving = true;
    failure = null;
    try {
      const result = await save(request);
      onCreated(result);
      dialog?.close();
    } catch (caught) {
      failure = caught instanceof Error && caught.message ? caught.message : 'The API could not save it.';
    } finally {
      saving = false;
    }
  }
</script>

<!-- A click on the backdrop lands on the <dialog> itself (the form fills its box), so it closes. -->
<dialog bind:this={dialog} class="qa-dialog" class:qa-dialog--wide={request?.kind === 'test'} aria-labelledby="qa-dialog-title" onclose={onClose}
  onclick={(event) => { if (event.target === dialog && !saving) dialog?.close(); }}>
  {#if request}
    <form class="qa-dialog__form" novalidate onsubmit={submit}>
      <h2 id="qa-dialog-title">{copy.title}</h2>
      <p class="qa-dialog__context">{context}</p>

      <label for="qa-dialog-name">{copy.label}</label>
      <input id="qa-dialog-name" type="text" bind:value={name} placeholder={copy.placeholder} autocomplete="off" disabled={saving}
        aria-invalid={shown?.field === 'name'} aria-describedby={shown?.field === 'name' ? 'qa-dialog-error' : hint ? 'qa-dialog-hint' : undefined} />

      {#if request.kind === 'test'}
        {#if !request.project.app}
          <fieldset class="qa-dialog__platforms" aria-describedby={shown?.field === 'app' ? 'qa-dialog-error' : undefined}>
            <legend>App</legend>
            {#each APP_KEYS as key, index (key)}
              <label class="qa-check">
                <input id={index === 0 ? 'qa-dialog-app' : undefined} type="radio" name="qa-dialog-app" value={key} checked={app === key} disabled={saving} onchange={() => { app = key; }} />
                {APPS[key]?.name}
              </label>
            {/each}
          </fieldset>
        {/if}
        <p class="qa-dialog__label" id="qa-dialog-steps-label">Steps</p>
        <div class="qa-steps-box" role="group" aria-labelledby="qa-dialog-steps-label" aria-describedby={shown?.field === 'steps' ? 'qa-dialog-error qa-dialog-steps-hint' : 'qa-dialog-steps-hint'}>
          <StepEditor id="qa-dialog-steps" {steps} invalid={shown?.field === 'steps' ? (missing?.id ?? null) : null} disabled={saving} onChange={(next) => { steps = next; }} />
        </div>
        <p class="qa-dialog__hint" id="qa-dialog-steps-hint">Goals, not taps: say what the player does and what they should see.{endsOnCheck ? '' : ' End on a Verify.'} Enter adds a step.</p>
      {/if}

      {#if hint}<p class="qa-dialog__hint" id="qa-dialog-hint">{hint}</p>{/if}
      {#if shown}<p class="qa-dialog__error" id="qa-dialog-error" role="alert">{shown.message}</p>{/if}
      {#if failure}<p class="qa-dialog__error" role="alert">Not saved: {failure}</p>{/if}

      <div class="qa-dialog__actions">
        <button class="qa-dialog__btn" type="button" disabled={saving} onclick={() => dialog?.close()}>Cancel</button>
        <button class="qa-dialog__btn qa-dialog__btn--primary" type="submit" disabled={saving}>{saving ? 'Saving…' : copy.action}</button>
      </div>
    </form>
  {/if}
</dialog>
