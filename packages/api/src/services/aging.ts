/**
 * Aged receivables, as at any day (Everton, 10 Dec 2026).
 *
 * His choices:
 *  - a payment counts on its DATE PAID (cash a driver collects counts on the
 *    day of the delivery, the same rule as the Payments report);
 *  - QuickBooks columns: Current (not yet due), 1-30, 31-60, 61-90 and
 *    91 and over, each invoice aged by days past its OWN due date;
 *  - on screen, Excel and PDF.
 *
 * What was owed on a day is rebuilt from dated records:
 *  - invoices and credit notes dated on or before it;
 *  - an invoice voided AFTER that day still counts on it. QuickBooks opening
 *    balances that were replaced by a reconciled list (30 Nov 2026) never
 *    count: his ruling is that the reconciled list IS the opening balance;
 *  - payments dated on or before it, against the invoice they are on now
 *    (as QuickBooks does); a reversal counts on the day it was made;
 *  - credit notes applied to an invoice on or before it.
 * Net owed per customer is exact for the day; which invoice a payment sits
 * against is as it is now, so a payment moved off a voided invoice shows as
 * credit on the account.
 *
 * Today (or a later day) is the live position: exactly what the accounts
 * show, nothing filtered by date.
 *
 * The app's records start when the QuickBooks balances were brought in
 * (go-live, 25 Oct 2026): an earlier day is refused and belongs to QuickBooks.
 */

import type { Queryable } from '../db/index.ts';
import { RuleViolation } from '@alka/shared';
import { num } from './core.ts';

export type AgeBucket = 'current' | 'd30' | 'd60' | 'd90' | 'd91';
export const AGE_WORDS: Record<AgeBucket, string> = {
  current: 'Current', d30: '1–30', d60: '31–60', d90: '61–90', d91: '91 and over',
};
export const AGE_ORDER: AgeBucket[] = ['current', 'd30', 'd60', 'd90', 'd91'];

export function bucketFor(daysLate: number): AgeBucket {
  return daysLate <= 0 ? 'current' : daysLate <= 30 ? 'd30' : daysLate <= 60 ? 'd60' : daysLate <= 90 ? 'd90' : 'd91';
}

export interface AgingInvoice {
  invoiceId: string; number: string; customerId: string; customer: string;
  invoiceDate: string; dueDate: string | null; daysLate: number; bucket: AgeBucket;
  totalCents: number; paidCents: number; balanceCents: number; openingBalance: boolean;
  /** Voided since the as-at day: owed then, not now. */
  voidedSince: boolean;
}

export interface AgingCustomer {
  customerId: string; name: string; active: boolean; phone: string | null;
  currentCents: number; d30Cents: number; d60Cents: number; d90Cents: number; d91Cents: number;
  openCents: number;
  /** Credit not yet put against an invoice (money on account, credit notes): negative. */
  creditCents: number;
  netCents: number;
  invoices: number;
  oldestDaysLate: number;
}

export interface AgingSchedule {
  asOf: string;
  /** True when asOf is today: the live position. */
  live: boolean;
  /** The first day the app can show (go-live), or null on a fresh system. */
  earliest: string | null;
  totals: {
    currentCents: number; d30Cents: number; d60Cents: number; d90Cents: number; d91Cents: number;
    openCents: number; creditCents: number; netCents: number;
  };
  customers: AgingCustomer[];
  invoices: AgingInvoice[];
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** The first day the app's figures cover: the day the QuickBooks balances came in. */
export async function agingEarliest(db: Queryable): Promise<string | null> {
  const r = await db.one<{ d: string | null }>(
    `SELECT MIN(business_date(created_at))::text AS d FROM invoices WHERE is_opening_balance`);
  return r.d;
}

export async function agingSchedule(db: Queryable, asAt?: string | null): Promise<AgingSchedule> {
  const today = (await db.one<{ d: string }>(`SELECT business_today()::text AS d`)).d;
  if (asAt != null && asAt !== '' && !ISO.test(asAt)) throw new RuleViolation('choose a day for the report');
  const day = asAt && ISO.test(asAt) && asAt < today ? asAt : today;
  const live = day === today;
  const earliest = await agingEarliest(db);
  if (!live && earliest && day < earliest) {
    const [y, m, d] = earliest.split('-').map(Number);
    const words = new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    throw new RuleViolation(`The app's figures start on ${words}, when the QuickBooks balances were brought in. ` +
      'For an earlier day, run the aging report in QuickBooks.');
  }

  // $1 = the day; $2 = live (nothing filtered by date).
  const rows = await db.query<Record<string, unknown>>(
    `WITH voids AS (
       SELECT entity_id AS invoice_id, MIN(business_date(ts)) AS voided_on
       FROM audit_log
       WHERE entity_type = 'Invoice' AND details->>'lifecycle' = 'Cancelled'
       GROUP BY entity_id
     ),
     inv AS (
       SELECT i.id, i.customer_id, i.invoice_number, i.invoice_date, i.due_date, i.grand_total_cents,
              i.is_credit_note, i.is_opening_balance, i.lifecycle = 'Cancelled' AS voided_since
       FROM invoices i
       LEFT JOIN voids v ON v.invoice_id = i.id
       WHERE ($2::boolean OR i.invoice_date <= $1::date)
         AND (i.lifecycle <> 'Cancelled'
              OR (NOT $2::boolean AND NOT i.is_opening_balance
                  AND COALESCE(v.voided_on, business_date(i.updated_at)) > $1::date))
     ),
     pay AS (
       SELECT p.customer_id, p.invoice_id, p.amount_cents
       FROM payments p
       LEFT JOIN delivery_sheets ds ON ds.id = p.delivery_sheet_id
       WHERE p.status = 'Confirmed'
         AND ($2::boolean OR COALESCE(ds.delivery_date, business_date(p.payment_date)) <= $1::date)
     ),
     apps AS (
       SELECT a.invoice_id, a.credit_note_id, a.amount_cents
       FROM credit_applications a
       JOIN inv cn ON cn.id = a.credit_note_id
       JOIN inv x ON x.id = a.invoice_id
       WHERE $2::boolean OR business_date(a.created_at) <= $1::date
     ),
     settled AS (
       SELECT invoice_id, SUM(amount_cents) AS cents FROM (
         SELECT invoice_id, amount_cents FROM pay WHERE invoice_id IS NOT NULL
         UNION ALL SELECT invoice_id, amount_cents FROM apps
         UNION ALL SELECT credit_note_id, -amount_cents FROM apps
       ) s GROUP BY invoice_id
     )
     SELECT inv.id AS invoice_id, inv.invoice_number, inv.customer_id, c.name AS customer,
            inv.invoice_date::text AS invoice_date, inv.due_date::text AS due_date,
            inv.grand_total_cents, COALESCE(s.cents, 0) AS paid_cents,
            inv.grand_total_cents - COALESCE(s.cents, 0) AS balance_cents,
            inv.is_opening_balance, inv.voided_since,
            CASE WHEN inv.due_date IS NULL THEN 0 ELSE GREATEST($1::date - inv.due_date, 0) END AS days_late
     FROM inv
     JOIN customers c ON c.id = inv.customer_id
     LEFT JOIN settled s ON s.invoice_id = inv.id
     WHERE NOT inv.is_credit_note AND inv.grand_total_cents - COALESCE(s.cents, 0) > 0
     ORDER BY c.name, inv.due_date NULLS LAST, inv.invoice_number`,
    [day, live]);

  const invoices: AgingInvoice[] = rows.map((r) => {
    const daysLate = num(r.days_late);
    return {
      invoiceId: r.invoice_id as string, number: r.invoice_number as string,
      customerId: r.customer_id as string, customer: r.customer as string,
      invoiceDate: r.invoice_date as string, dueDate: (r.due_date as string) ?? null,
      daysLate, bucket: bucketFor(daysLate),
      totalCents: num(r.grand_total_cents), paidCents: num(r.paid_cents), balanceCents: num(r.balance_cents),
      openingBalance: !!r.is_opening_balance, voidedSince: !!r.voided_since,
    };
  });

  // Net per customer on the day: everything invoiced less everything paid.
  const nets = await db.query<{ customer_id: string; name: string; active: boolean; phone: string | null; net: string }>(
    `WITH voids AS (
       SELECT entity_id AS invoice_id, MIN(business_date(ts)) AS voided_on
       FROM audit_log
       WHERE entity_type = 'Invoice' AND details->>'lifecycle' = 'Cancelled'
       GROUP BY entity_id
     ),
     moves AS (
       SELECT i.customer_id, i.grand_total_cents AS cents
       FROM invoices i LEFT JOIN voids v ON v.invoice_id = i.id
       WHERE ($2::boolean OR i.invoice_date <= $1::date)
         AND (i.lifecycle <> 'Cancelled'
              OR (NOT $2::boolean AND NOT i.is_opening_balance
                  AND COALESCE(v.voided_on, business_date(i.updated_at)) > $1::date))
       UNION ALL
       SELECT p.customer_id, -p.amount_cents
       FROM payments p LEFT JOIN delivery_sheets ds ON ds.id = p.delivery_sheet_id
       WHERE p.status = 'Confirmed'
         AND ($2::boolean OR COALESCE(ds.delivery_date, business_date(p.payment_date)) <= $1::date)
     )
     SELECT m.customer_id, c.name, c.active, c.phone, SUM(m.cents)::text AS net
     FROM moves m JOIN customers c ON c.id = m.customer_id
     GROUP BY m.customer_id, c.name, c.active, c.phone`,
    [day, live]);

  const withOpen = new Set(invoices.map((i) => i.customerId));
  const customers: AgingCustomer[] = nets
    .filter((n) => num(n.net) !== 0 || withOpen.has(n.customer_id))
    .map((n) => {
      const mine = invoices.filter((i) => i.customerId === n.customer_id);
      const b: Record<AgeBucket, number> = { current: 0, d30: 0, d60: 0, d90: 0, d91: 0 };
      for (const i of mine) b[i.bucket] += i.balanceCents;
      const open = AGE_ORDER.reduce((a, k) => a + b[k], 0);
      const net = num(n.net);
      return {
        customerId: n.customer_id, name: n.name, active: !!n.active, phone: n.phone,
        currentCents: b.current, d30Cents: b.d30, d60Cents: b.d60, d90Cents: b.d90, d91Cents: b.d91,
        openCents: open, creditCents: net - open, netCents: net,
        invoices: mine.length,
        oldestDaysLate: mine.reduce((m, i) => Math.max(m, i.daysLate), 0),
      };
    })
    .sort((a, z) => z.oldestDaysLate - a.oldestDaysLate || z.openCents - a.openCents || a.name.localeCompare(z.name));

  const sum = (f: (c: AgingCustomer) => number) => customers.reduce((a, c) => a + f(c), 0);
  return {
    asOf: day, live, earliest,
    totals: {
      currentCents: sum((c) => c.currentCents), d30Cents: sum((c) => c.d30Cents), d60Cents: sum((c) => c.d60Cents),
      d90Cents: sum((c) => c.d90Cents), d91Cents: sum((c) => c.d91Cents),
      openCents: sum((c) => c.openCents), creditCents: sum((c) => c.creditCents), netCents: sum((c) => c.netCents),
    },
    customers,
    invoices,
  };
}
