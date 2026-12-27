import type { TestStep } from '@qa-army-platform/contracts';
import fc from 'fast-check';

/** Steps that only look at a site, some of them disabled, at least one of them not. */
export const readableSteps: fc.Arbitrary<TestStep[]> = fc
  .array(
    fc.record({
      type: fc.constantFrom('act' as const, 'assert' as const, 'screenshot' as const),
      title: fc.constantFrom('Open the menu', 'The total shows', 'Press Next', 'The list shows three rows'),
      disabled: fc.constantFrom(false, false, true),
    }),
    { minLength: 1, maxLength: 5 },
  )
  .filter((steps) => steps.some((s) => !s.disabled));
