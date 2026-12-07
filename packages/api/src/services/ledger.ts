/**
 * Customer ledger and statement (Section 4).
 *
 * ONE running balance per customer - not a balance plus a separate credit
 * balance. Whether a payment is attached to an invoice is bookkeeping detail
 * for which invoice reads as Paid on paper; it never gates the overall
 * balance, and no "credit" category exists in these filters or results.
 *
 * A customer's periodic bill IS this statement exported for a date range.
 * Nothing is "closed" or "batched" to produce one.
 */

import type { Db, Queryable } from '../db/index.ts';
import { RuleViolation, type Cents } from '@alka/shared';
import { BUSINESS_TIMEZONE, num } from './core.ts';
import { PLACE_ACCOUNT, PLACE_MAIN, accountPlaces, placeOrder, type Place } from './deliverto.ts';

/**
 * The business operates in Jamaica. Statement periods are cut on Jamaican
 * calendar days, not UTC ones - otherwise an evening payment would fall into
 * the next day's period and land on the wrong monthly bill.
 */
export { BUSINESS_TIMEZONE };

export type EntryType = 'Invoice' | 'Credit Note' | 'Payment' | 'Reversal' | 'Reassignment';

/** The filters the statement screen offers. Deliberately no "Credits" filter:
 *  a credit note is a line detail within Invoices, not its own category. */
export type StatementFilter = 'All' | 'Invoices' | 'Payments';

/**
 * Narrow the statement to invoices in one state (Everton, 7 Oct 2026, point
 * 11). With one chosen, the statement lists only those invoices and the
 * payments made against them, and the opening, running and closing balances
 * are worked out over just those - so "Overdue" reads as what is overdue,
 * not the whole account. Unattached payments belong to no invoice and so to
 * no filter; they show under "All".
 *
 *   Open            anything still owed (unpaid or part paid)
 *   Paid            paid in full
 *   Partially paid  something paid, something still owed
 *   Overdue         still owed and past its due date
 */
export const STATEMENT_STATUSES = ['Open', 'Paid', 'Partially paid', 'Overdue'] as const;
export type StatementStatus = (typeof STATEMENT_STATUSES)[number];

export function asStatementStatus(v: unknown): StatementStatus | null {
  return (STATEMENT_STATUSES as readonly string[]).includes(String(v)) ? (v as StatementStatus) : null;
}

/**
 * Several states at once (15 Oct 2026, multi-select status filters):
 * "Open,Overdue" or an array. Unknown words are dropped; none left is all.
 */
export function asStatementStatuses(v: unknown): StatementStatus[] {
  const parts = Array.isArray(v) ? v.map(String) : String(v ?? '').split(',');
  const out: StatementStatus[] = [];
  for (const p of parts) {
    const st = asStatementStatus(p.trim());
    if (st && !out.includes(st)) out.push(st);
  }
  return out;
}

/** The ids of this customer's invoices in ANY of the states given. */
export async function invoicesInStatuses(
  db: Queryable, customerId: string, statuses: readonly StatementStatus[],
): Promise<string[]> {
  const ids = new Set<string>();
  for (const st of statuses) for (const id of await invoicesInStatus(db, customerId, st)) ids.add(id);
  return [...ids];
}

/** The ids of this customer's invoices in a state; the SQL is the definition above. */
export async function invoicesInStatus(
  db: Queryable, customerId: string, status: StatementStatus,
): Promise<string[]> {
  const cond = {
    Open: 'l.balance_cents > 0',
    Paid: 'l.balance_cents <= 0',
    'Partially paid': 'l.amount_paid_cents > 0 AND l.balance_cents > 0',
    Overdue: 'l.balance_cents > 0 AND l.due_date IS NOT NULL AND l.due_date < business_today()',
  }[status];
  const rows = await db.query<{ invoice_id: string }>(
    `SELECT l.invoice_id FROM invoice_ledger l
     WHERE l.customer_id = $1 AND NOT l.is_credit_note AND l.status <> 'Cancelled' AND ${cond}`,
    [customerId],
  );
  return rows.map((r) => r.invoice_id);
}

export interface StatementEntry {
  date: string;
  type: EntryType;
  description: string;
  reference: string;
  /** Positive increases what the customer owes; negative reduces it. */
  amountCents: Cents;
  runningBalanceCents: Cents;
}

/** One location's part of the account (statements by location, 7 Dec 2026). */
export interface StatementSection {
  key: string;
  name: string;
  address: string | null;
  openingBalanceCents: Cents;
  closingBalanceCents: Cents;
  entries: StatementEntry[];
}

export interface Statement {
  customerId: string;
  customerName: string;
  /** The account is kept by location (customers.statements_by_location). */
  byLocation: boolean;
  /** Narrowed to one location: its key, name and address; else nulls. */
  place: string | null;
  placeName: string | null;
  placeAddress: string | null;
  /** A location's own contact and statement email (null: the account's). */
  placeContact: string | null;
  placeEmail: string | null;
  /** Kept by location and not narrowed to one: each location's part, in order. */
  sections: StatementSection[] | null;
  /** Kept by location: the locations with any activity, for the screens' choice. */
  places: Array<{ key: string; name: string; address: string | null; email: string | null }>;
  from: string | null;
  to: string | null;
  /** When narrowed to invoices in some states: their names, "Open or Overdue". */
  status: string | null;
  statuses: StatementStatus[];
  openingBalanceCents: Cents;
  closingBalanceCents: Cents;
  entries: StatementEntry[];
}

export async function getStatement(
  db: Db,
  customerId: string,
  opts: { from?: string | null; to?: string | null; filter?: StatementFilter;
          status?: StatementStatus | string | string[] | null;
          /** One location only (statements by location, 7 Dec 2026). */
          place?: string | null } = {},
): Promise<Statement> {
  const filter = opts.filter ?? 'All';
  const statuses = asStatementStatuses(opts.status);
  const status = statuses.length ? statuses.join(' or ') : null;
  const only = statuses.length ? new Set(await invoicesInStatuses(db, customerId, statuses)) : null;
  const from = opts.from ?? null;
  const to = opts.to ?? null;

  const customer = await db.one<{ name: string; statements_by_location: boolean }>(
    `SELECT name, statements_by_location FROM customers WHERE id = $1`, [customerId],
  );
  const byLocation = !!customer.statements_by_location;
  const wantPlace = opts.place?.trim() || null;

  // One chronological stream. Invoices, credit notes, payments, reversals and
  // reassignment markers are interleaved by date, never segregated.
  //
  // Every date is rendered to TEXT in the business timezone inside SQL. Two
  // reasons: a timestamptz would arrive as a JS Date whose toString is not
  // comparable to a YYYY-MM-DD bound, and a late-evening Jamaica payment would
  // otherwise land on the following UTC day and fall into the wrong statement
  // period.
  const rows = await db.query<{
    entry_date: string; type: EntryType; description: string;
    reference: string; amount_cents: number; sort_key: string; invoice_id: string | null;
  }>(
    `
    WITH entries AS (
      SELECT to_char(i.invoice_date, 'YYYY-MM-DD') AS entry_date,
             CASE WHEN i.is_credit_note THEN 'Credit Note' ELSE 'Invoice' END AS type,
             CASE WHEN i.is_credit_note
                  THEN COALESCE(i.notes, 'Credit note')
                  ELSE COALESCE(i.notes, 'Invoice') END AS description,
             i.invoice_number AS reference,
             i.grand_total_cents AS amount_cents,
             -- The separator must match the other branches exactly: a space
             -- sorts below a digit, so omitting it would order same-day
             -- payments ahead of the invoice they pay.
             to_char(i.invoice_date,'YYYY-MM-DD') || ' ' ||
               to_char(i.created_at AT TIME ZONE $2,'HH24:MI:SS.US') AS sort_key,
             i.id AS invoice_id
      FROM invoices i
      WHERE i.customer_id = $1 AND i.lifecycle <> 'Cancelled'
        AND (NOT i.is_credit_note OR i.credit_status = 'Approved')

      UNION ALL

      -- Every Confirmed payment, attached or unattached, in one category.
      SELECT to_char(p.payment_date AT TIME ZONE $2, 'YYYY-MM-DD') AS entry_date,
             CASE WHEN p.kind = 'Rounding' THEN 'Adjustment' WHEN p.is_reversal THEN 'Reversal' ELSE 'Payment' END AS type,
             CASE
               -- Stray cents cleared (27 Nov 2026).
               WHEN p.kind = 'Rounding' THEN 'Rounding adjustment'
               WHEN p.is_reversal THEN 'Payment reversed'
               -- Says WHY the reference is blank. A row reading "Payment
               -- received" next to an empty reference column looks like data
               -- has gone missing. It has not: the money simply is not against
               -- an invoice, and there is no separate credit concept in this
               -- system (invariant 6). This is how that reads on a statement.
               WHEN p.invoice_id IS NULL THEN 'Payment received, left on account'
               ELSE 'Payment received, applied to ' || COALESCE(inv.invoice_number,'')
             END AS description,
             -- The INVOICE it paid comes first. p.reference is whatever the
             -- office typed - a cheque number, a deposit slip - and showing
             -- that under a column headed Reference, beside an invoice row
             -- carrying an invoice number, invites exactly one question: why
             -- do these not match?
             COALESCE(inv.invoice_number, p.reference, '') AS reference,
             -p.amount_cents AS amount_cents,
             to_char(p.payment_date AT TIME ZONE $2,'YYYY-MM-DD HH24:MI:SS.US') AS sort_key,
             p.invoice_id
      FROM payments p
      LEFT JOIN invoices inv ON inv.id = p.invoice_id
      WHERE p.customer_id = $1 AND p.status = 'Confirmed'

      UNION ALL

      -- Reassignments are informational markers: the payment itself already
      -- appears above, under whichever customer now owns it.
      SELECT to_char(a.ts AT TIME ZONE $2, 'YYYY-MM-DD') AS entry_date,
             'Reassignment' AS type,
             'Payment reassigned' AS description,
             COALESCE(a.entity_label,'') AS reference,
             0 AS amount_cents,
             to_char(a.ts AT TIME ZONE $2,'YYYY-MM-DD HH24:MI:SS.US') AS sort_key,
             NULL::uuid AS invoice_id
      FROM audit_log a
      WHERE a.action = 'adjust' AND a.entity_type = 'Payment'
        AND (a.details -> 'after' ->> 'customerId' = $1::text
             OR a.details -> 'before' ->> 'customerId' = $1::text)
        AND (a.details ? 'before')
    )
    -- Within a day, invoices (and credit notes) come before the payments
    -- against them (Everton, 11 Oct 2026). A payment keyed in with just a date
    -- reads as midnight, so by time alone it landed above the invoice it paid
    -- and the running balance dipped below zero for one line.
    SELECT * FROM entries
    ORDER BY entry_date,
             CASE type WHEN 'Invoice' THEN 0 WHEN 'Credit Note' THEN 1 ELSE 2 END,
             sort_key
    `,
    [customerId, BUSINESS_TIMEZONE],
  );

  const inRange = (d: string) =>
    (!from || d.slice(0, 10) >= from) && (!to || d.slice(0, 10) <= to);
  const matchesFilter = (t: EntryType) =>
    filter === 'All' ? true
    : filter === 'Invoices' ? t === 'Invoice' || t === 'Credit Note'
    : t === 'Payment' || t === 'Reversal';

  // Narrowed to some states: only those invoices and the money against them
  // count, for the balances as well as the lines.
  const kept = rows.filter((r) => !only || (r.invoice_id && only.has(r.invoice_id)));

  /**
   * The balances and lines over some rows. The opening balance is everything
   * before the window, so the running balance inside the window is still true
   * rather than starting from zero.
   */
  const fold = (list: typeof rows) => {
    let running = 0;
    let opening = 0;
    const entries: StatementEntry[] = [];
    for (const r of list) {
      const date = String(r.entry_date);
      const amount = num(r.amount_cents);
      if (!inRange(date)) {
        if (!from || date.slice(0, 10) < from) {
          running += amount;
          opening = running;
        }
        continue;
      }
      running += amount;
      if (!matchesFilter(r.type)) continue;
      entries.push({
        date: date.slice(0, 10),
        type: r.type,
        description: r.description,
        reference: r.reference,
        amountCents: amount,
        runningBalanceCents: running,
      });
    }
    return { opening, closing: running, entries };
  };

  /*
   * By location (7 Dec 2026). Every row belongs to exactly one location, so
   * the locations' balances add up to the account's: an invoice where its
   * deliveries went, a credit note with its invoice, a payment with the
   * invoice it was applied to, and money left on the account under "On the
   * account".
   */
  let placeInfo: Place | null = null;
  let sections: StatementSection[] | null = null;
  let placeList: Statement['places'] = [];
  let shown = kept;
  if (byLocation || wantPlace) {
    const { places, placeOf } = await accountPlaces(db, customerId);
    const keyOf = (r: (typeof rows)[number]) => {
      if (r.type === 'Reassignment' || !r.invoice_id) return PLACE_ACCOUNT;
      return placeOf.get(r.invoice_id) ?? (r.type === 'Invoice' ? PLACE_MAIN : PLACE_ACCOUNT);
    };
    const groups = new Map<string, typeof rows>();
    for (const r of kept) {
      const k = keyOf(r);
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    const used = [...places.values()].filter((p) => groups.has(p.key)).sort(placeOrder);
    placeList = used.map((p) => ({ key: p.key, name: p.name, address: p.address, email: p.email }));
    if (wantPlace) {
      placeInfo = places.get(wantPlace) ?? null;
      if (!placeInfo) throw new RuleViolation('that location is not on this account');
      shown = groups.get(wantPlace) ?? [];
    } else {
      sections = [];
      for (const p of used) {
        const f = fold(groups.get(p.key) ?? []);
        if (f.entries.length === 0 && f.opening === 0 && f.closing === 0) continue;
        sections.push({ key: p.key, name: p.name, address: p.address,
          openingBalanceCents: f.opening, closingBalanceCents: f.closing, entries: f.entries });
      }
    }
  }

  const whole = fold(shown);
  return {
    customerId,
    customerName: customer.name,
    byLocation,
    place: placeInfo?.key ?? null,
    placeName: placeInfo?.name ?? null,
    placeAddress: placeInfo?.address ?? null,
    placeContact: placeInfo?.contact ?? null,
    placeEmail: placeInfo?.email ?? null,
    sections,
    places: placeList,
    from, to, status, statuses,
    openingBalanceCents: whole.opening,
    closingBalanceCents: whole.closing,
    entries: whole.entries,
  };
}
