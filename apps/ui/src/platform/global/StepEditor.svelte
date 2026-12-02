<script lang="ts">
  // A new test's steps, as small numbered boxes: each its kind (StepKindPicker, the run page's chips)
  // and its words, with move up, move down and remove. "+ Add step" adds an Act at the end.
  // Keyboard: Enter in a step adds an Act after it; Backspace in an empty step removes it. Either way
  // focus follows. It starts as Act, then Verify: a test ends on a check of the screen.
  import { tick } from 'svelte';
  import StepKindPicker from './StepKindPicker.svelte';
  import { MAX_STEP, MAX_STEPS, stepKindUse, type DraftStep, type StepKindKey } from './create-dialog.ts';

  let { id, steps, invalid, disabled = false, onChange }: {
    /** Unique in the dialog, for element ids. */
    id: string;
    steps: readonly DraftStep[];
    /** The step to mark as missing its words, or null. */
    invalid: number | null;
    disabled?: boolean;
    onChange: (steps: readonly DraftStep[]) => void;
  } = $props();

  let nextId = 1000;
  const inputId = (step: DraftStep) => `${id}-step-${step.id}`;

  async function focusStep(stepId: number | undefined) {
    await tick();
    if (stepId !== undefined) document.getElementById(`${id}-step-${stepId}`)?.focus();
  }

  function update(index: number, change: Partial<Pick<DraftStep, 'kind' | 'title'>>) {
    onChange(steps.map((step, at) => (at === index ? { ...step, ...change } : step)));
  }

  function add(after: number, kind: StepKindKey = 'ACT') {
    if (steps.length >= MAX_STEPS) return;
    const step: DraftStep = { id: nextId++, kind, title: '' };
    onChange([...steps.slice(0, after + 1), step, ...steps.slice(after + 1)]);
    void focusStep(step.id);
  }

  function remove(index: number) {
    if (steps.length <= 1) return;
    const focus = steps[index - 1] ?? steps[index + 1];
    onChange(steps.filter((_, at) => at !== index));
    void focusStep(focus?.id);
  }

  function move(index: number, by: -1 | 1) {
    const to = index + by;
    if (to < 0 || to >= steps.length) return;
    const next = [...steps];
    [next[index], next[to]] = [next[to]!, next[index]!];
    onChange(next);
    void focusStep(steps[index]?.id);
  }

  function onKeydown(event: KeyboardEvent, index: number) {
    const step = steps[index];
    if (!step) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      add(index);
    } else if (event.key === 'Backspace' && !step.title && steps.length > 1) {
      event.preventDefault();
      remove(index);
    }
  }
</script>

{#snippet icon(path: string)}
  <svg aria-hidden="true" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square"><path d={path} /></svg>
{/snippet}

<ol class="qa-steps-edit" aria-label="Steps">
  {#each steps as step, index (step.id)}
    {@const use = stepKindUse(step.kind)}
    <li class="qa-step" class:qa-step--invalid={invalid === step.id}>
      <span class="qa-step__n" aria-hidden="true">{index + 1}</span>
      <StepKindPicker id="{id}-kind-{step.id}" value={step.kind} label="Step {index + 1} kind" {disabled} onPick={(kind) => update(index, { kind })} />
      <input class="qa-step__text" id={inputId(step)} type="text" value={step.title} placeholder={use.placeholder} maxlength={MAX_STEP} autocomplete="off" {disabled}
        aria-label="Step {index + 1}, {use.needsText ? 'required' : 'optional'}" aria-invalid={invalid === step.id}
        oninput={(event) => update(index, { title: event.currentTarget.value })} onkeydown={(event) => onKeydown(event, index)} />
      <span class="qa-step__tools">
        <button type="button" class="qa-step__tool" aria-label="Move step {index + 1} up" title="Move up" disabled={disabled || index === 0} onclick={() => move(index, -1)}>{@render icon('M6 9.5V2.5M2.8 5.7 6 2.5l3.2 3.2')}</button>
        <button type="button" class="qa-step__tool" aria-label="Move step {index + 1} down" title="Move down" disabled={disabled || index === steps.length - 1} onclick={() => move(index, 1)}>{@render icon('M6 2.5v7M2.8 6.3 6 9.5l3.2-3.2')}</button>
        <button type="button" class="qa-step__tool" aria-label="Remove step {index + 1}" title="Remove" disabled={disabled || steps.length <= 1} onclick={() => remove(index)}>{@render icon('M3 3l6 6M9 3 3 9')}</button>
      </span>
    </li>
  {/each}
</ol>
<button class="qa-step-add" type="button" disabled={disabled || steps.length >= MAX_STEPS} onclick={() => add(steps.length - 1)}>+ Add step</button>
