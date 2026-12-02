// The Jira comment a record would carry, drawn as Niranjan's "a2ui" template (APP-5252, comment 1427543;
// backend/src/views/jira-comment.ts is where the real ADF is made): a bold heading (Passed:, Failed: or
// Error:) over a vertical two-column table of six rows, Ticket, Platform, Build, Verdict, Evidence and
// Notes, whose label cells are bold and shaded by verdict. This only shapes what the page already has
// (`ticket.comment` and the ticket's key) for the markup; nothing is worked out that the API did not say.
// Plain TypeScript, so the backend's tests cover it (backend/test/ui-comment-draft.test.ts).
import type { CommentVerdict, TicketComment } from '../lib/global-payload.ts';

/** The same address boards.ts's jiraHref gives; not imported from there, which pulls the run page's code into the backend's typecheck of this file. */
const jiraBrowseHref = (key: string): string => `https://wiki.qa.army/browse/${encodeURIComponent(key)}`;
/** The words of the evidence link, as in the comment Jira gets. */
export const EVIDENCE_LINK_TEXT = 'Screenshots, video recordings and logs';
/** The comment's platform: the API's draft is always Android today and its payload carries no field for it. */
export const COMMENT_PLATFORM = 'Android';

/** The bold line over the table, by verdict (a partial result is an Error). */
export const COMMENT_HEADING: Readonly<Record<CommentVerdict, string>> = { pass: 'Passed:', fail: 'Failed:', partial: 'Error:' };
/** The Verdict row's one emoji: ✔ pass, ✖ fail, 🌻 partial (the review badge keeps its own ✅ ❌ 🌻). */
export const COMMENT_VERDICT_GLYPH: Readonly<Record<CommentVerdict, string>> = { pass: '✔️', fail: '✖️', partial: '🌻' };
/** The label cells' shade by verdict (Jira's pass, fail and partial). Light, so the label text stays dark in both themes. */
export const COMMENT_LABEL_BACKGROUND: Readonly<Record<CommentVerdict, string>> = { pass: '#e3fcef', fail: '#ffebe6', partial: '#fffae6' };

export type CommentValue =
  | { readonly kind: 'link'; readonly text: string; readonly href: string }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'verdict'; readonly glyph: string; readonly word: CommentVerdict }
  | { readonly kind: 'lines'; readonly lines: readonly string[] };

export interface CommentRow {
  readonly label: 'Ticket' | 'Platform' | 'Build' | 'Verdict' | 'Evidence' | 'Notes';
  readonly value: CommentValue;
}

export interface CommentView {
  readonly heading: string;
  /** The label cells' background. */
  readonly labelBackground: string;
  /** The six rows, in the template's order. */
  readonly rows: readonly CommentRow[];
}

/** A link only when it is https: the label search a record has before its issue exists is still one; anything else is text. */
const isHttps = (url: string): boolean => url.startsWith('https://');

export function commentView(ticketKey: string, comment: Pick<TicketComment, 'verdict' | 'build' | 'evidenceUrl' | 'notes'>): CommentView {
  const { verdict } = comment;
  return {
    heading: COMMENT_HEADING[verdict],
    labelBackground: COMMENT_LABEL_BACKGROUND[verdict],
    rows: [
      { label: 'Ticket', value: { kind: 'link', text: ticketKey, href: jiraBrowseHref(ticketKey) } },
      { label: 'Platform', value: { kind: 'text', text: COMMENT_PLATFORM } },
      { label: 'Build', value: { kind: 'text', text: comment.build } },
      { label: 'Verdict', value: { kind: 'verdict', glyph: COMMENT_VERDICT_GLYPH[verdict], word: verdict } },
      { label: 'Evidence', value: isHttps(comment.evidenceUrl) ? { kind: 'link', text: EVIDENCE_LINK_TEXT, href: comment.evidenceUrl } : { kind: 'text', text: EVIDENCE_LINK_TEXT } },
      { label: 'Notes', value: { kind: 'lines', lines: comment.notes } },
    ],
  };
}
