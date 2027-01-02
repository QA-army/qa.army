// SPDX-License-Identifier: MIT
// A step that only uses a control ("Click Home") ends where the site leads. An agent that lands on the wrong page
// sometimes opens the right address itself, and every later check then passes on a page the site never showed.
import type { ActOptions } from 'e2e';

const USES_A_CONTROL = /^\s*(?:click|double[- ]?click|tap|press|select|choose|hit)\b/i;
const NAMES_AN_ADDRESS = /https?:\/\/|(?:^|\s)["'`]?\/[A-Za-z0-9#?]|\b(?:go|navigate|return)\s+(?:back|to)\b|\b(?:re-?load|refresh|open)\b/i;

/** True when the step asks for a control to be used and gives no address, so opening one is not its to do. */
export const usesOnlyAControl = (title: string): boolean => USES_A_CONTROL.test(title) && !NAMES_AN_ADDRESS.test(title);

const shown = (url: string | undefined): string => {
  if (!url) return 'another page';
  const { pathname, hash } = new URL(url);
  return `${pathname}${hash.startsWith('#/') ? hash : ''}`.replace(/[?].*$/, '').slice(0, 200);
};

/**
 * Hooks for agent.act on such a step. Once a control was used, opening an address or going back ends the step: the
 * page the control led to is the result. `broken()` gives the reason, in place of the runner's own message.
 */
export function endWhereTheSiteLeads(pageUrl: () => Promise<string | undefined>): {
  readonly options: Pick<ActOptions, 'onAction'>;
  broken(): string | undefined;
} {
  let used: { readonly what: string; readonly url: string | undefined } | undefined;
  let reason: string | undefined;
  return {
    options: {
      onAction: async ({ action, summary }) => {
        if (action === 'navigate' || action === 'back') {
          if (!used) return;
          const now = await pageUrl();
          if (now === used.url) return; // The same page again is a reload, and hides nothing.
          reason = `Using the control (${used.what}) led to ${shown(used.url)}. That was not the expected page, which opened only when its address was entered directly.`;
          throw new Error(reason);
        }
        if (['tap', 'doubleTap', 'tapAt', 'press', 'select'].includes(action)) used = { what: summary, url: await pageUrl() };
      },
    },
    broken: () => reason,
  };
}
