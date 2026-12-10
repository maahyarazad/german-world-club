import { createHash } from 'node:crypto'
import nodemailer from 'nodemailer'
import type { Transporter } from 'nodemailer'
import { renderMail, LOGO_CID } from './mail-templates.ts'
import { LOGO_BASE64 } from './mail-logo.ts'

/**
 * Mail over SMTP, through **nodemailer** (resilience.md §2).
 *
 * Declared fallback: **enqueue for later**. `app.enqueueMail` writes
 * `mail_outbox` and the `mail.deliver` job calls `send()` here — so a slow or
 * down mail server delays a mail, never the registration or reset that asked
 * for it. A failed send stays in the outbox with its error and retries with
 * backoff (decorators/mail.ts).
 *
 * The exception is the email verification code: `app.sendMailInstantly` calls
 * `send()` inside the request and refuses with 503 on failure, with no
 * fallback, because a late code is a stale code.
 *
 * One transporter for the whole process, created on first use from
 * SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS: it keeps its connection
 * settings, and a server with no SMTP configured must still boot.
 */

/** Derived from the message's content, so a repeat is recognisably the same. */
export function messageId({ to, template, subjectKey }) {
  return createHash('sha256').update([to, template, subjectKey].join(':')).digest('hex').slice(0, 32)
}

export type SmtpSettings = {
  host?: string
  port?: number
  user?: string
  pass?: string
  /** The sender address; defaults to `user`. */
  from?: string
  /** CANONICAL_ORIGIN, for links in the mail (the password-reset link). */
  origin?: string
  /** Test seam: a ready transporter (e.g. nodemailer's jsonTransport). */
  transport?: Transporter
}

let shared: Transporter | null = null

export function createMailClient({ host, port = 587, user, pass, from, origin = '', transport }: SmtpSettings = {}) {
  const configured = Boolean(transport || host)
  const transporter = () => transport ?? (shared ??= nodemailer.createTransport({
    host,
    port,
    // 465 is TLS from the first byte; every other port upgrades with STARTTLS.
    secure: port === 465,
    auth: user ? { user, pass } : undefined,
    // Inside the 10 s the mail breaker allows (config/budgets.ts), so a stuck
    // server fails the attempt instead of pinning the delivery job.
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    socketTimeout: 8_000,
  }))

  return {
    name: 'mail',
    configured,

    async send({ to, template, subjectKey, variables = {} }: {
      to: string; template: string; subjectKey: string; variables?: Record<string, unknown>
    }) {
      if (!configured) {
        // Thrown, so the outbox keeps the row and says why in last_error.
        throw new Error('SMTP is not configured (set SMTP_HOST)')
      }
      const id = messageId({ to, template, subjectKey })
      const { subject, text, html } = renderMail(template, variables, { origin })
      const info = await transporter().sendMail({
        from: from || user,
        to,
        subject,
        text,
        // Text and HTML from one source (mail-templates.ts), sent as multipart/alternative.
        html,
        // The logo rides inside the message, referenced by `cid:` from the HTML: it needs no
        // URL to be reachable, deployed or allowed. (A `data:` URI is not an option: Gmail and
        // Outlook strip images written that way, which is exactly the broken logo this fixes.)
        attachments: [{
          filename: 'gwc-logo-header.png',
          content: LOGO_BASE64,
          encoding: 'base64',
          contentType: 'image/png',
          cid: LOGO_CID,
          contentDisposition: 'inline',
        }],
        // The same id on a retry, so a mail whose acknowledgement was lost is
        // recognisable as a repeat by the receiving side.
        messageId: `<${id}@german-world-club>`,
        // Every platform mail is machine-sent and nobody reads replies to it
        // (feature 020, research R6): these stop out-of-office and other
        // auto-responders from answering, which would otherwise bounce
        // between two robots or land in MAIL_FROM unread.
        headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
      })
      return { delivered: true, messageId: id, providerId: info?.messageId ?? null }
    },
  }
}

/**
 * The declared unavailable behaviour: accept it for later delivery.
 *
 * Returns rather than throws, because the caller's action succeeded — only the
 * notification is deferred. Throwing here would fail a member's registration
 * because a mail server was busy.
 */
export function mailDeferred(message) {
  return { delivered: false, deferred: true, messageId: messageId(message) }
}
