/**
 * `LoopRun.sameTurnConclusion` (e2e `@e2e-dev/core` tool-loop.js) accepts
 * `complete_step` immediately when this turn has no earlier call. After the
 * failure-streak guard stops the step, that turn is only the verdict, so a
 * passed act is stored even though every action failed.
 *
 * Grammar failure shape matches `isFailedResult` in loop-guards.js: a grammar
 * tool's own `failed:` lead, `Action failed:`, or `Tool "…" failed:`.
 */

const NOT_AN_ACTION = new Set(['complete_step', 'loop', 'observe', 'screenshot']);

const GRAMMAR_ACTIONS = new Set([
  'tap',
  'double_tap',
  'long_press',
  'right_click',
  'hover',
  'type',
  'type_secret',
  'press',
  'select',
  'check',
  'scroll',
  'scroll_to',
  'drag',
  'upload',
  'navigate',
  'back',
  'resize_viewport',
  'switch_tab',
  'close_tab',
  'tap_at',
  'hover_at',
  'drag_at',
  'type_at',
  'press_at',
  'select_at',
  'dismiss_keyboard',
]);

const RESULT_LINE = /^\[([a-z_]+)\] (.*)$/;

function failedAction(tool, first) {
  if (/^(?:Action |Tool "[^"]*" )failed: /.test(first)) return true;
  if (first.startsWith('error:')) return true;
  return GRAMMAR_ACTIONS.has(tool) && /^[a-z_]+(?: .*)? failed: /.test(first);
}

/** Whether a prior turn's outcome records an action that ran and succeeded. */
export function actHadSuccessfulAction(turns) {
  for (const turn of turns ?? []) {
    const outcome = typeof turn === 'string' ? turn : (turn?.outcome ?? '');
    for (const line of outcome.split('\n')) {
      const match = RESULT_LINE.exec(line);
      if (!match) continue;
      const tool = match[1];
      if (NOT_AN_ACTION.has(tool)) continue;
      if (failedAction(tool, match[2])) continue;
      return true;
    }
  }
  return false;
}

/**
 * A passed act verdict whose actions all failed, or that never ran an action,
 * becomes failed. Any other verdict is returned unchanged.
 */
export function correctActPassed(kind, input, turns) {
  if (kind !== 'act' || input?.status !== 'passed' || actHadSuccessfulAction(turns)) return input;
  return { status: 'failed', summary: 'No action in this step succeeded.' };
}
