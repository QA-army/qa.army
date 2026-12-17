import assert from 'node:assert/strict';
import test from 'node:test';
import { planStaleTap } from './stale-tap.mjs';

const open = (id) => ({ id, role: 'button', label: 'Open project' });

test('waits for a stable role and label, then taps the fresh id', () => {
  const target = { role: 'button', label: 'Open project' };
  const first = { nodes: [open('n78009'), { id: 'n1', role: 'link', label: 'Workspaces' }] };
  const moved = { nodes: [open('n78009'), { id: 'n2', role: 'link', label: 'Runs' }] };
  const settled = { nodes: [open('n84009'), { id: 'n1', role: 'link', label: 'Workspaces' }] };
  assert.deepEqual(planStaleTap(target, [first]), { action: 'wait' });
  assert.deepEqual(planStaleTap(target, [first, moved]), { action: 'wait' });
  assert.deepEqual(planStaleTap(target, [first, settled]), { action: 'tap', id: 'n84009' });
});

test('fails closed when the role and label are missing or not unique', () => {
  const twins = { nodes: [open('n1'), open('n2')] };
  assert.deepEqual(planStaleTap({ role: 'button', label: 'Open project' }, [twins, twins]), { action: 'fail' });
  assert.deepEqual(planStaleTap({ role: 'button' }, [twins, twins]), { action: 'fail' });
  assert.deepEqual(planStaleTap({}, [{ nodes: [open('n78009')] }, { nodes: [open('n78009')] }]), { action: 'fail' });
});
