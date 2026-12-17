/**
 * `ObservationFeed.relocate` captures once and returns nothing when
 * `relocateDescriptor` is not exactly one match. The dispatcher then throws
 * LOCATOR_NOT_FOUND ("the target node left the screen") and the model taps a
 * new dead id. Wait until roles and labels stop changing, then act on the one
 * control that still has the stale target's role and label.
 */

function signature(sample) {
  return sample.nodes
    .map((node) => `${node.role ?? ''}\0${node.label ?? ''}`)
    .sort()
    .join('\n');
}

/**
 * @param {{ role?: string, label?: string }} target
 * @param {{ nodes: { id: string, role?: string, label?: string }[] }[]} samples
 * @returns {{ action: 'wait' } | { action: 'fail' } | { action: 'tap', id: string }}
 */
export function planStaleTap(target, samples) {
  if (!target?.role || !target.label) return { action: 'fail' };
  if (!samples || samples.length < 2) return { action: 'wait' };
  const latest = samples[samples.length - 1];
  if (signature(samples[samples.length - 2]) !== signature(latest)) return { action: 'wait' };
  const matches = latest.nodes.filter((node) => node.role === target.role && node.label === target.label);
  if (matches.length !== 1) return { action: 'fail' };
  return { action: 'tap', id: matches[0].id };
}
