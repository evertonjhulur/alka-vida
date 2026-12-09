/**
 * The Payments report (Everton, 8 Dec 2026): "matching what monies came in
 * and when and how". A clear record, not a bank reconciliation.
 *
 * His choices:
 *  - every payment, one line each (a payment spread over several invoices is
 *    one line: same receipt number, its invoices listed together);
 *  - totals by day and method, and by method for the period;
 *  - split by where it came in: a driver on a round, the office / counter,
 *    or a bank transfer from the customer;
 *  - cash a driver collects counts on the DAY OF THE DELIVERY (the round's
 *    date), not the day the round is settled. Round payments are only
 *    written at settlement, so money still with a driver on a round that is
 *    not settled yet is shown apart, not in the figures.
 *
 * What is left out, because no money came in: opening credits loaded from
 * QuickBooks, rounding adjustments (stray cents), and a payment that was
 * reversed together with its reversal (they cancel; an edit or a move is a
 * reversal plus a fresh payment on its own date). A reversal with no
 * payment named stays in as a minus line on its own day. "Advertising
 * offset" (water exchanged for advertising) is listed but kept out of the
 * money totals.
 */

import type { Queryable } from '../db/index.ts';
import { num } from './core.ts';

export type PaymentSource = 'Driver' | 'Office' | 'Transfer';
export const SOURCE_WORDS: Record<PaymentSource, string> = {
  Driver: 'Driver on a round',
  Office: 'Office / counter',
  Transfer: 'Bank transfer from the customer',
};
/** Methods that are not money coming in. */
export const NOT_MONEY = new Set(['Advertising offset']);
export const methodWords = (m: string) => (m === 'Bank Transfer' ? 'Bank transfer' : m);

export interface PaymentLine {
  day: string;               // the day it counts on (yyyy-mm-dd)
  recordedDay: string;       // the day it was written (settlement day for a round)
  receiptNumber: string | null;
  customerId: string;
  customer: string;
  method: string;
  source: PaymentSource;
  round: string | null;      // the round's name or zone, for a driver payment
  reference: string | null;
  against: string[];         // invoice numbers; empty = left on the account
  amountCents: number;
  isReversal: boolean;
}

export interface PaymentsReport {
  from: string | null; to: string | null;
  methods: string[];         // the methods that appear, money methods first
  lines: PaymentLine[];
  byDay: Array<{ day: string; byMethod: Record<string, number>; moneyCents: number; count: number }>;
  byMethod: Array<{ method: string; count: number; cents: number; money: boolean }>;
  bySource: Array<{ source: PaymentSource; label: string; count: number; cents: number; byMethod: Record<string, number> }>;
  totals: { count: number; moneyCents: number; notMoneyCents: number; customers: number };
  /** Driver collections on rounds in the period not settled yet: not in the figures. */
  unsettled: Array<{ sheetId: string; round: string; day: string; stops: number; cents: number }>;
}

const METHOD_ORDER = ['Cash', 'Bank Transfer', 'Cheque', 'Card', 'Other', 'Advertising offset'];
const rank = (m: string) => { const i = METHOD_ORDER.indexOf(m); return i < 0 ? 99 : i; };

export async function paymentsReport(db: Queryable, from: string | null, to: string | null): Promise<PaymentsReport> {
  const iso = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  from = iso(from); to = iso(to);

  const rows = await db.query<{
    id: string; day: string; recorded_day: string; receipt_number: string | null;
    customer_id: string; customer: string; method: string; reference: string | null;
    invoice_number: string | null; amount_cents: number; is_reversal: boolean;
    delivery_sheet_id: string | null; round: string | null;
  }>(
    `WITH p AS (
       SELECT p.*,
              CASE WHEN p.delivery_sheet_id IS NOT NULL THEN ds.delivery_date
                   ELSE business_date(p.payment_date) END AS day,
              business_date(p.payment_date) AS recorded_day,
              COALESCE(NULLIF(ds.name, ''), ds.zone) AS round
       FROM payments p
       LEFT JOIN delivery_sheets ds ON ds.id = p.delivery_sheet_id
       WHERE p.status = 'Confirmed'
         AND p.kind IS DISTINCT FROM 'Rounding'
         AND p.kind IS DISTINCT FROM 'Opening credit'
         -- A payment that was reversed, and its reversal, cancel out.
         AND NOT EXISTS (SELECT 1 FROM payments r
                         WHERE r.reverses_payment_id = p.id AND r.is_reversal AND r.status = 'Confirmed')
         AND NOT (p.is_reversal AND p.reverses_payment_id IS NOT NULL)
     )
     SELECT p.id, p.day::text AS day, p.recorded_day::text AS recorded_day, p.receipt_number,
            p.customer_id, c.name AS customer, p.method, p.reference, i.invoice_number,
            p.amount_cents, p.is_reversal, p.delivery_sheet_id, p.round
     FROM p
     JOIN customers c ON c.id = p.customer_id
     LEFT JOIN invoices i ON i.id = p.invoice_id
     WHERE ($1::date IS NULL OR p.day >= $1::date)
       AND ($2::date IS NULL OR p.day <= $2::date)
     ORDER BY p.day, p.created_at, p.receipt_number NULLS LAST, i.invoice_number NULLS LAST`,
    [from, to],
  );

  // One line per payment: rows sharing a receipt number, day, customer and
  // method are one payment spread over several invoices.
  const lines: PaymentLine[] = [];
  const byKey = new Map<string, PaymentLine>();
  for (const r of rows) {
    const source: PaymentSource = r.delivery_sheet_id ? 'Driver'
      : r.method === 'Bank Transfer' ? 'Transfer' : 'Office';
    const key = r.receipt_number
      ? [r.receipt_number, r.day, r.customer_id, r.method, r.is_reversal].join('|')
      : r.id;
    let line = byKey.get(key);
    if (!line) {
      line = {
        day: r.day, recordedDay: r.recorded_day, receiptNumber: r.receipt_number,
        customerId: r.customer_id, customer: r.customer, method: r.method, source,
        round: r.delivery_sheet_id ? r.round : null, reference: r.reference,
        against: [], amountCents: 0, isReversal: r.is_reversal,
      };
      byKey.set(key, line);
      lines.push(line);
    }
    line.amountCents += num(r.amount_cents);
    if (r.invoice_number && !line.against.includes(r.invoice_number)) line.against.push(r.invoice_number);
    if (!line.reference && r.reference) line.reference = r.reference;
  }
  const kept = lines.filter((l) => l.amountCents !== 0);

  const methods = [...new Set(kept.map((l) => l.method))]
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const isMoney = (m: string) => !NOT_MONEY.has(m);

  const dayMap = new Map<string, PaymentsReport['byDay'][number]>();
  const methodMap = new Map<string, PaymentsReport['byMethod'][number]>();
  const sourceMap = new Map<PaymentSource, PaymentsReport['bySource'][number]>();
  for (const s of ['Driver', 'Office', 'Transfer'] as PaymentSource[]) {
    sourceMap.set(s, { source: s, label: SOURCE_WORDS[s], count: 0, cents: 0, byMethod: {} });
  }
  let moneyCents = 0; let notMoneyCents = 0;
  for (const l of kept) {
    const d = dayMap.get(l.day) ?? { day: l.day, byMethod: {}, moneyCents: 0, count: 0 };
    d.byMethod[l.method] = (d.byMethod[l.method] ?? 0) + l.amountCents;
    d.count += 1;
    if (isMoney(l.method)) d.moneyCents += l.amountCents;
    dayMap.set(l.day, d);

    const m = methodMap.get(l.method) ?? { method: l.method, count: 0, cents: 0, money: isMoney(l.method) };
    m.count += 1; m.cents += l.amountCents;
    methodMap.set(l.method, m);

    if (isMoney(l.method)) {
      const s = sourceMap.get(l.source)!;
      s.count += 1; s.cents += l.amountCents;
      s.byMethod[l.method] = (s.byMethod[l.method] ?? 0) + l.amountCents;
      moneyCents += l.amountCents;
    } else notMoneyCents += l.amountCents;
  }

  // Money a driver has collected on a round in the period that is not
  // settled yet: no payment exists for it until settlement.
  const unsettled = (await db.query<{ id: string; round: string; day: string; stops: number; cents: number }>(
    `SELECT ds.id, COALESCE(NULLIF(ds.name, ''), ds.zone) AS round, ds.delivery_date::text AS day,
            COUNT(*)::int AS stops, SUM(st.payment_amount_cents)::bigint AS cents
     FROM delivery_stops st JOIN delivery_sheets ds ON ds.id = st.delivery_sheet_id
     WHERE ds.status = 'Open' AND st.settled_at IS NULL AND st.payment_amount_cents > 0
       AND ($1::date IS NULL OR ds.delivery_date >= $1::date)
       AND ($2::date IS NULL OR ds.delivery_date <= $2::date)
     GROUP BY ds.id, ds.name, ds.zone, ds.delivery_date
     ORDER BY ds.delivery_date, round`,
    [from, to],
  )).map((u) => ({ sheetId: u.id, round: u.round, day: u.day, stops: num(u.stops), cents: num(u.cents) }));

  return {
    from, to, methods,
    lines: kept,
    byDay: [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day)),
    byMethod: methods.map((m) => methodMap.get(m)!),
    bySource: [...sourceMap.values()].filter((s) => s.count > 0),
    totals: {
      count: kept.length, moneyCents, notMoneyCents,
      customers: new Set(kept.map((l) => l.customerId)).size,
    },
    unsettled,
  };
}
