/**
 * Inviting existing customers to their accounts online (Everton, 30 Nov 2026).
 *
 * His rulings: a personal link per customer so it isn't taken for spam or a
 * scam; Google recommended for ease and trust; the email must be exciting
 * ("Alka Vida makes it even easier! Online Ordering is here!!"), with 1-click
 * Google sign-in naming their address, a one-time set-password link showing
 * how long it lasts, the option of going straight to alkavidaja.com, and how
 * to keep the site on their phone like an app. Start with the customers who
 * owe, send at a set time (9am on 1 Dec).
 *
 * The office schedules invitations; the app sends each at its time (checked
 * every minute), making the customer's login if they have none. The link
 * lasts 14 days; Forgot password covers anyone who misses it.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/index.ts';
import type { Actor } from './core.ts';
import { audit, BUSINESS_TIMEZONE, requireRole, siteUrl } from './core.ts';
import { mailConfigured, sendMail, logoPath } from './documents.ts';
import { esc } from './emailkit.ts';
import { customerGreeting } from './greeting.ts';
import { UNUSABLE_PASSWORD, invitationLink } from './invitations.ts';
import { RuleViolation } from '@alka/shared';

const VALID_FOR_DAYS = 14;
const PHONE = '876-528-6112';
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const isGmail = (email: string) => /@(gmail|googlemail)\.com$/i.test(email);
const usableEmail = (raw: string | null | undefined) => {
  const e = String(raw ?? '').trim().toLowerCase();
  return EMAIL_RE.test(e) ? e : '';
};

/** "Wed 16 Dec" in Jamaica time. */
function shortDay(d: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: BUSINESS_TIMEZONE, weekday: 'short', day: 'numeric', month: 'short',
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('weekday')} ${get('day')} ${get('month')}`;
}

/* ------------------------------------------------------------------ */
/* The email                                                           */
/* ------------------------------------------------------------------ */

export interface InviteEmailInput {
  name: string;          // first name, or '' for "Hi there"
  email: string;         // the address on file (and their Google account)
  link: string;          // personal set-password link
  validUntil: Date;
}

export function renderInviteEmail(i: InviteEmailInput): { subject: string; html: string; text: string } {
  const site = siteUrl();
  const signIn = `${site}/#/sign-in`;
  const host = site.replace(/^https?:\/\//, '');
  const hi = i.name ? `Hi ${i.name}!` : 'Hi there!';
  const until = shortDay(i.validUntil);
  const google = isGmail(i.email);

  const label = (t: string) =>
    `<div style="font-size:13px;font-weight:bold;color:#0E76BC;text-transform:uppercase;letter-spacing:.6px">${t}</div>`;
  const pill = (href: string, text: string, solid: boolean) =>
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:10px"><tr><td style="border-radius:28px;${solid ? 'background:#108000' : 'background:#ffffff;border:2px solid #0E76BC'}">`
    + `<a href="${esc(href)}" style="display:inline-block;padding:13px 26px;font-size:17px;font-weight:bold;color:${solid ? '#ffffff' : '#0E76BC'};text-decoration:none">${text}</a></td></tr></table>`;
  const note = (t: string) => `<div style="font-size:14px;color:#5B6676;margin-top:8px">${t}</div>`;

  const googleBlock = `<tr><td style="padding:26px 24px 6px">${label(google ? '1-click sign in' : 'Use Google?')}`
    + pill(signIn, '<span style="color:#4285F4">G</span>&nbsp; Sign in with Google', false)
    + note(`Use your Google account <b style="color:#1d2433">${esc(i.email)}</b>`) + '</td></tr>';
  const passwordBlock = `<tr><td style="padding:${google ? '20px' : '26px'} 24px 6px">${label(google ? 'No Google account?' : 'Set your password')}`
    + pill(i.link, 'Set my password', true)
    + note(`Your one-time link is valid until <b style="color:#1d2433">${esc(until)}</b>.`) + '</td></tr>';

  const logo = logoPath()
    ? `<img src="${esc(`${site}/api/logo`)}" alt="Alka Vida" height="58" style="display:block;height:58px;border:0">`
    : '<div style="font-size:26px;font-weight:800;color:#2D3590">Alka Vida</div>';

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Online ordering is here!</title></head>
<body style="margin:0;padding:0;background:#eef3f8;font-family:Arial,Helvetica,sans-serif;color:#1d2433">
<div style="display:none;max-height:0;overflow:hidden">Order water and see your account any time at ${esc(host)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef3f8"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden">
<tr><td align="center" style="padding:22px 24px 14px">${logo}</td></tr>
<tr><td align="center" style="background:#2D3590;background-image:linear-gradient(135deg,#0E76BC 0%,#2D3590 100%);padding:30px 24px 32px">
<div style="font-size:17px;font-weight:bold;color:#AFE0E5;letter-spacing:.3px">Alka Vida makes it even easier!</div>
<div style="font-size:34px;line-height:1.1;font-weight:800;color:#ffffff;margin-top:8px">Online ordering<br>is <span style="color:#FFFF00">here!!</span></div>
<div style="font-size:16px;line-height:1.45;color:#ffffff;margin-top:14px">${esc(hi)} Order water, check your balance and see your statements, any time, right from your phone.</div>
</td></tr>
${google ? googleBlock + passwordBlock : passwordBlock + googleBlock}
<tr><td style="padding:20px 24px 4px">${label('Or go straight there')}
<div style="font-size:15px;line-height:1.45;margin-top:8px">Visit <a href="${esc(site)}" style="color:#0E76BC;font-weight:bold;text-decoration:none">${esc(host)}</a>, tap <b>Sign in</b> and choose <b>Continue with Google</b>, or <b>Forgot password</b> to get a link to your email.</div></td></tr>
<tr><td style="padding:22px 24px 6px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eaf6fb;border-radius:12px"><tr><td style="padding:16px 18px">
<div style="font-size:16px;font-weight:bold;color:#2D3590">&#128241; Keep it on your phone like an app</div>
<div style="font-size:14px;line-height:1.5;margin-top:8px"><b>iPhone:</b> open ${esc(host)} in Safari, tap <b>Share</b> <span style="color:#0E76BC">&#11014;</span> then <b>Add to Home Screen</b>.</div>
<div style="font-size:14px;line-height:1.5;margin-top:4px"><b>Android:</b> open it in Chrome, tap <b>&#8942;</b> then <b>Add to Home screen</b>.</div>
</td></tr></table></td></tr>
<tr><td style="padding:22px 24px 26px"><div style="font-size:14px;line-height:1.5">You can still order by WhatsApp or phone, same as always. Questions? WhatsApp or call us on <b style="white-space:nowrap">${PHONE}</b>.</div>
<div style="font-size:15px;font-weight:bold;color:#2D3590;margin-top:14px">The Alka Vida team</div></td></tr>
<tr><td style="background:#f4f6f9;padding:14px 24px;font-size:12px;line-height:1.5;color:#5B6676">This email comes from Alka Vida and every link goes to ${esc(host)}. We will never ask for your card or bank details by email.<br>Alka Vida &middot; 1506 Investments Limited</td></tr>
</table></td></tr></table></body></html>`;

  const lines = [
    'Alka Vida makes it even easier! Online ordering is here!!',
    '',
    `${hi} Order water, check your balance and see your statements, any time, right from your phone.`,
    '',
    `Sign in with Google: ${signIn}`,
    `Use your Google account ${i.email}`,
    '',
    `${google ? 'No Google account? ' : ''}Set your password with your one-time link (valid until ${until}):`,
    i.link,
    '',
    `Or go straight to ${host}, tap Sign in, and choose Continue with Google or Forgot password.`,
    '',
    'Keep it on your phone like an app:',
    `iPhone: open ${host} in Safari, tap Share, then Add to Home Screen.`,
    'Android: open it in Chrome, tap the three dots, then Add to Home screen.',
    '',
    `You can still order by WhatsApp or phone, same as always. Questions? WhatsApp or call us on ${PHONE}.`,
    '',
    'The Alka Vida team',
  ];
  const subject = i.name ? `Online ordering is here, ${i.name}!` : 'Online ordering is here!';
  return { subject, html, text: lines.join('\n') };
}

/* ------------------------------------------------------------------ */
/* Who can be invited, and where each one stands                       */
/* ------------------------------------------------------------------ */

export interface InviteRow {
  customerId: string;
  name: string;
  email: string;
  usableEmail: boolean;
  google: boolean;
  balanceCents: number;
  status: 'Signed in' | 'Scheduled' | 'Invited' | 'Failed' | 'Not invited';
  statusAt: string | null;
  detail: string | null;
  scheduledId: string | null;
}

export async function inviteBoard(db: Db, actor: Actor): Promise<InviteRow[]> {
  requireRole(actor, 'admin');
  const rows = await db.query<{
    id: string; name: string; email: string | null; balance_cents: string | number;
    user_id: string | null; password_hash: string | null; google_sub: string | null; last_login_at: string | null;
    inv_id: string | null; inv_send_at: string | null; inv_sent_at: string | null; inv_failed: string | null;
    inv_cancelled: string | null;
  }>(
    `SELECT c.id, c.name, c.email,
            COALESCE(b.balance_cents, 0) AS balance_cents,
            u.id AS user_id, u.password_hash, u.google_sub, u.last_login_at::text AS last_login_at,
            pi.id AS inv_id, pi.send_at::text AS inv_send_at, pi.sent_at::text AS inv_sent_at,
            pi.failed AS inv_failed, pi.cancelled_at::text AS inv_cancelled
     FROM customers c
     LEFT JOIN users u ON u.id = c.user_id
     LEFT JOIN customer_balances b ON b.customer_id = c.id
     LEFT JOIN LATERAL (
       SELECT * FROM portal_invites p WHERE p.customer_id = c.id AND p.cancelled_at IS NULL
       ORDER BY p.created_at DESC LIMIT 1
     ) pi ON true
     WHERE c.active AND NOT c.is_walk_in
     ORDER BY c.name`,
  );
  return rows.map((r) => {
    const email = usableEmail(r.email);
    const signedIn = !!r.user_id && (r.password_hash !== UNUSABLE_PASSWORD || !!r.google_sub || !!r.last_login_at);
    let status: InviteRow['status'] = 'Not invited';
    let statusAt: string | null = null;
    let detail: string | null = null;
    if (signedIn) { status = 'Signed in'; statusAt = r.last_login_at; }
    else if (r.inv_id && r.inv_failed) { status = 'Failed'; statusAt = r.inv_send_at; detail = r.inv_failed; }
    else if (r.inv_id && r.inv_sent_at) { status = 'Invited'; statusAt = r.inv_sent_at; }
    else if (r.inv_id) { status = 'Scheduled'; statusAt = r.inv_send_at; }
    return {
      customerId: r.id, name: r.name, email: String(r.email ?? '').trim(),
      usableEmail: !!email, google: !!email && isGmail(email),
      balanceCents: Number(r.balance_cents) || 0,
      status, statusAt, detail,
      scheduledId: status === 'Scheduled' ? r.inv_id : null,
    };
  });
}

/* ------------------------------------------------------------------ */
/* Scheduling                                                          */
/* ------------------------------------------------------------------ */

export async function scheduleInvites(
  db: Db, actor: Actor, customerIds: readonly string[], sendAt: string,
): Promise<{ scheduled: number; skipped: Array<{ name: string; reason: string }> }> {
  requireRole(actor, 'admin');
  const when = new Date(sendAt);
  if (Number.isNaN(when.getTime())) throw new RuleViolation('choose when to send them');
  if (customerIds.length === 0) throw new RuleViolation('tick at least one customer');
  if (!mailConfigured()) throw new RuleViolation('no mail account is set up, so invitations cannot be sent');

  const board = new Map((await inviteBoard(db, actor)).map((r) => [r.customerId, r]));
  const skipped: Array<{ name: string; reason: string }> = [];
  const ok: string[] = [];
  for (const id of new Set(customerIds)) {
    const r = board.get(id);
    if (!r) { skipped.push({ name: id, reason: 'not an active customer' }); continue; }
    if (!r.usableEmail) { skipped.push({ name: r.name, reason: 'no usable email on file' }); continue; }
    if (r.status === 'Signed in') { skipped.push({ name: r.name, reason: 'already signs in' }); continue; }
    if (r.status === 'Scheduled') { skipped.push({ name: r.name, reason: 'already scheduled' }); continue; }
    ok.push(id);
  }
  await db.tx(async (t) => {
    for (const id of ok) {
      await t.query(
        `INSERT INTO portal_invites (customer_id, send_at, created_by) VALUES ($1,$2,$3)`,
        [id, when.toISOString(), actor.id],
      );
    }
    await audit(t, actor, 'create', 'Settings', null, 'Portal invitations', {
      scheduled: ok.length, sendAt: when.toISOString(),
    });
  });
  return { scheduled: ok.length, skipped };
}

export async function cancelInvites(db: Db, actor: Actor, inviteIds: readonly string[]): Promise<number> {
  requireRole(actor, 'admin');
  const rows = await db.query(
    `UPDATE portal_invites SET cancelled_at = now()
     WHERE id = ANY($1::uuid[]) AND sent_at IS NULL AND cancelled_at IS NULL RETURNING id`,
    [[...inviteIds]],
  );
  await audit(db, actor, 'update', 'Settings', null, 'Portal invitations', { cancelled: rows.length });
  return rows.length;
}

/* ------------------------------------------------------------------ */
/* Sending                                                             */
/* ------------------------------------------------------------------ */

let sending = false;

/** Sends every invitation that is due. Safe to call every minute. */
export async function sendDueInvites(db: Db, now: Date = new Date()): Promise<{ sent: number; failed: number }> {
  if (sending) return { sent: 0, failed: 0 };
  sending = true;
  let sent = 0;
  let failed = 0;
  try {
    const due = await db.query<{ id: string; customer_id: string; created_by: string | null }>(
      `SELECT id, customer_id, created_by FROM portal_invites
       WHERE sent_at IS NULL AND cancelled_at IS NULL AND failed IS NULL AND send_at <= $1
       ORDER BY send_at, created_at`, [now.toISOString()],
    );
    if (due.length && !mailConfigured()) return { sent: 0, failed: 0 };
    for (const d of due) {
      try {
        await sendOne(db, d.id, d.customer_id, d.created_by);
        sent++;
      } catch (err) {
        failed++;
        await db.query(`UPDATE portal_invites SET failed = $2 WHERE id = $1`,
          [d.id, (err as Error).message.slice(0, 300)]);
      }
    }
  } finally {
    sending = false;
  }
  return { sent, failed };
}

async function sendOne(db: Db, inviteId: string, customerId: string, createdBy: string | null): Promise<void> {
  const c = await db.maybeOne<{
    id: string; name: string; email: string | null; contact_person: string | null;
    account_type: string | null; user_id: string | null; active: boolean;
  }>(
    `SELECT id, name, email, contact_person, account_type, user_id, active FROM customers WHERE id = $1`,
    [customerId],
  );
  if (!c || !c.active) throw new Error('the customer is no longer active');
  const email = usableEmail(c.email);
  if (!email) throw new Error('no usable email on file');

  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + VALID_FOR_DAYS * 24 * 3600 * 1000);

  await db.tx(async (t) => {
    let userId = c.user_id;
    if (userId) {
      const u = await t.one<{ password_hash: string; google_sub: string | null; active: boolean }>(
        `SELECT password_hash, google_sub, active FROM users WHERE id = $1`, [userId]);
      if (!u.active) throw new Error('their login has been withdrawn');
      if (u.password_hash !== UNUSABLE_PASSWORD || u.google_sub) throw new Error('already signs in');
    } else {
      const taken = await t.maybeOne(`SELECT 1 FROM users WHERE lower(email) = $1`, [email]);
      if (taken) throw new Error('this email already belongs to another login');
      const u = await t.one<{ id: string }>(
        `INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,'customer') RETURNING id`,
        [email, c.name, UNUSABLE_PASSWORD],
      );
      userId = u.id;
      const linked = await t.query(
        `UPDATE customers SET user_id = $2 WHERE id = $1 AND user_id IS NULL RETURNING id`, [c.id, userId]);
      if (linked.length === 0) throw new Error('the account got a login meanwhile');
    }
    await t.query(`UPDATE user_invitations SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [userId]);
    await t.query(
      `INSERT INTO user_invitations (user_id, token_hash, expires_at, created_by, purpose)
       VALUES ($1,$2,$3,$4,'invite')`,
      [userId, hashToken(token), expiresAt.toISOString(), createdBy ?? userId],
    );
    await t.query(
      `UPDATE portal_invites SET sent_to = $2, expires_at = $3 WHERE id = $1`,
      [inviteId, email, expiresAt.toISOString()],
    );
  });

  const mail = renderInviteEmail({
    name: customerGreeting(c), email, link: invitationLink(token), validUntil: expiresAt,
  });
  await sendMail({ to: email, subject: mail.subject, text: mail.text, html: mail.html });
  await db.query(`UPDATE portal_invites SET sent_at = now() WHERE id = $1`, [inviteId]);
}

/** The email as one customer would get it, for the office to look at first. */
export async function previewInvite(db: Db, actor: Actor, customerId: string): Promise<string> {
  requireRole(actor, 'admin');
  const c = await db.one<{ name: string; email: string | null; contact_person: string | null; account_type: string | null }>(
    `SELECT name, email, contact_person, account_type FROM customers WHERE id = $1`, [customerId]);
  const email = usableEmail(c.email) || 'their.email@example.com';
  return renderInviteEmail({
    name: customerGreeting(c), email,
    link: `${siteUrl()}/#/set-password?token=PREVIEW-ONLY`,
    validUntil: new Date(Date.now() + VALID_FOR_DAYS * 24 * 3600 * 1000),
  }).html;
}
