/**
 * Tomorrow's round: remind customers to order (Everton, 7 Oct 2026).
 *
 * The evening before a round, the office opens one list: every customer
 * whose delivery day it is - their own delivery days, or, when they have
 * none, the days their zone's round runs - and who has NOT already got an
 * order for that day (a standing order's occurrence counts as an order).
 * Each has a message typed for them ("Would you like your usual 3 cases of
 * 500ml?") and a WhatsApp button that opens a chat with them, message
 * filled in; the office presses send in WhatsApp and the row ticks itself
 * off. Customers without WhatsApp can be sent the same words by email.
 *
 * WhatsApp is one tap per customer by design: sending on its own needs
 * Meta's paid, pre-approved template messages, which Everton chose not to
 * use (1 Oct 2026). Email is sent by the system, respects the customer's
 * "Service announcements" tick, and carries an unsubscribe link.
 */

import type { Db, Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { audit, businessToday, getSetting, num, requireRole, siteUrl } from './core.ts';
import { RuleViolation, addDays, composeAddress } from '@alka/shared';
import { whatsappDigits, whatsappLink } from './messaging.ts';
import { mailConfigured, sendMail } from './documents.ts';
import { customerEmail, customerWants } from './emailkit.ts';

/** Longest reminder template (point 8): one WhatsApp message, readable on a phone. */
export const MAX_TEMPLATE = 500;

/**
 * Everton's wording (25 Nov 2026): the place(s) the truck is coming to and
 * the date rather than the zone, which many customers don't know; signed
 * with the sender's first name. Line breaks are kept.
 */
export const DEFAULT_TEMPLATE = [
  'Good day {name}, it\'s {staff} from Alka Vida.',
  '',
  'Our truck will be in your area {when}, delivering to {place}. {ask}',
  '',
  'Please reply here with your order, or order online: {link}',
  '',
  'If you\'ve already sent in your order, thank you! You\'re all set and we\'ll see you then.',
].join('\n');

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function weekdayOf(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}
function dayWords(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  return `${weekdayOf(iso)} ${d} ${MONTH[m - 1]}`;
}

/**
 * A delivery day typed or picked by the office (tester's findings, 10 Oct
 * 2026, point 1): an impossible or unreadable date is refused with a clear
 * message (400), never a 500 and never a silent switch to another day; a day
 * already gone is refused too. Blank means tomorrow.
 */
export function reminderDay(raw: unknown, opts: { allowPast?: boolean } = {}): string {
  const today = businessToday();
  const s = String(raw ?? '').trim();
  if (!s) return addDays(today, 1);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const ok = m && (() => {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  })();
  if (!ok) throw new RuleViolation(`"${s.slice(0, 20)}" is not a date we can use. Pick the day from the calendar.`);
  if (!opts.allowPast && s < today) throw new RuleViolation('that day has gone. Reminders are for today or a later day.');
  return s;
}

export interface ReminderRow {
  customerId: string;
  name: string;
  contactPerson: string | null;
  zone: string | null;
  /** The addresses due that day, as the message names them ("Head office, 12 Hope Road, Kingston 6"). */
  places: string[];
  /** A business with no contact person on file: the greeting has no name. */
  noGreetingName: boolean;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  /** "3 cases of 500ml, 2 x 5 Gallon" from their last order, or null. */
  usual: string | null;
  lastOrderOn: string | null;
  balanceCents: number;
  message: string;
  whatsappLink: string | null;
  /** Wants service emails and has an address. */
  canEmail: boolean;
  /** When canEmail is false, why: "No email address" / "Turned off service emails". */
  emailBlocked: string | null;
  /** Already reminded for this day, and how. */
  remindedBy: string[];
  remindedAt: string | null;
  /** First name of whoever sent the latest reminder. */
  remindedByName: string | null;
}

/**
 * "3 cases of 500ml, 2 x 5 Gallon": their last DELIVERED order, bottles
 * bought left out. Delivered only (tester's findings, point 3): an order
 * still to come is not their "last order", and its date is in the future.
 */
async function usualOrder(t: Queryable, customerId: string): Promise<{ text: string | null; on: string | null }> {
  const last = await t.maybeOne<{ id: string; on_day: string }>(
    `SELECT id, fulfilled_on::text AS on_day
     FROM customer_orders
     WHERE customer_id = $1 AND status IN ('Delivered','Partially Delivered') AND delivery_mode <> 'Counter'
       AND fulfilled_on IS NOT NULL AND fulfilled_on <= business_today()
     ORDER BY fulfilled_on DESC, created_at DESC LIMIT 1`, [customerId],
  );
  if (!last) return { text: null, on: null };
  const lines = await t.query<{ name: string; bpc: number; cases: number; loose: number }>(
    `SELECT p.name, p.bottles_per_case AS bpc, oli.cases, oli.loose_bottles AS loose
     FROM order_line_items oli JOIN products p ON p.id = oli.product_id
     WHERE oli.order_id = $1 AND NOT (p.is_bottle_charge OR p.is_charge) ORDER BY p.name`, [last.id],
  );
  const parts = lines
    .filter((l) => num(l.cases) > 0 || num(l.loose) > 0)
    .map((l) => {
      const name = l.name.replace(/^Alka Vida\s+/i, '');
      if (num(l.bpc) > 0) return `${num(l.cases)} case${num(l.cases) === 1 ? '' : 's'} of ${name}`;
      return `${num(l.loose)} x ${name}`;
    });
  return { text: parts.length ? parts.join(', ') : null, on: last.on_day };
}

/**
 * Fill the blanks. Spaces left doubled by an empty blank are tidied, but line
 * breaks stay (25 Nov 2026), at most one blank line in a row.
 */
export function fillTemplate(template: string, v: Record<string, string>): string {
  return template
    .replace(/\r\n?/g, '\n')
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? v[k] : m))
    .split('\n').map((l) => l.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.!?])/g, '$1').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** "A", "A and B", "A, B and C". */
export function joinPlaces(list: readonly string[]): string {
  if (list.length <= 1) return list[0] ?? 'your address';
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** "Head office, 12 Hope Road, Kingston 6"; just the address with no label; the label alone with no address. */
function placeWords(label: string | null, address: string | null): string {
  const l = label?.trim() || '';
  const a = address?.trim() || '';
  if (l && a) return `${l}, ${a}`;
  return l || a || 'your address';
}

const COURTESY = /^(mr|mrs|ms|miss|mstr)\.?$/i;
const STANDING = /^(dr|fr|rev|revd|pastor|pst|prof|sis|bro|deacon|deaconess|deconess)\.?$/i;

/**
 * How the reminder greets them (Everton, 26 Nov 2026): the first name, which
 * feels personal, not the full name or the company. "Andrea Fullwood/Will
 * Arcwelding" -> "Andrea"; "ALAN WILES" -> "Alan"; "Ms. Alicia Brown" ->
 * "Alicia". A title that IS the greeting stays with the surname: "Ms. Frasier",
 * "Dr. Kevin Harvey" -> "Dr. Harvey", "Fr. Clifton Harris" -> "Fr. Harris".
 */
export function greetingName(raw: string | null | undefined): string {
  const first = String(raw ?? '').split(/[\/&]|\band\b/i)[0].replace(/\([^)]*\)/g, ' ').trim();
  const words = first.split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  const tidy = (w: string) => (w === w.toUpperCase() && /[A-Z]{2}/.test(w)
    ? w.charAt(0) + w.slice(1).toLowerCase() : w);
  const t = words[0];
  if (STANDING.test(t) && words.length > 1) {
    const title = t.replace(/\.?$/, '.');
    return `${title.charAt(0).toUpperCase()}${title.slice(1).toLowerCase()} ${tidy(words[words.length - 1])}`;
  }
  if (COURTESY.test(t)) {
    if (words.length === 2) return `${t.replace(/\.?$/, '.')} ${tidy(words[1])}`;
    if (words.length > 2) return tidy(words[1]);
    return '';
  }
  return tidy(t);
}

/** Whoever sends the reminder signs it with their first name. */
function firstName(actor: Actor | null | undefined): string {
  const n = String(actor?.name ?? '').trim().split(/\s+/)[0];
  return n || 'the team';
}

/**
 * Who to remind for a delivery day (default: tomorrow), with their message.
 *
 * By address (25 Nov 2026). A customer's main address is due on their own
 * delivery days, or, with none set, the days their zone's round runs. An
 * extra delivery address is due on the days ticked on it. An address with an
 * order for that day is not asked about again. A customer with any address
 * still to ask about gets ONE message naming every such address.
 */
export async function remindersFor(db: Db, opts: { date?: string | null; actor?: Actor | null } = {}) {
  const today = businessToday();
  const date = reminderDay(opts.date);
  const wd = weekdayOf(date);
  // The page heading (point 2): Today / Tomorrow / Tue 13 Oct.
  const heading = date === today ? 'Today' : date === addDays(today, 1) ? 'Tomorrow' : dayWords(date);
  const template = (await getSetting(db, 'reminder_template', DEFAULT_TEMPLATE)).trim() || DEFAULT_TEMPLATE;
  const when = date === addDays(today, 1) ? `tomorrow, ${dayWords(date)}`
    : date === today ? `today, ${dayWords(date)}` : `on ${dayWords(date)}`;

  const customers = await db.query<{
    id: string; name: string; contact_person: string | null; delivery_zone: string | null; account_type: string;
    phone: string | null; whatsapp: string | null; email: string | null; service_emails: boolean;
    balance_cents: number; address_label: string | null; delivery_address: string | null;
    main_due: boolean; main_ordered: boolean;
  }>(
    `SELECT c.id, c.name, c.contact_person, c.account_type, c.delivery_zone, c.phone, c.whatsapp, c.email,
            c.service_emails, COALESCE(b.balance_cents, 0)::bigint AS balance_cents,
            c.address_label, c.delivery_address,
            -- Their own delivery days, or (none set) the days their zone's round runs.
            (CASE WHEN cardinality(c.delivery_days) > 0 THEN $2 = ANY(c.delivery_days)
                  ELSE $2 = ANY(COALESCE(z.run_days, '{}')) END) AS main_due,
            EXISTS (
              SELECT 1 FROM customer_orders o
              WHERE o.customer_id = c.id AND o.status <> 'Cancelled' AND o.delivery_mode <> 'Counter'
                AND o.requested_delivery_date = $1::date
                AND (o.address_id IS NULL OR NOT EXISTS (
                  SELECT 1 FROM customer_addresses x WHERE x.id = o.address_id AND x.is_delivery
                    AND $2 = ANY(x.delivery_days)))) AS main_ordered
     FROM customers c
     LEFT JOIN delivery_zones z ON z.name = c.delivery_zone
     LEFT JOIN customer_balances b ON b.customer_id = c.id
     WHERE c.active AND NOT c.is_walk_in
     ORDER BY c.delivery_zone NULLS LAST, c.route_sequence, c.name`,
    [date, wd],
  );

  // Extra delivery addresses due that day with no order going there yet.
  const extras = await db.query<{
    customer_id: string; label: string; address_line1: string | null; address_line2: string | null;
    city: string | null; parish: string | null;
  }>(
    `SELECT ca.customer_id, ca.label, ca.address_line1, ca.address_line2, ca.city, ca.parish
     FROM customer_addresses ca
     WHERE ca.active AND ca.is_delivery AND $2 = ANY(ca.delivery_days)
       AND NOT EXISTS (
         SELECT 1 FROM customer_orders o
         WHERE o.address_id = ca.id AND o.status <> 'Cancelled' AND o.delivery_mode <> 'Counter'
           AND o.requested_delivery_date = $1::date)
     ORDER BY ca.route_sequence, ca.label`,
    [date, wd],
  );
  const extrasOf = new Map<string, string[]>();
  for (const a of extras) {
    const line = composeAddress({ addressLine1: a.address_line1, addressLine2: a.address_line2, city: a.city, parish: a.parish });
    const list = extrasOf.get(a.customer_id) ?? [];
    list.push(placeWords(a.label, line));
    extrasOf.set(a.customer_id, list);
  }

  const sent = await db.query<{ customer_id: string; channel: string; sent_at: string; sent_by_name: string | null }>(
    `SELECT customer_id, channel, sent_at, sent_by_name FROM order_reminders WHERE for_date = $1::date AND ok
     ORDER BY sent_at`, [date],
  );

  const staff = firstName(opts.actor);
  const rows: ReminderRow[] = [];
  for (const c of customers) {
    const places: string[] = [];
    if (c.main_due && !c.main_ordered) places.push(placeWords(c.address_label, c.delivery_address));
    places.push(...(extrasOf.get(c.id) ?? []));
    if (places.length === 0) continue;
    const usual = await usualOrder(db, c.id);
    const message = fillTemplate(template, {
      // First name of the contact person; an individual with none, their own
      // first name; a business with none, no name at all ("Good day, it's …").
      name: greetingName(c.contact_person) || (c.account_type === 'Individual' ? greetingName(c.name) : ''),
      fullname: c.contact_person?.trim() || c.name,
      business: c.name,
      zone: c.delivery_zone ?? 'your area',
      when,
      day: dayWords(date),
      place: joinPlaces(places),
      staff,
      ask: usual.text ? `Would you like your usual ${usual.text}?` : 'Would you like us to bring you some water?',
      usual: usual.text ?? 'order',
      link: `${siteUrl()}/#/portal/order`,
    });
    const mine = sent.filter((s) => s.customer_id === c.id);
    const wa = c.whatsapp?.trim() || c.phone;
    rows.push({
      customerId: c.id,
      name: c.name,
      contactPerson: c.contact_person,
      noGreetingName: !greetingName(c.contact_person) && c.account_type !== 'Individual',
      zone: c.delivery_zone,
      places,
      phone: c.phone,
      whatsapp: whatsappDigits(wa),
      email: c.email?.trim() || null,
      usual: usual.text,
      lastOrderOn: usual.on,
      balanceCents: num(c.balance_cents),
      message,
      whatsappLink: whatsappLink(wa, message),
      canEmail: !!c.email?.trim() && c.service_emails !== false,
      emailBlocked: !c.email?.trim() ? 'No email address' : c.service_emails === false ? 'Turned off service emails' : null,
      remindedBy: [...new Set(mine.map((s) => s.channel))],
      remindedAt: mine.at(-1)?.sent_at ? new Date(mine.at(-1)!.sent_at).toISOString() : null,
      // First name of whoever sent the latest one: "2:14 pm by Shanice" (30 Nov 2026).
      remindedByName: String(mine.at(-1)?.sent_by_name ?? '').trim().split(/\s+/)[0] || null,
    });
  }
  return { date, today, weekday: wd, when, heading, template, maxTemplate: MAX_TEMPLATE, mailConfigured: mailConfigured(), rows };
}

/** The office pressed "Send on WhatsApp" for this customer: tick them off. */
export async function markReminded(
  db: Db, actor: Actor, customerId: string, date: string, channel: 'WhatsApp' | 'Email' = 'WhatsApp',
): Promise<void> {
  requireRole(actor, 'admin', 'user');
  if (!String(date ?? '').trim()) throw new RuleViolation('which delivery day was this about?');
  const day = reminderDay(date);
  // A double tap sends one tick, not two.
  const recent = await db.maybeOne(
    `SELECT 1 FROM order_reminders WHERE customer_id = $1 AND for_date = $2::date AND channel = $3
       AND sent_at > now() - interval '30 seconds'`, [customerId, day, channel],
  );
  if (recent) return;
  await db.query(
    `INSERT INTO order_reminders (customer_id, for_date, channel, sent_by, sent_by_name)
     VALUES ($1,$2::date,$3,$4,$5)`, [customerId, day, channel, actor.id, actor.name],
  );
}

/** Undo a tick (pressed by mistake, or the message was never sent). */
export async function unmarkReminded(db: Db, actor: Actor, customerId: string, date: string): Promise<void> {
  requireRole(actor, 'admin', 'user');
  await db.query(
    `DELETE FROM order_reminders WHERE customer_id = $1 AND for_date = $2::date AND channel = 'WhatsApp'`,
    [customerId, reminderDay(date, { allowPast: true })],
  );
}

/**
 * Email the reminder to the chosen customers (those who want service
 * announcements and have an address). Each email is logged, sent or not.
 */
export async function emailReminders(
  db: Db, actor: Actor, date: string, customerIds: readonly string[],
): Promise<{ sent: number; skipped: number; failed: Array<{ name: string; reason: string }> }> {
  requireRole(actor, 'admin', 'user');
  if (!mailConfigured()) throw new RuleViolation('email is not set up, so reminders can only go by WhatsApp');
  if (!String(date ?? '').trim()) throw new RuleViolation('which delivery day are these reminders for?');
  const list = await remindersFor(db, { date, actor });
  const out = { sent: 0, skipped: 0, failed: [] as Array<{ name: string; reason: string }> };
  for (const r of list.rows.filter((x) => customerIds.includes(x.customerId))) {
    if (!r.email || !(await customerWants(db, r.customerId, 'service'))) { out.skipped += 1; continue; }
    try {
      const mail = await customerEmail(db, r.customerId, 'service', {
        preheader: `Our truck will be in your area ${list.when}`,
        heading: `Delivering to you ${list.when}`,
        // The online-order link is the button; the words stay as the office set them.
        intro: r.message.replace(/[ \t]*(?:Please reply here[^\n]*?|Reply here)[^\n]*order online:\s*\S+/i, '').replace(/\n{3,}/g, '\n\n').trim(),
        button: { label: 'Order now', url: `${siteUrl()}/#/portal/order` },
        outro: 'Or simply reply to this email with what you would like.',
      });
      await sendMail({
        to: r.email, subject: `Alka Vida: delivering to you ${list.when}`,
        text: mail.text, html: mail.html, headers: mail.headers,
      });
      await db.query(
        `INSERT INTO order_reminders (customer_id, for_date, channel, sent_by, sent_by_name)
         VALUES ($1,$2::date,'Email',$3,$4)`, [r.customerId, list.date, actor.id, actor.name],
      );
      out.sent += 1;
    } catch (err) {
      await db.query(
        `INSERT INTO order_reminders (customer_id, for_date, channel, sent_by, sent_by_name, ok, detail)
         VALUES ($1,$2::date,'Email',$3,$4,false,$5)`,
        [r.customerId, list.date, actor.id, actor.name, (err as Error).message.slice(0, 300)],
      );
      out.failed.push({ name: r.name, reason: (err as Error).message });
    }
  }
  await audit(db, actor, 'update', 'OrderReminders', null, list.date, { emailed: out.sent, skipped: out.skipped });
  return out;
}

export async function setReminderTemplate(db: Db, actor: Actor, template: string): Promise<string> {
  requireRole(actor, 'admin', 'user');
  const t = String(template ?? '').trim() || DEFAULT_TEMPLATE;
  if (t.length > MAX_TEMPLATE) throw new RuleViolation(`keep the message to ${MAX_TEMPLATE} characters or fewer`);
  await db.query(
    `INSERT INTO system_settings (key, value) VALUES ('reminder_template', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [t],
  );
  return t;
}

/* ------------------------------------------------------------------ */
/* Reminders history (Everton, 30 Nov 2026)                            */
/* ------------------------------------------------------------------ */

/** One reminder that went out (or an email that failed). */
export interface HistorySend {
  channel: 'WhatsApp' | 'Email';
  /** When "Send on WhatsApp" was pressed, or the email went to the mail service. */
  at: string;
  /** Who sent it, as their login was named then. */
  by: string | null;
  byId: string | null;
  ok: boolean;
  /** Why an email failed. */
  detail: string | null;
}

/**
 * - OrderedAfter: reminded, then an order came in for that day.
 * - AlreadyOrdered: an order was in before the reminder went.
 * - NoOrder: reminded, no order for that day.
 * - NoReminderNeeded: not reminded, but they ordered anyway.
 * - NotReminded: due that day, never reminded, no order. The gap to look at.
 * - NotYet: as NotReminded, for a day still to come.
 */
export type HistoryOutcome = 'OrderedAfter' | 'AlreadyOrdered' | 'NoOrder' | 'NoReminderNeeded' | 'NotReminded' | 'NotYet';

export interface HistoryRow {
  customerId: string;
  name: string;
  zone: string | null;
  /** The delivery day the reminder was about. */
  forDate: string;
  /** Due that day by the customer's delivery days as they are set now. */
  due: boolean;
  sends: HistorySend[];
  order: { id: string; number: string; placedAt: string; status: string } | null;
  outcome: HistoryOutcome;
}

/** The longest stretch one history page covers. */
export const MAX_HISTORY_DAYS = 92;

/**
 * Who was reminded to order, when, by whom and how, for a delivery day or a
 * stretch of days (Everton, 30 Nov 2026): every customer due each day (their
 * own delivery days or their zone's, or an extra address's days), plus anyone
 * reminded that day, with every reminder sent and whether an order came in.
 *
 * "Due" uses the delivery days as they are set now; the app keeps no history
 * of them. With `customerId`, only that customer.
 */
export async function reminderHistory(
  db: Db, actor: Actor,
  opts: { from?: string | null; to?: string | null; customerId?: string | null } = {},
): Promise<{ from: string; to: string; today: string; rows: HistoryRow[]; senders: Array<{ id: string | null; name: string }> }> {
  requireRole(actor, 'admin', 'user');
  const today = businessToday();
  const from = reminderDay(opts.from || today, { allowPast: true });
  const to = reminderDay(opts.to || from, { allowPast: true });
  if (to < from) throw new RuleViolation('the "to" day is before the "from" day.');
  const span = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;
  if (span > MAX_HISTORY_DAYS) throw new RuleViolation(`pick ${MAX_HISTORY_DAYS} days or fewer at a time.`);
  const customerId = opts.customerId?.trim() || null;
  if (customerId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(customerId)) {
    throw new RuleViolation('that customer could not be found.');
  }

  const due = await db.query<{ customer_id: string; day: string }>(
    `WITH days AS (
       SELECT d::date AS day, to_char(d, 'Dy') AS wd FROM generate_series($1::date, $2::date, interval '1 day') d)
     SELECT c.id AS customer_id, days.day::text AS day
     FROM days
     JOIN customers c ON c.active AND NOT c.is_walk_in
       AND (c.created_at AT TIME ZONE 'America/Jamaica')::date <= days.day
       AND ($3::uuid IS NULL OR c.id = $3::uuid)
     LEFT JOIN delivery_zones z ON z.name = c.delivery_zone
     WHERE (CASE WHEN cardinality(c.delivery_days) > 0 THEN days.wd = ANY(c.delivery_days)
                 ELSE days.wd = ANY(COALESCE(z.run_days, '{}')) END)
        OR EXISTS (SELECT 1 FROM customer_addresses ca
                   WHERE ca.customer_id = c.id AND ca.active AND ca.is_delivery AND days.wd = ANY(ca.delivery_days))`,
    [from, to, customerId],
  );

  const sends = await db.query<{
    customer_id: string; day: string; channel: 'WhatsApp' | 'Email'; sent_at: string;
    sent_by: string | null; sent_by_name: string | null; ok: boolean; detail: string | null;
  }>(
    `SELECT customer_id, for_date::text AS day, channel, sent_at, sent_by, sent_by_name, ok, detail
     FROM order_reminders
     WHERE for_date BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR customer_id = $3::uuid)
     ORDER BY sent_at`,
    [from, to, customerId],
  );

  const orders = await db.query<{ customer_id: string; day: string; id: string; order_number: string; created_at: string; status: string }>(
    `SELECT DISTINCT ON (customer_id, requested_delivery_date)
            customer_id, requested_delivery_date::text AS day, id, order_number, created_at, status
     FROM customer_orders
     WHERE requested_delivery_date BETWEEN $1::date AND $2::date
       AND status <> 'Cancelled' AND delivery_mode <> 'Counter'
       AND ($3::uuid IS NULL OR customer_id = $3::uuid)
     ORDER BY customer_id, requested_delivery_date, created_at`,
    [from, to, customerId],
  );

  const key = (c: string, d: string) => `${c}|${d}`;
  const rowsByKey = new Map<string, { customerId: string; day: string; due: boolean; sends: HistorySend[] }>();
  const touch = (c: string, d: string) => {
    const k = key(c, d);
    let r = rowsByKey.get(k);
    if (!r) { r = { customerId: c, day: d, due: false, sends: [] }; rowsByKey.set(k, r); }
    return r;
  };
  for (const d of due) touch(d.customer_id, d.day).due = true;
  for (const s of sends) {
    touch(s.customer_id, s.day).sends.push({
      channel: s.channel, at: new Date(s.sent_at).toISOString(), by: s.sent_by_name, byId: s.sent_by, ok: s.ok, detail: s.detail,
    });
  }
  const orderOf = new Map(orders.map((o) => [key(o.customer_id, o.day), o]));

  const ids = [...new Set([...rowsByKey.values()].map((r) => r.customerId))];
  const names = ids.length === 0 ? [] : await db.query<{ id: string; name: string; delivery_zone: string | null }>(
    `SELECT id, name, delivery_zone FROM customers WHERE id = ANY($1::uuid[])`, [ids],
  );
  const nameOf = new Map(names.map((n) => [n.id, n]));

  const rows: HistoryRow[] = [];
  for (const r of rowsByKey.values()) {
    const o = orderOf.get(key(r.customerId, r.day));
    const order = o ? { id: o.id, number: o.order_number, placedAt: new Date(o.created_at).toISOString(), status: o.status } : null;
    const firstOk = r.sends.find((s) => s.ok);
    let outcome: HistoryOutcome;
    if (firstOk) outcome = !order ? 'NoOrder' : order.placedAt > firstOk.at ? 'OrderedAfter' : 'AlreadyOrdered';
    else outcome = order ? 'NoReminderNeeded' : r.day > today ? 'NotYet' : 'NotReminded';
    const c = nameOf.get(r.customerId);
    rows.push({
      customerId: r.customerId, name: c?.name ?? '(customer removed)', zone: c?.delivery_zone ?? null,
      forDate: r.day, due: r.due, sends: r.sends, order, outcome,
    });
  }
  rows.sort((a, b) => (a.forDate === b.forDate ? a.name.localeCompare(b.name) : b.forDate.localeCompare(a.forDate)));

  const senders = new Map<string, { id: string | null; name: string }>();
  for (const s of sends) if (s.sent_by_name) senders.set(s.sent_by ?? s.sent_by_name, { id: s.sent_by, name: s.sent_by_name });
  return { from, to, today, rows, senders: [...senders.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}
