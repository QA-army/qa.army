// SPDX-License-Identifier: MIT
// The mail a sign-up sends, for a Run that makes its own new account. A worker that has a mailbox gives each attempt a
// fresh address. When a step needs the code or the link, the browser's process asks for it over a private socket, and
// the worker waits for the mail. The address, the code and the link stay in the worker and that process: they are
// scrubbed from everything kept, and never reach workflow history.
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mayUseSignIn, signInSites, webOrigin } from './sign-in-scope.ts';

/** How long a step waits for the mail it needs. */
export const MAIL_WAIT_MS = 60_000;
/** Where the browser's process asks for the mail. Unset: the Run has no inbox of its own. */
export const MAIL_SOCKET_ENV = 'QAARMY_MAIL_SOCKET';

export type MailKind = 'code' | 'link';
/** The steps that need a mail before they can start. */
export const waitsForMail = (step: { readonly type: string } | undefined): boolean => step?.type === 'verify_otp' || step?.type === 'verify_link';
export type SignupMail =
  | { readonly kind: MailKind; readonly value: string; readonly receivedAt: string }
  /** A mail came, and its link leads to another site, so the link itself is not given. */
  | { readonly kind: 'other-site'; readonly host: string; readonly receivedAt: string };

export interface OpenMailbox {
  readonly id: string;
  readonly address: string;
}

/** Inboxes for sign-up mail. Any mail service can stand behind it. */
export interface SignupMailbox {
  /** A new address for this Run. */
  open(run: { readonly runId: string }): Promise<OpenMailbox>;
  /** The newest code or link that came after `after` (any, when null), or null when none came within waitMs. */
  waitForMail(query: {
    readonly runId: string;
    readonly mailboxId: string;
    readonly kind: MailKind;
    readonly after: string | null;
    readonly siteUrl: string;
    readonly waitMs: number;
    readonly signal?: AbortSignal;
  }): Promise<SignupMail | null>;
  /** Closes what this Run has open, if anything. The worker that asks may not be the one that opened it. */
  close(run: { readonly runId: string }): Promise<void>;
}

/** One new user's inbox. `values` holds what it gave out, for scrubbing. */
export interface SignupInbox {
  readonly values: readonly string[];
  next(kind: MailKind, siteUrl: string, signal?: AbortSignal): Promise<SignupMail | null>;
}

/** A link and the parts of it that are as good as the whole: its tokens may show up alone in an address or a log line. */
function secretParts(mail: SignupMail): string[] {
  if (mail.kind === 'other-site') return [];
  if (mail.kind === 'code') return [mail.value];
  const url = new URL(mail.value);
  return [
    mail.value,
    `${url.pathname}${url.search}${url.hash}`.length > 8 ? `${url.pathname}${url.search}${url.hash}` : '',
    ...[...url.searchParams.values()].filter((value) => value.length >= 6),
    ...url.pathname.split('/').filter((part) => part.length >= 12),
    url.hash.length > 8 ? url.hash.slice(1) : '',
  ].filter(Boolean);
}

export function signupInbox(mailbox: SignupMailbox, runId: string, box: OpenMailbox): SignupInbox {
  const values: string[] = [];
  let after: string | null = null;
  return {
    values,
    async next(kind, siteUrl, signal) {
      const mail = await mailbox.waitForMail({ runId, mailboxId: box.id, kind, after, siteUrl, waitMs: MAIL_WAIT_MS, ...(signal ? { signal } : {}) });
      if (!mail) return null;
      after = mail.receivedAt;
      // Checked here too, whatever the mailbox says: only the site under test is ever opened.
      if (mail.kind === 'link') {
        const origin = webOrigin(mail.value);
        if (!origin || !mayUseSignIn(origin, signInSites(siteUrl))) {
          return { kind: 'other-site', host: origin ? new URL(origin).host : 'an address that is not a web page', receivedAt: mail.receivedAt };
        }
      }
      values.push(...secretParts(mail));
      return mail;
    },
  };
}

/** What the browser's process is told: the value, or in plain words why there is none. */
async function answer(inbox: SignupInbox, kind: MailKind, siteUrl: string, signal: AbortSignal): Promise<{ value: string } | { reason: string }> {
  try {
    const mail = await inbox.next(kind, siteUrl, signal);
    if (!mail) {
      return { reason: `No email with a ${kind} reached the test inbox within ${MAIL_WAIT_MS / 1_000} seconds, so sign-up could not be finished. The site may not have sent it, may have sent it by text message, or may not accept the test address.` };
    }
    if (mail.kind === 'other-site') {
      return { reason: `The link in the sign-up email leads to ${mail.host}, which is not the site under test, so it was not opened.` };
    }
    return { value: mail.value };
  } catch {
    return { reason: 'The test inbox could not be read, so sign-up could not be finished. This says nothing about the site.' };
  }
}

export interface MailSocket {
  readonly path: string;
  close(): Promise<void>;
}

/** Answers one browser process's requests for mail, on a socket only this user can open. */
export async function serveSignupMail(inbox: SignupInbox, o: {
  readonly siteUrl: string;
  /** The inbox gave something out: called before the browser's process has it. */
  readonly onValue?: () => void;
  /** Called every few seconds while a step waits, so the wait is not taken for a stall. */
  readonly onWait?: () => void;
}): Promise<MailSocket> {
  const path = join(tmpdir(), `qa-mail-${createHash('sha256').update(randomUUID()).digest('hex').slice(0, 16)}.sock`);
  const ended = new AbortController();
  const server = createServer(async (req, res) => {
    const kind = req.url === '/code' ? 'code' : req.url === '/link' ? 'link' : null;
    if (!kind) return void res.writeHead(404).end();
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const tick = setInterval(() => o.onWait?.(), 5_000);
    try {
      const reply = await answer(inbox, kind, o.siteUrl, AbortSignal.any([gone.signal, ended.signal]));
      if ('value' in reply) o.onValue?.();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    } finally {
      clearInterval(tick);
    }
  });
  await new Promise<void>((ready, fail) => {
    server.once('error', fail);
    server.listen(path, ready);
  });
  await chmod(path, 0o600);
  return {
    path,
    async close() {
      ended.abort();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
      await rm(path, { force: true });
    },
  };
}
