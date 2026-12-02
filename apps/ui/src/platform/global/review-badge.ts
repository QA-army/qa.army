// What the outer loop did about a ticket's latest record, in the six words its card and detail show.
// A badge says what a reviewer did, never what the verdict is: a review changes no run's status, no
// stored status and not the record's verdict word (README "The honesty rule"). Plain TypeScript, so the
// backend's tests cover it (backend/test/ui-review-badge.test.ts).
import type { CommentVerdict, GlobalTicket, TicketComment } from '../lib/global-payload.ts';

export type ReviewTone = 'muted' | 'hold' | 'ok' | 'bad' | 'partial' | 'corrected';

/** The emoji the Jira comment's Verdict cell carries, as the UI draws it (Jira gets the emoji nodes). */
export const VERDICT_GLYPH: Readonly<Record<CommentVerdict, string>> = { pass: '✅', fail: '❌', partial: '🌻' };

const APPROVED: Readonly<Record<CommentVerdict, { readonly label: string; readonly tone: ReviewTone }>> = {
  pass: { label: `Approved ${VERDICT_GLYPH.pass}`, tone: 'ok' },
  fail: { label: `Approved ${VERDICT_GLYPH.fail}`, tone: 'bad' },
  partial: { label: `Approved ${VERDICT_GLYPH.partial}`, tone: 'partial' },
};

/** A ticket's review badge: Not reviewed, Hold, Approved with the verdict's emoji, or Corrected. */
export function reviewBadge(ticket: Pick<GlobalTicket, 'lifecycle' | 'review'>): { readonly label: string; readonly tone: ReviewTone } {
  const { review } = ticket;
  if (ticket.lifecycle.attributes.correctedVerdict || review?.decision === 'correct') return { label: 'Corrected', tone: 'corrected' };
  if (review?.decision === 'hold') return { label: 'Hold', tone: 'hold' };
  // An approve without a verdict can't happen (the API refuses it since 7fcfc37); shown as Not reviewed, defensively.
  if (review?.decision === 'approve' && review.verdict) return APPROVED[review.verdict];
  return { label: 'Not reviewed', tone: 'muted' };
}

/** The label over the comment table: the comment is a draft until QA.army-Soldier posts it. */
export const commentLabel = (comment: Pick<TicketComment, 'posted'>): string => (comment.posted ? 'Posted' : 'Draft, not posted');

/** What the comment is waiting on, under its label: QA.army-Soldier posts an approved one, in his next session. */
export function commentCaption(ticket: Pick<GlobalTicket, 'key' | 'review'> & { readonly comment: Pick<TicketComment, 'posted'> }): string {
  if (ticket.comment.posted) return `posted to ${ticket.key}`;
  if (ticket.review?.decision === 'approve') return `approved; QA.army-Soldier posts this to ${ticket.key} in his next session`;
  return `the one comment QA.army-Soldier may post to ${ticket.key}, once the record is approved`;
}
