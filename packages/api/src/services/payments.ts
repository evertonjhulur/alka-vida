/**
 * Payments and ledger corrections (Section 3 Step 4, Section 4, Section 5).
 *
 * A payment is always simply a Payment. Whether invoice_id is filled in or
 * left blank is a detail of that one record - never a distinct category,
 * label or code branch. There is deliberately no "on-account credit" concept
 * anywhere in this file, and none may be added.
 */

import type { Db, Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { assertMethodAllowed, audit, businessToday, nextNumber, requireRole, withIdempotency, num } from './core.ts';
import type { Cents, PaymentMethod } from '@alka/shared';
import { RuleViolation, planPayments, validateAllocation } from '@alka/shared';

export interface RecordPaymentInput {
  customerId: string;
  amountCents: Cents;
  method: PaymentMethod;
  /** Optional. Blank simply means the payment is not attached to an invoice. */
  invoiceId?: string | null;
  reference?: string | null;
  notes?: string | null;
  paymentDate?: string | null;
  deliverySheetId?: string | null;
  deliveryStopId?: string | null;
  kind?: string | null;
  /** The order this money came in with (New order screen); a reference only. */
  orderId?: string | null;
  /** Duplicate-submission guard for the office "Record Payment" button. */
  idempotencyKey?: string | null;
  /**
   * The payment's number (RCT-...). Normally left out: rows recorded for the
   * same customer in the same transaction share one, else a new one is given.
   * Passed when part of an existing payment is split off, so it keeps its number.
   */
  receiptNumber?: string | null;
}

/**
 * A payment date typed as a bare day ('2026-10-01') means that day in
 * Jamaica. Cast straight to a timestamp it is midnight UTC - 7pm the evening
 * BEFORE in Kingston - so the payment showed a day early. Noon Jamaica time
 * (UTC-5, no daylight saving) is safely inside the day whichever way it is read.
 */
export function paymentInstant(d: string | null | undefined): string | null {
  if (!d) return null;
  // Today's date means now, to the minute (27 Oct 2026: money taken at 11:21
  // showed as 12:00 pm, not matching the audit log). An earlier day has no
  // time of its own, so it is that day at noon.
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d === businessToday() ? null : `${d}T12:00:00-05:00`;
  return d;
}

/**
 * The payment number for a row about to be recorded (12 Oct 2026). Rows
 * recorded for the same customer in the same transaction are one payment
 * spread over several invoices (or a counter sale plus older invoices), so
 * they share a number; anything else gets the next number. Remembered per
 * transaction (its start time, now(), names it) rather than read back from
 * the table, so a split-off part of an OLDER payment recorded in the same
 * transaction - which keeps that older number - is never mistaken for it.
 */
const numbersGiven = new WeakMap<object, Map<string, string>>();
async function paymentNumberFor(t: Queryable, customerId: string): Promise<string> {
  const { ts } = await t.one<{ ts: string }>(`SELECT now()::text AS ts`);
  const key = `${customerId}|${ts}`;
  let given = numbersGiven.get(t);
  if (!given) { given = new Map(); numbersGiven.set(t, given); }
  const have = given.get(key);
  if (have) return have;
  const fresh = await nextNumber(t, 'receipt_number_seq', 'RCT');
  given.set(key, fresh);
  return fresh;
}

/** The one low-level insert every Confirmed payment goes through. */
export async function insertPayment(
  t: Queryable,
  actor: Actor | null,
  input: RecordPaymentInput & { status?: 'Provisional' | 'Confirmed' },
): Promise<{ id: string }> {
  if (input.amountCents === 0) throw new RuleViolation('a payment cannot be for zero');

  const receiptNumber = input.receiptNumber || await paymentNumberFor(t, input.customerId);
  const row = await t.one<{ id: string }>(
    `INSERT INTO payments
       (customer_id, invoice_id, amount_cents, payment_date, method, reference,
        notes, status, delivery_sheet_id, delivery_stop_id, kind, created_by_id, order_id,
        receipt_number)
     VALUES ($1,$2,$3,COALESCE($4::timestamptz, now()),$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     RETURNING id`,
    [input.customerId, input.invoiceId ?? null, input.amountCents,
     paymentInstant(input.paymentDate), input.method, input.reference ?? null,
     input.notes ?? null, input.status ?? 'Confirmed',
     input.deliverySheetId ?? null, input.deliveryStopId ?? null,
     input.kind ?? null, actor?.id ?? null, input.orderId ?? null, receiptNumber],
  );

  await audit(t, actor, 'pay', 'Payment', row.id, input.reference ?? row.id, {
    customerId: input.customerId,
    invoiceId: input.invoiceId ?? null,
    amountCents: input.amountCents,
    method: input.method,
    status: input.status ?? 'Confirmed',
  });
  return row;
}

/** Office "Record Payment". Guarded against double submission. */
export async function recordPayment(
  db: Db,
  actor: Actor,
  input: RecordPaymentInput,
): Promise<{ id: string | null; replayed: boolean }> {
  requireRole(actor, 'admin', 'user');
  return db.tx(async (t) => {
    await assertMethodAllowed(t, input.method);
    if (input.invoiceId) {
      const inv = await t.maybeOne<{ invoice_number: string; lifecycle: string }>(
        `SELECT invoice_number, lifecycle FROM invoices WHERE id = $1`, [input.invoiceId]);
      if (inv?.lifecycle === 'Cancelled') throw new RuleViolation(`${inv.invoice_number} is void; nothing can be paid against it`);
    }
    const outcome = await withIdempotency(
      t, input.idempotencyKey, 'recordPayment',
      () => insertPayment(t, actor, { ...input, status: 'Confirmed' }),
    );
    return { id: outcome.resultId, replayed: outcome.replayed };
  });
}

/**
 * Payment reversal (Admin only).
 *
 * Creates a paired, negated offsetting Payment. The original is NEVER deleted
 * or edited - it stays fully visible in the ledger next to its reversal.
 * A reason may be prompted for but is never required; the reversal is always
 * logged either way.
 */
export async function reversePayment(
  db: Db,
  actor: Actor,
  paymentId: string,
  reason?: string,
): Promise<{ reversalId: string }> {
  requireRole(actor, 'admin');

  return db.tx(async (t) => {
    const original = await t.maybeOne<{
      id: string; customer_id: string; invoice_id: string | null;
      amount_cents: number; method: PaymentMethod; is_reversal: boolean; status: string;
    }>(
      `SELECT id, customer_id, invoice_id, amount_cents, method, is_reversal, status
       FROM payments WHERE id = $1`, [paymentId],
    );
    if (!original) throw new RuleViolation(`payment ${paymentId} not found`);
    if (original.is_reversal) throw new RuleViolation('a reversal cannot itself be reversed');

    const existing = await t.maybeOne(
      `SELECT id FROM payments WHERE reverses_payment_id = $1`, [paymentId],
    );
    if (existing) throw new RuleViolation('this payment has already been reversed');

    const reversal = await t.one<{ id: string }>(
      `INSERT INTO payments
         (customer_id, invoice_id, amount_cents, method, status,
          is_reversal, reverses_payment_id, notes, created_by_id, receipt_number)
       VALUES ($1,$2,$3,$4,$5,true,$6,$7,$8,(SELECT receipt_number FROM payments WHERE id = $6))
       RETURNING id`,
      [original.customer_id, original.invoice_id, -num(original.amount_cents),
       original.method, original.status, paymentId,
       reason ?? 'Payment reversed', actor.id],
    );

    await audit(t, actor, 'adjust', 'Payment', reversal.id, `reversal of ${paymentId}`, {
      reversesPaymentId: paymentId,
      amountCents: -num(original.amount_cents),
      reason: reason ?? null,
      originalPreserved: true,
    });

    return { reversalId: reversal.id };
  });
}

/**
 * Payment reassignment (Admin only), for a payment logged against the wrong
 * invoice or the wrong customer.
 *
 *  - to a different invoice for the SAME customer: invoice_id is updated and
 *    both invoices re-derive their status from the ledger.
 *  - to a DIFFERENT customer: customer_id changes and invoice_id is CLEARED,
 *    because an invoice link belonging to the wrong customer's books must
 *    never carry over. It lands unattached on the correct customer.
 */
export async function reassignPayment(
  db: Db,
  actor: Actor,
  paymentId: string,
  target: { customerId?: string; invoiceId?: string | null },
  reason?: string,
): Promise<{ customerId: string; invoiceId: string | null }> {
  requireRole(actor, 'admin');

  return db.tx(async (t) => {
    const p = await t.maybeOne<{
      id: string; customer_id: string; invoice_id: string | null; status: string;
    }>(
      `SELECT id, customer_id, invoice_id, status FROM payments WHERE id = $1`, [paymentId],
    );
    if (!p) throw new RuleViolation(`payment ${paymentId} not found`);
    if (p.status !== 'Confirmed') {
      throw new RuleViolation('only a Confirmed payment can be reassigned');
    }

    const movingCustomer = !!target.customerId && target.customerId !== p.customer_id;
    const newCustomerId = target.customerId ?? p.customer_id;

    let newInvoiceId: string | null;
    if (movingCustomer) {
      // Cross-customer: never carry the old invoice link across the books.
      newInvoiceId = null;
    } else {
      newInvoiceId = target.invoiceId === undefined ? p.invoice_id : target.invoiceId;
      if (newInvoiceId) {
        const inv = await t.maybeOne<{ customer_id: string }>(
          `SELECT customer_id FROM invoices WHERE id = $1`, [newInvoiceId],
        );
        if (!inv) throw new RuleViolation(`invoice ${newInvoiceId} not found`);
        if (inv.customer_id !== newCustomerId) {
          throw new RuleViolation(
            'that invoice belongs to a different customer; reassign the payment to ' +
            'the customer first, then apply it to one of their invoices',
          );
        }
      }
    }

    await t.query(
      `UPDATE payments SET customer_id = $2, invoice_id = $3 WHERE id = $1`,
      [paymentId, newCustomerId, newInvoiceId],
    );

    await audit(t, actor, 'adjust', 'Payment', paymentId, paymentId, {
      reason: reason ?? null,
      before: { customerId: p.customer_id, invoiceId: p.invoice_id },
      after: { customerId: newCustomerId, invoiceId: newInvoiceId },
      invoiceLinkClearedForCustomerChange: movingCustomer,
    });

    return { customerId: newCustomerId, invoiceId: newInvoiceId };
  });
}

/**
 * The customer's ONE running balance (Section 4).
 * Every Confirmed payment counts, attached to an invoice or not. There is no
 * separate "credit balance".
 */
export async function getCustomerBalance(
  db: Queryable,
  customerId: string,
): Promise<{ invoicedCents: Cents; paidCents: Cents; balanceCents: Cents }> {
  const row = await db.maybeOne<{
    invoiced_cents: number; paid_cents: number; balance_cents: number;
  }>(
    `SELECT invoiced_cents, paid_cents, balance_cents
     FROM customer_balances WHERE customer_id = $1`, [customerId],
  );
  return {
    invoicedCents: num(row?.invoiced_cents),
    paidCents: num(row?.paid_cents),
    balanceCents: num(row?.balance_cents),
  };
}

/**
 * Record money received and put it against invoices in one motion.
 *
 * This is the bank-transfer path: a customer pays a lump sum covering several
 * invoices, or pays now against nothing in particular. It creates ONE payment
 * row per invoice it covers, plus a final unattached one for any remainder -
 * the same uniform shape route settlement produces, via the same planPayments
 * function, so nothing downstream has to tell the two apart.
 *
 * There is deliberately no "credit balance" concept: an unattached payment is
 * simply a payment, and it reduces what the customer owes overall.
 */
export async function receivePayment(
  db: Db,
  actor: Actor,
  input: {
    customerId: string;
    amountCents: Cents;
    method: PaymentMethod;
    paymentDate?: string | null;
    reference?: string | null;
    notes?: string | null;
    /** Optional: which invoices this covers, in the order to apply them. */
    allocations?: ReadonlyArray<{ invoiceId: string; amountCents: Cents }>;
    idempotencyKey?: string | null;
    /**
     * Taken with this order (New order screen): what is not put against an
     * invoice here goes against that order's invoice first when it is raised.
     */
    orderId?: string | null;
  },
): Promise<{ paymentIds: string[]; allocatedCents: Cents; unappliedCents: Cents }> {
  requireRole(actor, 'admin', 'user');
  if (!(input.amountCents > 0)) throw new RuleViolation('a payment must be more than zero');
  await assertMethodAllowed(db, input.method);

  const check = validateAllocation(input.amountCents, input.allocations ?? []);
  if (!check.ok) throw new RuleViolation(check.error);

  return db.tx(async (t) => {
    const customer = await t.maybeOne<{ name: string }>(
      `SELECT name FROM customers WHERE id = $1`, [input.customerId],
    );
    if (!customer) throw new RuleViolation('that customer no longer exists');

    // Every invoice named must belong to this customer, or the money lands on
    // somebody else's account.
    for (const a of input.allocations ?? []) {
      const inv = await t.maybeOne<{ customer_id: string; invoice_number: string; lifecycle: string; is_credit_note: boolean }>(
        `SELECT customer_id, invoice_number, lifecycle, is_credit_note FROM invoices WHERE id = $1`, [a.invoiceId],
      );
      if (!inv) throw new RuleViolation('one of those invoices no longer exists');
      if (inv.customer_id !== input.customerId) {
        throw new RuleViolation(
          `${inv.invoice_number} belongs to a different customer`,
        );
      }
      // A voided invoice cannot be paid (3 Dec 2026, CSRA Jamaica).
      if (inv.lifecycle === 'Cancelled') throw new RuleViolation(`${inv.invoice_number} is void; nothing can be paid against it`);
      if (inv.is_credit_note) throw new RuleViolation(`${inv.invoice_number} is a credit note; it is not paid`);
    }

    const run = async () => {
      const planned = planPayments(input.amountCents, input.allocations ?? []);
      const ids: string[] = [];
      for (const plan of planned) {
        const row = await insertPayment(t, actor, {
          customerId: input.customerId,
          invoiceId: plan.invoiceId,
          amountCents: plan.amountCents,
          method: input.method,
          paymentDate: input.paymentDate ?? null,
          reference: input.reference ?? null,
          notes: input.notes ?? null,
          orderId: plan.invoiceId ? null : input.orderId ?? null,
          status: 'Confirmed',
        });
        ids.push(row.id);
      }
      await audit(t, actor, 'pay', 'Customer', input.customerId, customer.name, {
        amountCents: input.amountCents,
        method: input.method,
        reference: input.reference ?? null,
        allocations: input.allocations ?? [],
      });
      // withIdempotency needs a single id to remember the operation by.
      return { id: ids[0] ?? '', ids };
    };

    const outcome = await withIdempotency(t, input.idempotencyKey, 'receivePayment', run);
    const ids = (outcome.result as { ids?: string[] } | null)?.ids ?? [];
    const allocated = (input.allocations ?? []).reduce((sum, a) => sum + a.amountCents, 0);
    return {
      paymentIds: ids,
      allocatedCents: Math.min(allocated, input.amountCents),
      unappliedCents: Math.max(input.amountCents - allocated, 0),
    };
  });
}

/**
 * Payments that are not against any invoice yet.
 *
 * These are what reconciling a bank statement produces: money that arrived
 * before the invoice it belongs to, or a lump sum still to be spread.
 */
export async function unappliedPayments(db: Db, customerId?: string) {
  return db.query<{
    id: string; customer_id: string; customer_name: string; amount_cents: number;
    payment_date: string; method: string; reference: string | null; notes: string | null;
    round_zone: string | null; order_number: string | null; order_open: boolean | null;
  }>(
    `SELECT p.id, p.customer_id, c.name AS customer_name, p.amount_cents,
            business_date(p.payment_date)::text AS payment_date,
            p.method, p.reference, p.notes, ds.zone AS round_zone,
            o.order_number, (o.status NOT IN ('Delivered', 'Cancelled')) AS order_open
     FROM payments p JOIN customers c ON c.id = p.customer_id
     LEFT JOIN delivery_sheets ds ON ds.id = p.delivery_sheet_id
     LEFT JOIN customer_orders o ON o.id = p.order_id
     WHERE p.invoice_id IS NULL AND p.status = 'Confirmed' AND NOT p.is_reversal
       -- A reversed payment is not money on the account (12 Oct 2026).
       AND NOT EXISTS (SELECT 1 FROM payments r WHERE r.reverses_payment_id = p.id)
       AND ($1::uuid IS NULL OR p.customer_id = $1::uuid)
     ORDER BY p.payment_date DESC, c.name`,
    [customerId ?? null],
  );
}

/**
 * Attach money already received, but not yet against any invoice, to one
 * invoice of the same customer.
 *
 * Oldest payment first, up to what the invoice still owes (or `amountCents`
 * if smaller). A payment larger than what is needed is split in two: the
 * part used becomes its own payment against the invoice, with the same date,
 * method, reference and route links, and the original keeps the rest,
 * still unattached. The customer's running balance does not change - only
 * which invoice the money is shown against - so this is office work, not an
 * administrator's correction like moving a payment between customers.
 */
export async function applyToInvoice(
  db: Db,
  actor: Actor,
  args: { invoiceId: string; paymentId?: string | null; amountCents?: Cents | null },
): Promise<{ appliedCents: Cents; paymentIds: string[] }> {
  requireRole(actor, 'admin', 'user');

  return db.tx(async (t) => {
    const inv = await t.maybeOne<{
      customer_id: string; invoice_number: string; balance_cents: number;
      is_credit_note: boolean; status: string;
    }>(
      `SELECT customer_id, invoice_number, balance_cents, is_credit_note, status
       FROM invoice_ledger WHERE invoice_id = $1`, [args.invoiceId],
    );
    if (!inv) throw new RuleViolation('that invoice no longer exists');
    if (inv.is_credit_note) throw new RuleViolation('a credit note is not paid');
    if (inv.status === 'Cancelled') throw new RuleViolation('that invoice is cancelled');
    // Lock the invoice row so two people applying at once cannot overpay it.
    await t.query(`SELECT id FROM invoices WHERE id = $1 FOR UPDATE`, [args.invoiceId]);

    const owed = num(inv.balance_cents);
    if (owed <= 0) throw new RuleViolation(`${inv.invoice_number} is already paid`);
    const remaining = Math.min(owed, args.amountCents && args.amountCents > 0 ? args.amountCents : owed);

    const pool = await moneyOnAccount(t, inv.customer_id, args.invoiceId, args.paymentId ?? null);
    if (pool.length === 0) {
      throw new RuleViolation(args.paymentId
        ? 'that payment is already against an invoice, or belongs to another customer'
        : 'there is no money on their account to apply');
    }
    return putAgainstInvoice(t, actor, inv, args.invoiceId, pool, remaining);
  });
}

interface OnAccountRow {
  id: string; amount_cents: number; payment_date: string; method: PaymentMethod;
  reference: string | null; notes: string | null; delivery_sheet_id: string | null;
  delivery_stop_id: string | null; kind: string | null; order_id: string | null;
  receipt_number: string | null;
  /** Taken with one of the orders this invoice bills. */
  for_this: boolean;
  /** Taken with ANOTHER order that is still to be delivered: kept for it. */
  kept_for_other: boolean;
}

/**
 * The customer's payments not against any invoice, the ones taken with an
 * order this invoice bills first (New order, 11 Oct 2026), then oldest first.
 */
async function moneyOnAccount(
  t: Queryable, customerId: string, invoiceId: string, paymentId: string | null,
): Promise<OnAccountRow[]> {
  return t.query<OnAccountRow>(
    `SELECT p.id, p.amount_cents, p.payment_date::text AS payment_date, p.method, p.reference, p.notes,
            p.delivery_sheet_id, p.delivery_stop_id, p.kind, p.order_id, p.receipt_number,
            (p.order_id IS NOT NULL AND p.order_id IN
               (SELECT io.order_id FROM invoice_orders io WHERE io.invoice_id = $3)) AS for_this,
            COALESCE((SELECT o.status NOT IN ('Delivered', 'Cancelled')
                        AND o.id NOT IN (SELECT io.order_id FROM invoice_orders io WHERE io.invoice_id = $3)
                      FROM customer_orders o WHERE o.id = p.order_id), false) AS kept_for_other
     FROM payments p
     WHERE p.customer_id = $1 AND p.invoice_id IS NULL AND p.status = 'Confirmed'
       AND NOT p.is_reversal AND p.amount_cents > 0
       -- Never put a reversed payment against an invoice (12 Oct 2026).
       AND NOT EXISTS (SELECT 1 FROM payments r WHERE r.reverses_payment_id = p.id)
       AND ($2::uuid IS NULL OR p.id = $2::uuid)
     ORDER BY (p.order_id IS NOT NULL AND p.order_id IN
                 (SELECT io.order_id FROM invoice_orders io WHERE io.invoice_id = $3)) DESC,
              p.payment_date, p.created_at
     FOR UPDATE OF p`,
    [customerId, paymentId, invoiceId],
  );
}

/** Attach payments from `pool` to the invoice, up to `upTo`, splitting the last if needed. */
async function putAgainstInvoice(
  t: Queryable, actor: Actor | null,
  inv: { customer_id: string; invoice_number: string },
  invoiceId: string, pool: readonly OnAccountRow[], upTo: Cents,
): Promise<{ appliedCents: Cents; paymentIds: string[] }> {
  let remaining = upTo;
  let applied = 0;
  const ids: string[] = [];
  for (const p of pool) {
    if (remaining <= 0) break;
    const have = num(p.amount_cents);
    const take = Math.min(have, remaining);
    if (take === have) {
      await t.query(`UPDATE payments SET invoice_id = $2 WHERE id = $1`, [p.id, invoiceId]);
      await audit(t, actor, 'adjust', 'Payment', p.id, p.reference ?? p.id, {
        applied: 'whole', invoiceId, invoiceNumber: inv.invoice_number,
        amountCents: take,
      });
      ids.push(p.id);
    } else {
      await t.query(`UPDATE payments SET amount_cents = amount_cents - $2 WHERE id = $1`, [p.id, take]);
      const part = await insertPayment(t, actor, {
        customerId: inv.customer_id,
        invoiceId,
        amountCents: take,
        method: p.method,
        paymentDate: p.payment_date,
        reference: p.reference,
        notes: `Part of an earlier payment${p.reference ? ` (${p.reference})` : ''}, applied to ${inv.invoice_number}`,
        deliverySheetId: p.delivery_sheet_id,
        deliveryStopId: p.delivery_stop_id,
        kind: p.kind,
        orderId: p.order_id,
        receiptNumber: p.receipt_number,
        status: 'Confirmed',
      });
      await audit(t, actor, 'adjust', 'Payment', p.id, p.reference ?? p.id, {
        applied: 'split', invoiceId, invoiceNumber: inv.invoice_number,
        amountCents: take, leftUnattachedCents: have - take, newPaymentId: part.id,
      });
      ids.push(part.id);
    }
    applied += take;
    remaining -= take;
  }
  return { appliedCents: applied, paymentIds: ids };
}

/**
 * Every payment on the customer's account (not against an invoice) put on
 * their open invoices, oldest first - the office's usual rule for money not
 * split by the customer (15 Oct 2026). Money taken with an order still to be
 * delivered is kept for that order. Used when QuickBooks opening balances
 * are replaced (30 Nov 2026). Runs inside the caller's transaction.
 */
export async function applyOnAccountOldestFirst(
  t: Queryable, actor: Actor | null, customerId: string,
): Promise<Array<{ invoiceNumber: string; appliedCents: Cents }>> {
  const open = await t.query<{ invoice_id: string; invoice_number: string; balance_cents: number; customer_id: string }>(
    `SELECT l.invoice_id, l.invoice_number, l.balance_cents, l.customer_id
     FROM invoice_ledger l JOIN invoices i ON i.id = l.invoice_id
     WHERE l.customer_id = $1 AND NOT l.is_credit_note AND l.status <> 'Cancelled' AND l.balance_cents > 0
     ORDER BY COALESCE(l.due_date, l.invoice_date), l.invoice_date, i.created_at`, [customerId],
  );
  const out: Array<{ invoiceNumber: string; appliedCents: Cents }> = [];
  for (const inv of open) {
    await t.query(`SELECT id FROM invoices WHERE id = $1 FOR UPDATE`, [inv.invoice_id]);
    const pool = (await moneyOnAccount(t, customerId, inv.invoice_id, null)).filter((p) => !p.kept_for_other);
    if (pool.length === 0) break;
    const r = await putAgainstInvoice(t, actor, inv, inv.invoice_id, pool, num(inv.balance_cents));
    if (r.appliedCents > 0) out.push({ invoiceNumber: inv.invoice_number, appliedCents: r.appliedCents });
  }
  return out;
}

/**
 * A newly raised invoice uses up money already on the customer's account
 * (Everton, 11 Oct 2026: money taken before delivery sits as credit and goes
 * against the invoice the moment it is raised; customers can prepay or
 * overpay).
 *
 *  1. Money taken WITH one of the orders this invoice bills goes on first.
 *  2. Other money on the account goes on only as far as it is more than what
 *     their other open invoices still owe - that is, as far as they are
 *     really in credit. Money that belongs against an older invoice is left
 *     for the office to put there.
 *
 * Runs inside the caller's transaction. Nothing to apply is not an error: it
 * returns 0. A walk-in record is never touched (its money is not one
 * person's). Callers that must never fail (a delivery) run it after their own
 * transaction has committed.
 */
export async function applyAccountCredit(
  t: Queryable, actor: Actor | null, invoiceId: string,
): Promise<Cents> {
  const inv = await t.maybeOne<{
    customer_id: string; invoice_number: string; balance_cents: number;
    is_credit_note: boolean; status: string;
  }>(
    `SELECT customer_id, invoice_number, balance_cents, is_credit_note, status
     FROM invoice_ledger WHERE invoice_id = $1`, [invoiceId],
  );
  if (!inv || inv.is_credit_note || inv.status === 'Cancelled') return 0;
  let owed = num(inv.balance_cents);
  if (owed <= 0) return 0;
  const who = await t.one<{ is_walk_in: boolean }>(
    `SELECT is_walk_in FROM customers WHERE id = $1`, [inv.customer_id],
  );
  if (who.is_walk_in) return 0;
  await t.query(`SELECT id FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);

  const pool = await moneyOnAccount(t, inv.customer_id, invoiceId, null);
  if (pool.length === 0) return 0;

  const mine = pool.filter((p) => p.for_this);
  const first = mine.length ? await putAgainstInvoice(t, actor, inv, invoiceId, mine, owed) : { appliedCents: 0 };
  owed -= first.appliedCents;

  // Money taken with another order still to be delivered is kept for it.
  const general = pool.filter((p) => !p.for_this && !p.kept_for_other);
  if (owed <= 0 || general.length === 0) return first.appliedCents;
  const other = await t.one<{ c: number }>(
    `SELECT COALESCE(SUM(balance_cents), 0)::bigint AS c FROM invoice_ledger
     WHERE customer_id = $1 AND invoice_id <> $2 AND NOT is_credit_note
       AND status <> 'Cancelled' AND balance_cents > 0`, [inv.customer_id, invoiceId],
  );
  const spare = general.reduce((n, p) => n + num(p.amount_cents), 0) - num(other.c);
  if (spare <= 0) return first.appliedCents;
  const second = await putAgainstInvoice(t, actor, inv, invoiceId, general, Math.min(owed, spare));
  return first.appliedCents + second.appliedCents;
}

/* ------------------------------------------------------------------ */
/* Changing a posted payment (team feedback, 1 Oct 2026, point 11)     */
/* ------------------------------------------------------------------ */

export interface PaymentChange {
  amountCents?: Cents;
  paymentDate?: string | null;
  method?: PaymentMethod;
  reference?: string | null;
  /** Move it to another customer (it lands unattached on their account). */
  customerId?: string;
  /** Put it against another invoice of the (new) customer; null = on account. */
  invoiceId?: string | null;
}

/**
 * Ask to change a payment already posted: the amount, date, method or
 * reference, or which customer / invoice it belongs to.
 *
 * Everton's ruling: changes need approval. Office staff raise the request
 * and an administrator approves it in Approvals; an administrator's own
 * change is its own approval and applies at once (the same rule discounts
 * and stop corrections follow). A reason is always required.
 */
export async function requestPaymentChange(
  db: Db, actor: Actor, paymentId: string, changes: PaymentChange, reason: string,
): Promise<{ applied: boolean; approvalRequestId: string }> {
  requireRole(actor, 'admin', 'user');
  if (!reason?.trim()) throw new RuleViolation('say why the payment is being changed');

  return db.tx(async (t) => {
    const p = await t.maybeOne<{
      id: string; customer_id: string; amount_cents: number; is_reversal: boolean;
      status: string; receipt_number: string | null; reference: string | null;
    }>(
      `SELECT id, customer_id, amount_cents, is_reversal, status, receipt_number, reference
       FROM payments WHERE id = $1`, [paymentId],
    );
    if (!p) throw new RuleViolation('that payment no longer exists');
    if (p.is_reversal) throw new RuleViolation('a reversal cannot be changed');
    if (p.status !== 'Confirmed') throw new RuleViolation('only a confirmed payment can be changed');
    const reversed = await t.maybeOne(`SELECT 1 FROM payments WHERE reverses_payment_id = $1`, [paymentId]);
    if (reversed) throw new RuleViolation('this payment has been reversed, so it cannot be changed');
    const open = await t.maybeOne(
      `SELECT 1 FROM approval_requests
       WHERE request_type = 'PaymentChange' AND entity_id = $1 AND status = 'Pending'`, [paymentId],
    );
    if (open) throw new RuleViolation('a change to this payment is already waiting for approval');

    const clean = cleanChange(changes);
    if (Object.keys(clean).length === 0) throw new RuleViolation('nothing was changed');
    await assertMethodAllowed(t, (clean as { method?: string }).method);
    await checkChange(t, p.customer_id, clean);

    const label = p.receipt_number ?? p.reference ?? `payment of ${(num(p.amount_cents) / 100).toFixed(2)}`;
    const req = await t.one<{ id: string }>(
      `INSERT INTO approval_requests
         (request_type, status, entity_type, entity_id, entity_label, customer_id,
          amount_cents, reason, requested_by_id, payload,
          reviewed_by_id, reviewed_date)
       VALUES ('PaymentChange',$1,'Payment',$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
       RETURNING id`,
      [actor.role === 'admin' ? 'Approved' : 'Pending', paymentId, label, p.customer_id,
       num(p.amount_cents), reason.trim(), actor.id, JSON.stringify(clean),
       actor.role === 'admin' ? actor.id : null, actor.role === 'admin' ? new Date().toISOString() : null],
    );
    if (actor.role === 'admin') {
      await applyPaymentChange(t, actor, paymentId, clean, reason.trim());
      return { applied: true, approvalRequestId: req.id };
    }
    await audit(t, actor, 'create', 'ApprovalRequest', req.id, label, {
      requestType: 'PaymentChange', changes: clean, reason,
    });
    return { applied: false, approvalRequestId: req.id };
  });
}

function cleanChange(c: PaymentChange): PaymentChange {
  const out: PaymentChange = {};
  if (c.amountCents !== undefined && c.amountCents !== null) out.amountCents = Math.round(Number(c.amountCents));
  if (c.paymentDate) out.paymentDate = String(c.paymentDate).slice(0, 10);
  if (c.method) out.method = c.method;
  if (c.reference !== undefined) out.reference = c.reference?.trim() || null;
  if (c.customerId) out.customerId = c.customerId;
  if (c.invoiceId !== undefined) out.invoiceId = c.invoiceId || null;
  return out;
}

async function checkChange(t: Queryable, currentCustomer: string, c: PaymentChange): Promise<void> {
  if (c.amountCents !== undefined && !(c.amountCents > 0)) {
    throw new RuleViolation('a payment must be more than zero');
  }
  const customer = c.customerId ?? currentCustomer;
  if (c.customerId) {
    const ok = await t.maybeOne(`SELECT 1 FROM customers WHERE id = $1`, [c.customerId]);
    if (!ok) throw new RuleViolation('that customer no longer exists');
  }
  if (c.invoiceId) {
    const inv = await t.maybeOne<{ customer_id: string; invoice_number: string; is_credit_note: boolean }>(
      `SELECT customer_id, invoice_number, is_credit_note FROM invoices WHERE id = $1`, [c.invoiceId],
    );
    if (!inv) throw new RuleViolation('that invoice no longer exists');
    if (inv.is_credit_note) throw new RuleViolation('a payment cannot go against a credit note');
    if (inv.customer_id !== customer) {
      throw new RuleViolation(`${inv.invoice_number} belongs to a different customer`);
    }
  }
}

/**
 * Apply an approved change. Moving it (customer / invoice), its date, method
 * and reference are edited on the payment itself with the before and after in
 * the audit log - none of those changes what anybody owes. A different AMOUNT
 * is never an edit: the original is reversed and a new payment posted with
 * the right figure, so the ledger shows exactly what happened.
 */
export async function applyPaymentChange(
  t: Queryable, actor: Actor, paymentId: string, c: PaymentChange, reason: string,
): Promise<{ paymentId: string }> {
  const p = await t.one<{
    id: string; customer_id: string; invoice_id: string | null; amount_cents: number;
    payment_date: string; method: PaymentMethod; reference: string | null; notes: string | null;
    delivery_sheet_id: string | null; delivery_stop_id: string | null; kind: string | null;
  }>(
    `SELECT id, customer_id, invoice_id, amount_cents, payment_date::text AS payment_date, method,
            reference, notes, delivery_sheet_id, delivery_stop_id, kind,
            business_date(payment_date)::text AS payment_day
     FROM payments WHERE id = $1 FOR UPDATE`, [paymentId],
  );
  await checkChange(t, p.customer_id, c);

  const customerId = c.customerId ?? p.customer_id;
  // Moving customer clears the invoice unless a new one was named.
  const invoiceId = c.invoiceId !== undefined ? c.invoiceId
    : (c.customerId && c.customerId !== p.customer_id ? null : p.invoice_id);
  const before = {
    customerId: p.customer_id, invoiceId: p.invoice_id, amountCents: num(p.amount_cents),
    paymentDate: p.payment_date, method: p.method, reference: p.reference,
  };

  let resultId = paymentId;
  if (c.amountCents !== undefined && c.amountCents !== num(p.amount_cents)) {
    await t.query(
      `INSERT INTO payments
         (customer_id, invoice_id, amount_cents, payment_date, method, status,
          is_reversal, reverses_payment_id, notes, created_by_id, receipt_number)
       VALUES ($1,$2,$3,now(),$4,'Confirmed',true,$5,$6,$7,(SELECT receipt_number FROM payments WHERE id = $5))`,
      [p.customer_id, p.invoice_id, -num(p.amount_cents), p.method,
       paymentId, `Replaced by a corrected payment: ${reason}`, actor.id],
    );
    const fresh = await insertPayment(t, actor, {
      customerId, invoiceId,
      amountCents: c.amountCents,
      method: c.method ?? p.method,
      paymentDate: c.paymentDate ?? p.payment_date,
      // keeps the original instant when the date was not changed
      reference: c.reference !== undefined ? c.reference : p.reference,
      notes: `Corrected payment (was ${(num(p.amount_cents) / 100).toFixed(2)}): ${reason}`,
      deliverySheetId: p.delivery_sheet_id, deliveryStopId: p.delivery_stop_id, kind: p.kind,
      status: 'Confirmed',
    });
    resultId = fresh.id;
  } else {
    await t.query(
      `UPDATE payments
       SET customer_id = $2, invoice_id = $3,
           payment_date = COALESCE($4::timestamptz, payment_date),
           method = $5, reference = $6
       WHERE id = $1`,
      [paymentId, customerId, invoiceId, (c.paymentDate && /^\d{4}-\d{2}-\d{2}$/.test(c.paymentDate) ? `${c.paymentDate}T12:00:00-05:00` : paymentInstant(c.paymentDate)), c.method ?? p.method,
       c.reference !== undefined ? c.reference : p.reference],
    );
  }

  await audit(t, actor, 'adjust', 'Payment', resultId, p.reference ?? paymentId, {
    reason, before, changes: c, replacedPaymentId: resultId !== paymentId ? paymentId : null,
  });
  return { paymentId: resultId };
}
