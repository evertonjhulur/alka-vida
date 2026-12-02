/**
 * Sub-accounts, phase 1 (Everton, 2 Dec 2026).
 *
 * A login can open one or more customer accounts, each with a level:
 *   Full   - orders, invoices, statements, payments, profile;
 *   Orders - place orders and see order history; no money matters.
 * The main contact (customers.user_id, is_main) has Full. On a company
 * account the main contact may add colleagues and set their access; the
 * office may do so on any account. Removing someone keeps the record, and
 * what they ordered stays on the account.
 *
 * Covers: several people at one company (the clerk orders, accounts sees
 * invoices); one person with a company account and their own (an account
 * switcher in the portal); one email shared by several accounts.
 * Locations (access limited to addresses, statements by location) are
 * phase 2.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { Db, Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { audit, siteUrl } from './core.ts';
import { mailConfigured, sendMail } from './documents.ts';
import { renderEmail } from './emailkit.ts';
import { invitationLink, UNUSABLE_PASSWORD } from './invitations.ts';
import { ForbiddenError, RuleViolation } from '@alka/shared';

export type AccessLevel = 'Full' | 'Orders';
export const ACCESS_LEVELS: AccessLevel[] = ['Full', 'Orders'];
const INVITE_DAYS = 7;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export interface AccountChoice {
  customerId: string; name: string; level: AccessLevel; isMain: boolean; accountType: string;
}

/** The accounts this login can open, main contact first, then by name. */
export async function accountsFor(db: Queryable, userId: string): Promise<AccountChoice[]> {
  return db.query<AccountChoice>(
    `SELECT a.customer_id AS "customerId", c.name, a.level, a.is_main AS "isMain", c.account_type AS "accountType"
     FROM account_access a JOIN customers c ON c.id = a.customer_id
     WHERE a.user_id = $1 AND a.removed_at IS NULL AND c.active
     ORDER BY a.is_main DESC, lower(c.name)`, [userId]);
}

/** What this login may do on this account, or null when it has no access (any more). */
export async function accessOn(db: Queryable, userId: string, customerId: string): Promise<AccountChoice | null> {
  return (await accountsFor(db, userId)).find((a) => a.customerId === customerId) ?? null;
}

/** The account a customer login opens on when it signs in. */
export async function defaultAccount(db: Queryable, userId: string): Promise<string | null> {
  return (await accountsFor(db, userId))[0]?.customerId ?? null;
}

/* ------------------------------------------------------------------ */
/* Who may manage the people on an account                             */
/* ------------------------------------------------------------------ */

/**
 * The office (admin or office staff) on any account; a customer only on the
 * company account they are the main contact of.
 */
async function assertMayManage(t: Queryable, actor: Actor & { customerId?: string | null }, customerId: string) {
  if (actor.role === 'admin' || actor.role === 'user') return;
  if (actor.role !== 'customer' || actor.customerId !== customerId) {
    throw new ForbiddenError('you can only manage the people on your own account');
  }
  const a = await accessOn(t, actor.id, customerId);
  if (!a?.isMain) throw new ForbiddenError('only the main contact can add or remove people on this account');
  if (a.accountType !== 'Corporate') {
    throw new ForbiddenError('people can be added to company accounts; ask us to add someone to a home account');
  }
}

export interface PersonRow {
  accessId: string; userId: string; name: string; email: string; level: AccessLevel; isMain: boolean;
  addedAt: string; addedBy: string | null; lastLoginAt: string | null; waitingForPassword: boolean;
}

export async function listPeople(
  db: Db, actor: Actor & { customerId?: string | null }, customerId: string,
): Promise<PersonRow[]> {
  if (actor.role === 'customer') {
    // Anyone on the account may see who else is on it; only the main contact changes it.
    if (actor.customerId !== customerId || !(await accessOn(db, actor.id, customerId))) {
      throw new ForbiddenError('you can only see the people on your own account');
    }
  } else if (actor.role !== 'admin' && actor.role !== 'user') {
    throw new ForbiddenError('not available');
  }
  return db.query<PersonRow>(
    `SELECT a.id AS "accessId", u.id AS "userId", u.name, u.email, a.level, a.is_main AS "isMain",
            a.added_at::text AS "addedAt", ab.name AS "addedBy", u.last_login_at::text AS "lastLoginAt",
            (u.password_hash = $2 AND u.google_sub IS NULL AND u.last_login_at IS NULL) AS "waitingForPassword"
     FROM account_access a JOIN users u ON u.id = a.user_id
     LEFT JOIN users ab ON ab.id = a.added_by
     WHERE a.customer_id = $1 AND a.removed_at IS NULL AND u.active
     ORDER BY a.is_main DESC, lower(u.name)`, [customerId, UNUSABLE_PASSWORD]);
}

/* ------------------------------------------------------------------ */
/* Adding, changing, removing                                          */
/* ------------------------------------------------------------------ */

export async function addPerson(
  db: Db, actor: Actor & { customerId?: string | null }, customerId: string,
  input: { email?: string; name?: string; level?: string },
): Promise<{ accessId: string; name: string; email: string; newLogin: boolean; emailed: boolean }> {
  const email = String(input.email ?? '').trim();
  const name = String(input.name ?? '').trim();
  const level = (ACCESS_LEVELS as string[]).includes(String(input.level)) ? input.level as AccessLevel : 'Orders';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new RuleViolation('enter their email address');
  if (!name) throw new RuleViolation('enter their name');

  const done = await db.tx(async (t) => {
    await assertMayManage(t, actor, customerId);
    const c = await t.maybeOne<{ name: string }>(
      `SELECT name FROM customers WHERE id = $1 AND active AND NOT is_walk_in`, [customerId]);
    if (!c) throw new RuleViolation('that account could not be found');

    let user = await t.maybeOne<{ id: string; name: string; email: string; role: string; active: boolean }>(
      `SELECT id, name, email, role, active FROM users WHERE lower(email) = lower($1)`, [email]);
    let newLogin = false;
    if (user && user.role !== 'customer') {
      throw new RuleViolation('that email belongs to an Alka Vida staff login; use another email for them');
    }
    if (user && !user.active) {
      throw new RuleViolation(`the login for ${email} has been switched off; call us to turn it back on`);
    }
    if (!user) {
      user = await t.one(
        `INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,'customer')
         RETURNING id, name, email, role, active`, [email, name, UNUSABLE_PASSWORD]);
      newLogin = true;
    }
    const already = await t.maybeOne(
      `SELECT 1 FROM account_access WHERE customer_id = $1 AND user_id = $2 AND removed_at IS NULL`, [customerId, user.id]);
    if (already) throw new RuleViolation(`${user.name} is already on this account`);
    const row = await t.one<{ id: string }>(
      `INSERT INTO account_access (customer_id, user_id, level, added_by) VALUES ($1,$2,$3,$4) RETURNING id`,
      [customerId, user.id, level, actor.id]);
    // A new login chooses a password from a link (or just uses Google with this email).
    let token: string | null = null;
    if (newLogin) {
      token = randomBytes(32).toString('base64url');
      await t.query(
        `INSERT INTO user_invitations (user_id, token_hash, expires_at, created_by, purpose)
         VALUES ($1,$2, now() + make_interval(days => $3), $4, 'invite')`,
        [user.id, hashToken(token), INVITE_DAYS, actor.id]);
    }
    await audit(t, actor, 'update', 'Customer', customerId, c.name,
      { personAdded: { name: user.name, email: user.email, level }, newLogin });
    return { accessId: row.id, user, newLogin, token, customerName: c.name };
  });

  const emailed = await tellThem(done.user.email, done.user.name, done.customerName, level, done.token);
  return { accessId: done.accessId, name: done.user.name, email: done.user.email, newLogin: done.newLogin, emailed };
}

async function tellThem(to: string, name: string, account: string, level: AccessLevel, token: string | null): Promise<boolean> {
  if (!mailConfigured()) return false;
  const what = level === 'Full'
    ? 'place orders, and see its invoices, statements and payments'
    : 'place orders and follow them';
  const first = name.split(' ')[0];
  try {
    const mail = token
      ? renderEmail({
        preheader: `You can now order for ${account}`,
        heading: `You've been added to ${account}'s account`,
        greeting: `Good day ${first},`,
        intro: `You can now use ${account}'s Alka Vida account online to ${what}. `
          + `Choose your password with the button below. If this email is a Google account, you can also just `
          + `press "Continue with Google" at alkavidaja.com.`,
        button: { label: 'Choose my password', url: invitationLink(token) },
        outro: `The link works once and expires in ${INVITE_DAYS} days. If you were not expecting this, you can ignore it.`,
        offer: null,
      })
      : renderEmail({
        preheader: `You can now order for ${account}`,
        heading: `You've been added to ${account}'s account`,
        greeting: `Good day ${first},`,
        intro: `You can now use ${account}'s Alka Vida account online to ${what}. `
          + `Sign in at alkavidaja.com as you usually do, then pick ${account} from your accounts at the top of the page.`,
        button: { label: 'Sign in', url: `${siteUrl()}/#/sign-in` },
        outro: 'If you were not expecting this, you can ignore it, or let us know.',
        offer: null,
      });
    await sendMail({ to, subject: `You've been added to ${account}'s Alka Vida account`, text: mail.text, html: mail.html });
    return true;
  } catch {
    return false;
  }
}

export async function changeLevel(
  db: Db, actor: Actor & { customerId?: string | null }, customerId: string, accessId: string, level: string,
): Promise<void> {
  if (!(ACCESS_LEVELS as string[]).includes(level)) throw new RuleViolation('choose Full or Orders only');
  await db.tx(async (t) => {
    await assertMayManage(t, actor, customerId);
    const a = await t.maybeOne<{ is_main: boolean; level: string; name: string; c: string }>(
      `SELECT a.is_main, a.level, u.name, c.name AS c FROM account_access a
       JOIN users u ON u.id = a.user_id JOIN customers c ON c.id = a.customer_id
       WHERE a.id = $1 AND a.customer_id = $2 AND a.removed_at IS NULL FOR UPDATE OF a`, [accessId, customerId]);
    if (!a) throw new RuleViolation('that person is no longer on this account');
    if (a.is_main) throw new RuleViolation('the main contact always has full access');
    if (a.level === level) return;
    await t.query(`UPDATE account_access SET level = $2 WHERE id = $1`, [accessId, level]);
    await audit(t, actor, 'update', 'Customer', customerId, a.c,
      { personAccess: { name: a.name, before: a.level, after: level } });
  });
}

export async function removePerson(
  db: Db, actor: Actor & { customerId?: string | null }, customerId: string, accessId: string,
): Promise<void> {
  await db.tx(async (t) => {
    await assertMayManage(t, actor, customerId);
    const a = await t.maybeOne<{ is_main: boolean; user_id: string; name: string; c: string }>(
      `SELECT a.is_main, a.user_id, u.name, c.name AS c FROM account_access a
       JOIN users u ON u.id = a.user_id JOIN customers c ON c.id = a.customer_id
       WHERE a.id = $1 AND a.customer_id = $2 AND a.removed_at IS NULL FOR UPDATE OF a`, [accessId, customerId]);
    if (!a) throw new RuleViolation('that person is no longer on this account');
    if (a.is_main) throw new RuleViolation('the main contact cannot be removed; ask us to change the main contact');
    if (actor.role === 'customer' && a.user_id === actor.id) throw new RuleViolation('you cannot remove yourself');
    await t.query(`UPDATE account_access SET removed_at = now(), removed_by = $2 WHERE id = $1`, [accessId, actor.id]);
    await audit(t, actor, 'update', 'Customer', customerId, a.c, { personRemoved: a.name });
  });
}

/**
 * Merging a duplicate customer: the people on it come across too, unless
 * already on the survivor. (The main contact's login is moved by the merge
 * itself through customers.user_id.)
 */
export async function moveAccessOnMerge(t: Queryable, survivorId: string, mergedId: string): Promise<number> {
  const rows = await t.query<{ id: string }>(
    `UPDATE account_access m SET customer_id = $1, is_main = false
     WHERE m.customer_id = $2 AND m.removed_at IS NULL AND NOT m.is_main
       AND NOT EXISTS (SELECT 1 FROM account_access s WHERE s.customer_id = $1 AND s.user_id = m.user_id AND s.removed_at IS NULL)
     RETURNING m.id`, [survivorId, mergedId]);
  return rows.length;
}
