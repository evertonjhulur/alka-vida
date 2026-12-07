/**
 * Customers open their own accounts (Everton, 31 Oct 2026).
 *
 * "The approval step is adding a layer of cumbersome for only a few
 * customers. Most customers will be logged at retail prices and anybody that
 * needs to be changed can be adjusted by the office." So a sign-up makes the
 * customer AND the login at once, and signs them in:
 *
 *  - a home on the Retail price list, a business on Corporate (only the
 *    5 gallon differs) - the tier is assigned, no price is changed;
 *  - cash on delivery (pay on delivery or by bank transfer), billed per
 *    delivery: credit and weekly/monthly invoicing are the office's to give;
 *  - the delivery zone they picked, with its days, or none ("not sure") for
 *    the office to place;
 *  - with Google, or with an email and a password.
 *
 * An email already on a customer is never made into a second customer: Google
 * (which has proved the address is theirs) signs them into it; an email and
 * password is turned away. A phone already on a customer is let through but
 * flagged. The office sees every new one under Needs a decision and marks it
 * looked at.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { Db, Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { audit, getSetting, requireRole, siteUrl } from './core.ts';
import { checkApplicant, publicPin, type AccountType } from './registration.ts';
import { UNUSABLE_PASSWORD } from './invitations.ts';
import { mailConfigured, sendMail } from './documents.ts';
import { customerEmail } from './emailkit.ts';
import { DEFAULT_ACCOUNT_SQL, hashPassword, signToken, SESSION_TTL_SECONDS, type Session } from '../lib/auth.ts';
import { verifyGoogleToken, type GoogleProfile } from '../lib/google.ts';
import { composeAddress, RuleViolation } from '@alka/shared';

const MIN_PASSWORD = 8;
/** "Keep me signed in" for a customer: 30 days. Staff stay on the usual 12 hours. */
export const REMEMBER_TTL_SECONDS = 30 * 24 * 3600;
const PHONE = '876-528-6112';

export type SessionOut = { token: string; session: Omit<Session, 'exp'>; ttl: number };

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

async function sessionFor(db: Queryable, userId: string, remember = false): Promise<SessionOut> {
  const u = await db.one<{ id: string; name: string; role: Session['role'] }>(
    `SELECT id, name, role FROM users WHERE id = $1`, [userId]);
  const c = await db.maybeOne<{ id: string }>(DEFAULT_ACCOUNT_SQL, [userId]);
  await db.query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [userId]);
  const session = { id: u.id, name: u.name, role: u.role, customerId: c?.id ?? null };
  const ttl = remember && u.role === 'customer' ? REMEMBER_TTL_SECONDS : SESSION_TTL_SECONDS;
  return { token: signToken(session, ttl), session, ttl };
}

/** Customers on file with this email who could be this person (not walk-ins, not merged away). */
async function customersWithEmail(db: Queryable, email: string) {
  return db.query<{ id: string; name: string; user_id: string | null }>(
    `SELECT id, name, user_id FROM customers
     WHERE active AND NOT is_walk_in AND lower(trim(email)) = lower(trim($1))`, [email]);
}

/* ------------------------------------------------------------------ */
/* Continue with Google                                                */
/* ------------------------------------------------------------------ */

export type GoogleResult =
  | ({ kind: 'signedIn' } & SessionOut)
  | { kind: 'needsDetails'; profile: { email: string; firstName: string; lastName: string } };

/**
 * The person Google vouches for: signed into their login if they have one
 * (staff included), into the customer that already has their email if there
 * is exactly one, or asked for their delivery details to open an account.
 */
export async function googleSignIn(db: Db, credential: string, remember = false): Promise<GoogleResult> {
  const g = await verifyGoogleToken(credential);
  return signInAs(db, g, remember);
}

async function signInAs(db: Db, g: GoogleProfile, remember: boolean): Promise<GoogleResult> {
  const user = await db.maybeOne<{ id: string; active: boolean }>(
    `SELECT id, active FROM users WHERE google_sub = $1
     UNION ALL
     SELECT id, active FROM users WHERE google_sub IS NULL AND lower(email) = lower($2)
     LIMIT 1`, [g.sub, g.email]);
  if (user) {
    if (!user.active) throw new RuleViolation('This login has been deactivated. Speak to the office.');
    await db.query(
      `UPDATE users SET google_sub = COALESCE(google_sub, $2), email_confirmed_at = COALESCE(email_confirmed_at, now())
       WHERE id = $1`, [user.id, g.sub]);
    return { kind: 'signedIn', ...(await sessionFor(db, user.id, remember)) };
  }

  // A customer the office already has, with this email and no login yet:
  // Google has proved the address is theirs, so this IS their login.
  const known = (await customersWithEmail(db, g.email)).filter((c) => !c.user_id);
  if (known.length > 1) {
    throw new RuleViolation(`This email is on more than one of our customer accounts. Call us on ${PHONE} and we'll set up your login.`);
  }
  if (known.length === 1) {
    const userId = await db.tx(async (t) => {
      const u = await t.one<{ id: string }>(
        `INSERT INTO users (email, name, password_hash, role, google_sub, email_confirmed_at)
         VALUES ($1,$2,$3,'customer',$4,now()) RETURNING id`,
        [g.email, g.name || known[0].name, UNUSABLE_PASSWORD, g.sub]);
      await t.query(`UPDATE customers SET user_id = $2 WHERE id = $1`, [known[0].id, u.id]);
      await audit(t, { id: u.id, name: g.name || known[0].name, role: 'customer' },
        'update', 'Customer', known[0].id, known[0].name, { login: 'made with Google sign-in' });
      return u.id;
    });
    return { kind: 'signedIn', ...(await sessionFor(db, userId, remember)) };
  }
  return { kind: 'needsDetails', profile: { email: g.email, firstName: g.firstName, lastName: g.lastName } };
}

/* ------------------------------------------------------------------ */
/* Creating an account                                                 */
/* ------------------------------------------------------------------ */

export interface SignupInput {
  method: 'google' | 'email';
  /** Google's ID token, for method 'google'. */
  credential?: string;
  /** For method 'email'. */
  email?: string;
  password?: string;
  accountType: AccountType;
  businessName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  phone: string;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  parish?: string | null;
  /** The delivery zone's name; blank = "not sure, place me". */
  zone?: string | null;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  remember?: boolean;
}

export type SignupResult = SessionOut & { customerId: string | null; existing: boolean; confirmSent: boolean };
/** Their phone is on an existing customer: a link went to the email on file instead (2 Dec 2026). */
export type LinkSent = { linkSent: true; sentTo: string };

/** The last seven digits: 876-528-6112, (876) 5286112 and 5286112 are one phone. */
const phoneKey = (p: string) => p.replace(/\D/g, '').slice(-7);

export async function signUp(db: Db, input: SignupInput & { notExisting?: boolean }): Promise<SignupResult | LinkSent> {
  const method = input.method === 'google' ? 'Google' : input.method === 'email' ? 'Email' : null;
  if (!method) throw new RuleViolation('choose Google or email to sign up');

  let google: GoogleProfile | null = null;
  let email: string;
  if (method === 'Google') {
    google = await verifyGoogleToken(String(input.credential ?? ''));
    // Already ours (a login, or a customer with this email): just sign in.
    const known = await signInAs(db, google, !!input.remember);
    if (known.kind === 'signedIn') {
      return { ...known, customerId: known.session.customerId ?? null, existing: true, confirmSent: false };
    }
    email = google.email;
    // Their email is on a customer that already has a login under another
    // address: still never a second customer.
    if ((await customersWithEmail(db, email)).length > 0) {
      throw new RuleViolation(`This email is already on one of our customer accounts. Call us on ${PHONE} and we'll sort out your login.`);
    }
  } else {
    email = String(input.email ?? '').trim();
    if (!email.includes('@')) throw new RuleViolation('a valid email address is needed');
    if (!input.password || input.password.length < MIN_PASSWORD) {
      throw new RuleViolation(`choose a password of at least ${MIN_PASSWORD} characters`);
    }
    const user = await db.maybeOne(`SELECT 1 FROM users WHERE lower(email) = lower($1)`, [email]);
    if (user) throw new RuleViolation('There is already an Alka Vida login for this email. Sign in instead, or use Forgot password.');
    if ((await customersWithEmail(db, email)).length > 0) {
      throw new RuleViolation('This email is already on one of our customer accounts, so you don\'t need a new one. Sign in with "Continue with Google", or use "Forgot password?" on the sign-in page and we\'ll email you a link to set your password.');
    }
  }

  // Both kinds give a person's name: for a business it is who we speak to.
  const firstName = String(input.firstName ?? '').trim();
  const lastName = String(input.lastName ?? '').trim();
  if (!firstName) throw new RuleViolation('a first name is needed');
  if (!lastName) throw new RuleViolation('a last name is needed');
  const person = `${firstName} ${lastName}`;
  const a = checkApplicant({
    accountType: input.accountType, businessName: input.businessName,
    contactPerson: input.accountType === 'Corporate' ? person : null,
    firstName, lastName, email, phone: input.phone,
    addressLine1: input.addressLine1, addressLine2: input.addressLine2, city: input.city, parish: input.parish,
  });
  const pin = publicPin(input);

  const zoneName = String(input.zone ?? '').trim();
  const zone = zoneName
    ? await db.maybeOne<{ name: string; run_days: string[] | null }>(
      `SELECT name, run_days FROM delivery_zones WHERE name = $1 AND retired_at IS NULL`, [zoneName])
    : null;
  if (zoneName && !zone) throw new RuleViolation('choose your delivery area from the list');
  const days = zone?.run_days ?? [];

  const tier = await db.maybeOne<{ id: string }>(
    `SELECT id FROM price_tiers WHERE lower(name) = lower($1)`, [a.accountType === 'Corporate' ? 'Corporate' : 'Retail']);

  const key = phoneKey(a.phone);
  const phoneMatches = key.length === 7
    ? await db.query<{ id: string; account_type: string }>(
      `SELECT id, account_type FROM customers WHERE active AND NOT is_walk_in
         AND right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 7) = $1`, [key])
    : [];
  const samePhone = phoneMatches.map((r) => r.id);
  // Same kind only (2 Dec 2026): a home sign-up whose phone is on a company
  // account is most likely its contact person opening their own account, so
  // it is made (and flagged), not sent to the company's email.
  const sameKind = phoneMatches.filter((r) => r.account_type === a.accountType).map((r) => r.id);

  // A business with the same name as one on file (4 Dec 2026: Cindy Maresh
  // signed up as "AtPoint" while "Atpoint" is a customer, with Chad Mullings
  // as contact): most likely a colleague. Flagged for the office, who can add
  // them to the existing account; never linked automatically.
  const sameName = a.accountType === 'Corporate'
    ? (await db.query<{ id: string; name: string }>(
      `SELECT id, name FROM customers WHERE active AND NOT is_walk_in AND account_type = 'Corporate'`))
      .filter((r) => sameBusiness(r.name, a.name)).map((r) => r.id)
    : [];
  const flagged = [...new Set([...samePhone, ...sameName])];

  const passwordHash = method === 'Email' ? await hashPassword(String(input.password)) : UNUSABLE_PASSWORD;

  // Already a customer under another email (2 Dec 2026: Sharon Beckford,
  // Atai Tenn and Yanik Redway were invited at Yahoo and signed up again with
  // Gmail). One existing customer with this phone and an email on file: no
  // second account. A link goes to that email; opening it puts this login on
  // their account. Not linked on the phone alone, since anyone can type a
  // phone number. "This isn't me" (notExisting) opens a new account, flagged
  // for the office as before.
  if (samePhone.length === 1 && sameKind.length === 1 && !input.notExisting && mailConfigured()) {
    const sent = await sendLinkRequest(db, sameKind[0], {
      email, name: person, googleSub: google?.sub ?? null,
      passwordHash: method === 'Email' ? passwordHash : null,
    });
    if (sent) return { linkSent: true, sentTo: sent };
  }

  const created = await db.tx(async (t) => {
    const u = await t.one<{ id: string }>(
      `INSERT INTO users (email, name, password_hash, role, google_sub, email_confirmed_at)
       VALUES ($1,$2,$3,'customer',$4,$5) RETURNING id`,
      [email, person, passwordHash, google?.sub ?? null, google ? new Date().toISOString() : null]);
    const c = await t.one<{ id: string }>(
      `INSERT INTO customers
         (name, phone, email, delivery_address, address_line1, address_line2, city, parish,
          contact_person, account_type, price_tier_id, delivery_zone, delivery_days, default_delivery_day,
          payment_terms, invoice_cycle, user_id,
          lat, lng, location_accuracy_m, location_source, location_set_at, location_set_by,
          signed_up_at, signup_method, possible_duplicates)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'Cash on delivery','PerDelivery',$15,
               $16,$17,$18,$19,$20,$21, now(), $22, $23::uuid[])
       RETURNING id`,
      [a.name, a.phone, email, composeAddress(a.address), a.address.addressLine1, a.address.addressLine2,
       a.address.city, a.address.parish, a.accountType === 'Corporate' ? person : null, a.accountType,
       tier?.id ?? null, zone?.name ?? null, days, days[0] ?? null, u.id,
       pin?.lat ?? null, pin?.lng ?? null, pin?.accuracyM ?? null,
       pin ? 'Customer' : null, pin ? new Date().toISOString() : null, pin ? person : null,
       method, flagged]);
    await audit(t, { id: u.id, name: person, role: 'customer' }, 'create', 'Customer', c.id, a.name,
      { signedUp: method, accountType: a.accountType, zone: zone?.name ?? null, possibleDuplicates: flagged.length });
    return { userId: u.id, customerId: c.id };
  });

  const confirmSent = method === 'Email' ? await sendConfirmEmail(db, created.userId, created.customerId, email, firstName) : false;
  return { ...(await sessionFor(db, created.userId, !!input.remember)), customerId: created.customerId, existing: false, confirmSent };
}

/* ------------------------------------------------------------------ */
/* Confirming the email of an email-and-password sign-up               */
/* ------------------------------------------------------------------ */

/**
 * Only while Settings › Emails & ordering has it switched on: off during the
 * live internal testing, when no automatic email goes to a customer
 * (29 Oct 2026), and on once customers are told about accounts. The account
 * works whether or not they ever click it.
 */
async function sendConfirmEmail(db: Db, userId: string, customerId: string, to: string, firstName: string): Promise<boolean> {
  if ((await getSetting(db, 'signup_confirm_emails', 'false')) !== 'true' || !mailConfigured()) return false;
  const token = randomBytes(32).toString('base64url');
  await db.query(`UPDATE users SET email_confirm_hash = $2 WHERE id = $1`, [userId, hashToken(token)]);
  const link = `${siteUrl()}/#/confirm-email?token=${token}`;
  try {
    const mail = await customerEmail(db, customerId, null, {
      preheader: 'Confirm your email for Alka Vida',
      heading: 'Confirm your email',
      greeting: `Good day ${firstName},`,
      intro: 'Welcome to Alka Vida. Your account is ready. Please confirm this is your email address, so your receipts and invoices reach you.',
      button: { label: 'Confirm my email', url: link },
      outro: `If the button does not work, copy this into your browser:\n${link}`,
    });
    await sendMail({ to, subject: 'Confirm your email for Alka Vida', text: mail.text, html: mail.html });
    await db.query(
      `INSERT INTO auto_emails (kind, customer_id, sent_to, period_key, detail, ok)
       VALUES ('ConfirmEmail',$1,$2,NULL,'sign-up',true)`, [customerId, to]);
    return true;
  } catch (err) {
    await db.query(
      `INSERT INTO auto_emails (kind, customer_id, sent_to, period_key, detail, ok)
       VALUES ('ConfirmEmail',$1,$2,NULL,$3,false)`, [customerId, to, err instanceof Error ? err.message : 'failed'],
    ).catch(() => {});
    return false;
  }
}

/** The link in that email. True once confirmed; false for a link that is not (or no longer) valid. */
export async function confirmEmail(db: Db, token: string): Promise<boolean> {
  if (!token) return false;
  const r = await db.query<{ id: string }>(
    `UPDATE users SET email_confirmed_at = now(), email_confirm_hash = NULL
     WHERE email_confirm_hash = $1 RETURNING id`, [hashToken(token)]);
  return r.length > 0;
}

/* ------------------------------------------------------------------ */
/* The office: new customers to look at                                */
/* ------------------------------------------------------------------ */

export async function listSignups(db: Db, actor: Actor) {
  requireRole(actor, 'admin', 'user');
  return db.query<{
    id: string; name: string; account_type: string; contact_person: string | null; email: string | null;
    phone: string | null; delivery_address: string | null; delivery_zone: string | null; delivery_days: string[];
    tier_name: string | null; signup_method: string; signed_up_at: string; email_confirmed: boolean;
    lat: number | null; lng: number | null;
    duplicates: Array<{ id: string; name: string; phone: string | null; account_type: string; same_phone: boolean }> | null;
  }>(
    `SELECT c.id, c.name, c.account_type, c.contact_person, c.email, c.phone, c.delivery_address,
            c.delivery_zone, c.delivery_days, t.name AS tier_name, c.signup_method, c.signed_up_at,
            (u.email_confirmed_at IS NOT NULL) AS email_confirmed, c.lat, c.lng,
            (SELECT json_agg(json_build_object('id', d.id, 'name', d.name, 'phone', d.phone, 'account_type', d.account_type,
                    'same_phone', length(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g')) >= 7
                      AND right(regexp_replace(coalesce(d.phone, ''), '[^0-9]', '', 'g'), 7)
                        = right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 7)))
               FROM customers d WHERE d.id = ANY(c.possible_duplicates)) AS duplicates
     FROM customers c
     LEFT JOIN price_tiers t ON t.id = c.price_tier_id
     LEFT JOIN users u ON u.id = c.user_id
     WHERE c.signed_up_at IS NOT NULL AND c.signup_reviewed_at IS NULL AND c.active
     ORDER BY c.signed_up_at`);
}

export async function markSignupReviewed(db: Db, actor: Actor, customerId: string): Promise<void> {
  requireRole(actor, 'admin', 'user');
  await db.tx(async (t) => {
    // "Not sure" of their zone (25 Nov 2026): set it first, so they are not
    // marked looked at and then forgotten with no round.
    const z = await t.maybeOne<{ delivery_zone: string | null }>(
      `SELECT delivery_zone FROM customers WHERE id = $1`, [customerId]);
    if (z && !z.delivery_zone) throw new RuleViolation('set their delivery zone first');
    const c = await t.maybeOne<{ name: string }>(
      `UPDATE customers SET signup_reviewed_at = now(), signup_reviewed_by = $2
       WHERE id = $1 AND signed_up_at IS NOT NULL AND signup_reviewed_at IS NULL RETURNING name`, [customerId, actor.id]);
    if (!c) throw new RuleViolation('this new customer has already been looked at');
    await audit(t, actor, 'update', 'Customer', customerId, c.name, { newSignupLookedAt: true });
  });
}

/* ------------------------------------------------------------------ */
/* Putting a new login on an existing customer (2 Dec 2026)            */
/* ------------------------------------------------------------------ */

const LINK_DAYS = 3;

/** sh****1@yahoo.com: enough for them to know which address, not enough to give it away. */
export function maskEmail(email: string): string {
  const [user, domain] = email.trim().split('@');
  if (!domain) return '***';
  const shown = user.length <= 3 ? user.slice(0, 1) : user.slice(0, 2);
  const last = user.length > 3 ? user.slice(-1) : '';
  return `${shown}${'*'.repeat(Math.max(3, user.length - shown.length - last.length))}${last}@${domain}`;
}

/**
 * A customer's login is replaced by another: the old one is switched off and
 * its address freed (kept in the name, so the audit log still reads), so the
 * customer has one way in - the one they are using now.
 */
export async function retireLogin(t: Queryable, userId: string): Promise<void> {
  await t.query(
    `UPDATE users SET active = false, google_sub = NULL,
            email = email || ' (replaced ' || to_char(now() AT TIME ZONE 'America/Jamaica', 'YYYY-MM-DD') || ' ' || left(id::text, 8) || ')'
     WHERE id = $1 AND role = 'customer'`, [userId]);
}

/**
 * Their second email is kept too (Everton, 2 Dec 2026): saved as a copy
 * address on the account, so invoices, statements and the automatic emails
 * reach both. Not added when it is already the main email or a copy.
 * Returns true when it was added.
 */
export async function keepSecondEmail(t: Queryable, customerId: string, email: string | null): Promise<boolean> {
  const add = (email ?? '').trim();
  if (!add.includes('@') || /@example\.com$/i.test(add)) return false;
  const c = await t.maybeOne<{ email: string | null; cc_emails: string | null }>(
    `SELECT email, cc_emails FROM customers WHERE id = $1`, [customerId]);
  if (!c) return false;
  const have = [c.email ?? '', ...(c.cc_emails ?? '').split(/[,;]/)].map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (have.includes(add.toLowerCase())) return false;
  const list = [...(c.cc_emails ?? '').split(/[,;]/).map((x) => x.trim()).filter(Boolean), add];
  await t.query(`UPDATE customers SET cc_emails = $2 WHERE id = $1`, [customerId, list.join(', ')]);
  return true;
}

/**
 * Emails a "use this login for your account" link to the customer's email on
 * file. Returns the masked address it went to, or null when there is no
 * email to send it to (or it could not be sent): the caller then carries on.
 */
async function sendLinkRequest(
  db: Db, customerId: string,
  login: { email: string; name: string; googleSub: string | null; passwordHash: string | null },
): Promise<string | null> {
  const c = await db.maybeOne<{ name: string; email: string | null; contact_person: string | null; account_type: string }>(
    `SELECT name, email, contact_person, account_type FROM customers WHERE id = $1 AND active AND NOT is_walk_in`, [customerId]);
  const to = (c?.email ?? '').trim();
  // Blank, "No Email", or the upload's placeholder example@example.com: nobody to ask.
  if (!c || !to.includes('@') || /@example\.com$/i.test(to)) return null;
  if (to.toLowerCase() === login.email.toLowerCase()) return null;
  // Three a day at most, so nobody can flood a customer's inbox with these.
  const recent = await db.one<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM account_link_requests
     WHERE customer_id = $1 AND created_at > now() - interval '1 day'`, [customerId]);
  if (recent.n >= 3) {
    throw new RuleViolation(`You already have an account with us, and we've emailed a link to ${maskEmail(to)}. Please open it, or call us on ${PHONE}.`);
  }
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO account_link_requests (token_hash, customer_id, email, name, google_sub, password_hash, sent_to, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(days => $8))`,
    [hashToken(token), customerId, login.email, login.name, login.googleSub, login.passwordHash, to, LINK_DAYS]);
  const link = `${siteUrl()}/#/link-account?token=${token}`;
  const how = login.googleSub ? `your Google account ${login.email}` : `${login.email} and the password you chose`;
  const first = login.name.split(' ')[0];
  try {
    const mail = await customerEmail(db, customerId, null, {
      preheader: 'Sign in to your Alka Vida account',
      heading: 'You already have an account with us',
      greeting: `Good day ${first},`,
      intro: `Someone - we hope you - just tried to open a new Alka Vida account with this customer's phone number. `
        + `You already have an account, with your orders, invoices and bottles on it. `
        + `Tap below to sign in to it with ${how} from now on.\n\n`
        + `If this wasn't you, ignore this email: nothing changes. The link works for ${LINK_DAYS} days.`,
      button: { label: 'Yes, use it for my account', url: link },
      outro: `If the button does not work, copy this into your browser:\n${link}`,
    });
    await sendMail({ to, subject: 'Sign in to your Alka Vida account', text: mail.text, html: mail.html });
  } catch {
    await db.query(`DELETE FROM account_link_requests WHERE token_hash = $1`, [hashToken(token)]);
    return null;
  }
  await audit(db, { id: null as unknown as string, name: login.name, role: 'customer' }, 'update', 'Customer', customerId, c.name,
    { linkEmailed: maskEmail(to), newLogin: login.email, via: login.googleSub ? 'Google' : 'Email' });
  return maskEmail(to);
}

/**
 * The link in that email: the login they signed up with becomes their
 * account's login, and they are signed in. Null for a link that is not (or no
 * longer) valid.
 */
export async function acceptLinkRequest(db: Db, token: string, remember = false): Promise<(SessionOut & { customerName: string }) | null> {
  if (!token) return null;
  const done = await db.tx(async (t) => {
    const r = await t.maybeOne<{
      id: string; customer_id: string; email: string; name: string; google_sub: string | null; password_hash: string | null;
    }>(
      `SELECT id, customer_id, email, name, google_sub, password_hash FROM account_link_requests
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE`, [hashToken(token)]);
    if (!r) return null;
    const c = await t.maybeOne<{ name: string; user_id: string | null }>(
      `SELECT name, user_id FROM customers WHERE id = $1 AND active FOR UPDATE`, [r.customer_id]);
    if (!c) throw new RuleViolation(`That account has changed since the link was sent. Call us on ${PHONE}.`);
    await t.query(`UPDATE account_link_requests SET used_at = now() WHERE id = $1`, [r.id]);

    const same = await t.maybeOne<{ id: string; active: boolean; on: string | null }>(
      `SELECT u.id, u.active, (SELECT id FROM customers WHERE user_id = u.id LIMIT 1) AS on
       FROM users u WHERE lower(u.email) = lower($1)
          OR ($2::text IS NOT NULL AND u.google_sub = $2) LIMIT 1`, [r.email, r.google_sub]);
    let userId: string;
    if (same) {
      // Their new login was made in the meantime (e.g. "This isn't me").
      if (!same.active || (same.on && same.on !== r.customer_id)) {
        throw new RuleViolation(`That email already signs in to another account. Call us on ${PHONE} and we'll sort it out.`);
      }
      userId = same.id;
    } else {
      userId = (await t.one<{ id: string }>(
        `INSERT INTO users (email, name, password_hash, role, google_sub, email_confirmed_at)
         VALUES ($1,$2,$3,'customer',$4,$5) RETURNING id`,
        [r.email, r.name, r.password_hash ?? UNUSABLE_PASSWORD, r.google_sub,
         r.google_sub ? new Date().toISOString() : null])).id;
    }
    if (c.user_id && c.user_id !== userId) {
      await t.query(`UPDATE customers SET user_id = NULL WHERE id = $1`, [r.customer_id]);
      await retireLogin(t, c.user_id);
    }
    await t.query(`UPDATE customers SET user_id = $2 WHERE id = $1`, [r.customer_id, userId]);
    const kept = await keepSecondEmail(t, r.customer_id, r.email);
    await audit(t, { id: userId, name: r.name, role: 'customer' }, 'update', 'Customer', r.customer_id, c.name,
      { login: `now ${r.email} (${r.google_sub ? 'Google' : 'email and password'}), from the link emailed to the address on file`,
        ...(kept ? { ccEmailAdded: r.email } : {}) });
    return { userId, customerName: c.name };
  });
  if (!done) return null;
  return { ...(await sessionFor(db, done.userId, remember)), customerName: done.customerName };
}

/**
 * Two business names that are most likely the same company: equal once case,
 * spaces, punctuation and endings such as "Ltd" or "Company" are set aside,
 * or one (5 letters or more) starts the other ("Rubis" / "Rubis Energy
 * Jamaica Ltd"). "AtPoint" and "Atpoint" match.
 */
export function sameBusiness(a: string, b: string): boolean {
  const norm = (x: string) => x.toLowerCase()
    .replace(/\b(limited|ltd|inc|incorporated|company|co|llc|plc)\b\.?/g, '')
    .replace(/[^a-z0-9]/g, '');
  const x = norm(a); const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 5 && long.startsWith(short);
}
