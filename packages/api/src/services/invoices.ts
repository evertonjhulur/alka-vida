/**
 * Invoices (Section 3, Steps 2/5/6 and Section 5).
 *
 * Two hard rules hold everywhere in this file:
 *
 *  1. An invoice is created ONLY from actual delivered quantities, or from a
 *     counter/pickup sale. Never from requested quantities.
 *
 *  2. amount_paid is NEVER written. It does not exist as a column; it is the
 *     sum of Confirmed payments, exposed by the invoice_ledger view. Every
 *     read of "how much is paid / what is the status" goes through
 *     getInvoiceLedger below - there is no second derivation anywhere.
 */

import { invoiceOrderGroups } from './invoicegroups.ts';
import type { Db, Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { audit, businessToday, nextNumber, requireRole, num, termsDays } from './core.ts';
import type { Cents, InvoiceStatus } from '@alka/shared';
import { computeTotals, computeLineTotal, RuleViolation, GCT_RATE } from '@alka/shared';
import { autoApplyLinked, creditAppliedTo, unusedCredit } from './creditapply.ts';
import { invoiceShipTo } from './deliverto.ts';

export interface InvoiceLineInput {
  productId: string;
  cases: number;
  looseBottles: number;
  pricePerCaseCents: Cents;
  pricePerBottleCents: Cents;
  /** On an invoice covering several deliveries: which one this line is. */
  deliveredOn?: string | null;
  orderId?: string | null;
  reference?: string | null;
  /** Complimentary water (24 Nov 2026): priced at nothing; value = what it would have cost. */
  complimentary?: boolean;
  compKind?: string | null;
  compReason?: string | null;
  valuePerCaseCents?: Cents | null;
  valuePerBottleCents?: Cents | null;
}

export interface InvoiceLedgerRow {
  invoiceId: string;
  invoiceNumber: string;
  customerId: string;
  grandTotalCents: Cents;
  amountPaidCents: Cents;
  balanceCents: Cents;
  status: InvoiceStatus;
  isCreditNote: boolean;
  invoiceDate: string;
  dueDate: string | null;
}

const LEDGER_COLUMNS = `
  invoice_id, invoice_number, customer_id, grand_total_cents,
  amount_paid_cents, balance_cents, status, is_credit_note, invoice_date, due_date`;

const isoDay = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

function toLedgerRow(r: Record<string, unknown>): InvoiceLedgerRow {
  return {
    invoiceId: r.invoice_id as string,
    invoiceNumber: r.invoice_number as string,
    customerId: r.customer_id as string,
    grandTotalCents: num(r.grand_total_cents),
    amountPaidCents: num(r.amount_paid_cents),
    balanceCents: num(r.balance_cents),
    status: r.status as InvoiceStatus,
    isCreditNote: r.is_credit_note as boolean,
    // A DATE arrives as a Date at UTC midnight; its ISO form is the day.
    // String(date) printed it in local time and a day early on the PDF.
    invoiceDate: isoDay(r.invoice_date),
    dueDate: r.due_date ? isoDay(r.due_date) : null,
  };
}

/** THE single way to read an invoice's paid amount and status. */
export async function getInvoiceLedger(
  t: Queryable,
  invoiceId: string,
): Promise<InvoiceLedgerRow | null> {
  const row = await t.maybeOne(
    `SELECT ${LEDGER_COLUMNS} FROM invoice_ledger WHERE invoice_id = $1`, [invoiceId],
  );
  return row ? toLedgerRow(row) : null;
}

/** Open invoices for a customer, oldest first - what a driver can allocate to. */
export async function openInvoicesForCustomer(
  t: Queryable,
  customerId: string,
): Promise<InvoiceLedgerRow[]> {
  const rows = await t.query(
    `SELECT ${LEDGER_COLUMNS} FROM invoice_ledger
     WHERE customer_id = $1 AND NOT is_credit_note
       AND status NOT IN ('Paid','Cancelled')
     ORDER BY invoice_date, invoice_number`,
    [customerId],
  );
  return rows.map(toLedgerRow);
}

/**
 * Create an invoice with the given lines. Shared by delivery invoicing and
 * counter/pickup sales so both use one calculation path.
 */
export async function createInvoice(
  t: Queryable,
  actor: Actor | null,
  args: {
    customerId: string;
    lines: readonly InvoiceLineInput[];
    orderIds?: readonly string[];
    discountPercent?: number;
    discountFixedCents?: Cents;
    gctExempt?: boolean | null;
    discountStatus?: 'Approved' | 'Pending' | 'Rejected';
    dueDate?: string | null;
    notes?: string | null;
    invoiceDate?: string | null;
    cycle?: 'Weekly' | 'Monthly' | null;
    periodFrom?: string | null;
    periodTo?: string | null;
  },
): Promise<{ id: string; invoiceNumber: string; grandTotalCents: Cents }> {
  if (args.lines.length === 0) {
    throw new RuleViolation('cannot create an invoice with no lines');
  }

  const priced = await priceLines(t, args.lines);

  // A discount still pending approval must not reduce what is owed yet
  // (Section 5). The percent is recorded, but the money is calculated at 0%
  // until an Admin approves it.
  const discountStatus = args.discountStatus ?? 'Approved';
  const fixed = Math.max(0, Math.round(Number(args.discountFixedCents) || 0));
  const pct = fixed > 0 ? 0 : (args.discountPercent ?? 0);
  const effectivePct = discountStatus === 'Approved' ? pct : 0;
  const effectiveFixed = discountStatus === 'Approved' ? fixed : 0;
  // GCT follows the customer's exemption unless the caller says otherwise.
  const gctExempt = args.gctExempt ?? (await t.one<{ gct_exempt: boolean }>(
    `SELECT gct_exempt FROM customers WHERE id = $1`, [args.customerId],
  )).gct_exempt;
  const totals = computeTotals(priced, effectivePct, !gctExempt, effectiveFixed);

  const invoiceNumber = await nextNumber(t, 'invoice_number_seq', 'INV');
  const invoice = await t.one<{ id: string }>(
    `INSERT INTO invoices
       (invoice_number, customer_id, invoice_date, due_date, subtotal_cents,
        discount_percent, discount_amount_cents, discount_status,
        gct_cents, grand_total_cents, notes,
        discount_fixed_cents, gct_exempt, cycle, period_from, period_to)
     VALUES ($1,$2,COALESCE($3::date,business_today()),
             COALESCE($4::date, COALESCE($3::date,business_today()) + $17::int),
             $5,$6,$7,$8,$9,$10,$11,
             $12,$13,$14,$15,$16)
     RETURNING id`,
    [invoiceNumber, args.customerId, args.invoiceDate ?? null, args.dueDate ?? null,
     totals.subtotal, pct, totals.discountAmount, discountStatus,
     totals.gct, totals.grandTotal, args.notes ?? null,
     fixed, gctExempt, args.cycle ?? null, args.periodFrom ?? null, args.periodTo ?? null,
     // Every invoice is due on a day (team feedback, 1 Oct 2026, point 5):
     // the customer's terms, "Net 30" = 30 days, cash / on receipt = same day.
     termsDays((await t.one<{ payment_terms: string | null }>(
       `SELECT payment_terms FROM customers WHERE id = $1`, [args.customerId])).payment_terms)],
  );

  await insertLines(t, invoice.id, priced);
  for (const orderId of args.orderIds ?? []) {
    await t.query(
      `INSERT INTO invoice_orders (invoice_id, order_id) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`,
      [invoice.id, orderId],
    );
  }

  await audit(t, actor, 'create', 'Invoice', invoice.id, invoiceNumber, {
    customerId: args.customerId,
    grandTotalCents: totals.grandTotal,
    discountPercent: args.discountPercent ?? 0,
    discountStatus,
  });

  return { id: invoice.id, invoiceNumber, grandTotalCents: totals.grandTotal };
}

interface PricedLine extends InvoiceLineInput { lineTotal: Cents }

async function insertLines(t: Queryable, invoiceId: string, lines: readonly PricedLine[]) {
  for (const l of lines) {
    await t.query(
      `INSERT INTO invoice_line_items
         (invoice_id, product_id, cases, loose_bottles,
          price_per_case_cents, price_per_bottle_cents, line_total_cents,
          delivered_on, order_id, reference,
          complimentary, comp_kind, comp_reason, value_per_case_cents, value_per_bottle_cents)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [invoiceId, l.productId, l.cases, l.looseBottles,
       l.complimentary ? 0 : l.pricePerCaseCents, l.complimentary ? 0 : l.pricePerBottleCents,
       l.complimentary ? 0 : l.lineTotal,
       l.deliveredOn ?? null, l.orderId ?? null, l.reference ?? null,
       !!l.complimentary, l.complimentary ? (l.compKind ?? 'OneOff') : null, l.complimentary ? (l.compReason ?? null) : null,
       l.complimentary ? (l.valuePerCaseCents ?? null) : null, l.complimentary ? (l.valuePerBottleCents ?? null) : null],
    );
  }
}

async function priceLines(
  t: Queryable,
  lines: readonly InvoiceLineInput[],
): Promise<PricedLine[]> {
  const out: PricedLine[] = [];
  for (const l of lines) {
    const product = await t.one<{ bottles_per_case: number }>(
      `SELECT bottles_per_case FROM products WHERE id = $1`, [l.productId],
    );
    // A complimentary line is priced at nothing, whatever it says (24 Nov 2026).
    const free = !!l.complimentary;
    const ppc = free ? 0 : l.pricePerCaseCents;
    const ppb = free ? 0 : l.pricePerBottleCents;
    out.push({
      ...l,
      pricePerCaseCents: ppc,
      pricePerBottleCents: ppb,
      lineTotal: computeLineTotal({
        bottlesPerCase: num(product.bottles_per_case),
        cases: l.cases,
        looseBottles: l.looseBottles,
        pricePerCase: ppc,
        pricePerBottle: ppb,
      }),
    });
  }
  return out;
}

/**
 * Admin-only invoice editing (Section 5).
 *
 * Recalculates the totals. If the edit REDUCES the grand total below what has
 * already been paid, a Credit Note is generated and posted automatically -
 * with NO separate approval, because the Admin's edit is itself the
 * authorisation. If the edit INCREASES the total, the invoice simply carries
 * the new larger balance and no extra document is produced.
 *
 * Always logged with before/after values, whether or not a reason was given.
 */
export async function editInvoice(
  db: Db,
  actor: Actor,
  invoiceId: string,
  changes: {
    lines?: readonly InvoiceLineInput[]; discountPercent?: number;
    discountFixedCents?: Cents; gctExempt?: boolean; reason?: string;
    /** Admins can move the dates too (Everton, 26 Oct 2026). yyyy-mm-dd. */
    invoiceDate?: string | null; dueDate?: string | null;
    /**
     * A balance brought across from QuickBooks (no lines of its own): the
     * amount still owed on it, and its QuickBooks reference (Everton,
     * 27 Oct 2026: "some edits to invoices imported from QuickBooks are
     * necessary").
     */
    openingAmountCents?: Cents; openingReference?: string | null;
  },
): Promise<{ invoice: InvoiceLedgerRow; creditNoteId: string | null; chargedOnOrders: Array<{ orderNumber: string; product: string; units: number; alsoOn: string[] }> }> {
  requireRole(actor, 'admin');
  return db.tx(async (t) => {
    // Complimentary lines unticked here are charged on their orders too
    // (9 Dec 2026), so the Complimentary report and allowances follow.
    const { invoiceLineSnapshot, chargeUntickedOnOrders } = await import('./invoicecomp.ts');
    const before = changes.lines ? await invoiceLineSnapshot(t, invoiceId) : [];
    const r = await editInvoiceIn(t, actor, invoiceId, changes);
    const chargedOnOrders = changes.lines
      ? await chargeUntickedOnOrders(t, actor, invoiceId, before, changes.reason ?? null) : [];
    return { ...r, chargedOnOrders };
  });
}

/**
 * The edit itself, inside a transaction the caller already holds. Used by
 * editInvoice (an admin's own edit) and by a stop correction that changes
 * what was handed over (19 Nov 2026), whose own rules decide who may make it.
 */
export async function editInvoiceIn(
  t: Queryable,
  actor: Actor,
  invoiceId: string,
  changes: Parameters<typeof editInvoice>[3],
): Promise<{ invoice: InvoiceLedgerRow; creditNoteId: string | null }> {
  {
    const before = await getInvoiceLedger(t, invoiceId);
    if (!before) throw new RuleViolation(`invoice ${invoiceId} not found`);
    if (before.isCreditNote) throw new RuleViolation('a credit note cannot be edited');
    if (before.status === 'Cancelled') throw new RuleViolation('this invoice is void and cannot be changed');

    const existing = await t.one<{
      discount_percent: number; customer_id: string; discount_fixed_cents: number; gct_exempt: boolean;
      is_opening_balance: boolean; line_count: number; opening_reference: string | null;
    }>(
      `SELECT discount_percent, customer_id, discount_fixed_cents, gct_exempt, is_opening_balance, opening_reference,
              (SELECT COUNT(*)::int FROM invoice_line_items WHERE invoice_id = invoices.id) AS line_count
       FROM invoices WHERE id = $1`, [invoiceId],
    );

    // The dates. Checked before anything else changes.
    const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));
    if (changes.invoiceDate !== undefined && changes.invoiceDate !== null && !isDay(changes.invoiceDate)) {
      throw new RuleViolation('the invoice date is not a date');
    }
    if (changes.dueDate !== undefined && changes.dueDate !== null && !isDay(changes.dueDate)) {
      throw new RuleViolation('the due date is not a date');
    }
    const newInvoiceDate = changes.invoiceDate || before.invoiceDate;
    const newDueDate = changes.dueDate !== undefined ? (changes.dueDate || null) : before.dueDate;
    if (newDueDate && newDueDate < newInvoiceDate) {
      throw new RuleViolation('the due date cannot be before the invoice date');
    }

    // A balance brought across from QuickBooks has no lines: recalculating
    // it from lines would make it nothing. Only its dates can change (or void it).
    const moneyChange = changes.lines !== undefined || changes.discountPercent !== undefined
      || changes.discountFixedCents !== undefined || changes.gctExempt !== undefined;
    const openingOnly = existing.is_opening_balance && num(existing.line_count) === 0;
    if (openingOnly && moneyChange) {
      throw new RuleViolation('this is a balance brought across from QuickBooks: change its amount instead of products, discount or GCT');
    }
    const openingEdit = changes.openingAmountCents !== undefined || changes.openingReference !== undefined;
    if (openingEdit && !openingOnly) {
      throw new RuleViolation('only a balance brought across from QuickBooks has an amount of its own; change the products on this one');
    }
    let openingAmount: number | null = null;
    if (changes.openingAmountCents !== undefined) {
      openingAmount = Math.round(Number(changes.openingAmountCents));
      if (!Number.isFinite(openingAmount) || openingAmount <= 0) {
        throw new RuleViolation('the amount must be more than nothing; void it if nothing is owed');
      }
    }
    if (changes.lines) {
      if (changes.lines.length === 0) throw new RuleViolation('an invoice needs at least one product; void it instead');
      for (const l of changes.lines) {
        const ok = (n: unknown) => Number.isInteger(Number(n)) && Number(n) >= 0;
        if (!l.productId) throw new RuleViolation('choose the product on every line');
        if (!ok(l.cases) || !ok(l.looseBottles)) throw new RuleViolation('quantities must be whole numbers, not below nothing');
        if (!ok(l.pricePerCaseCents) || !ok(l.pricePerBottleCents)) throw new RuleViolation('prices cannot be below nothing');
      }
    }

    const lines = changes.lines
      ? await priceLines(t, changes.lines)
      : (await t.query<Record<string, unknown>>(
          `SELECT product_id, cases, loose_bottles, price_per_case_cents,
                  price_per_bottle_cents, line_total_cents, delivered_on::text AS delivered_on,
                  order_id, reference, complimentary, comp_kind, comp_reason,
                  value_per_case_cents, value_per_bottle_cents
           FROM invoice_line_items WHERE invoice_id = $1`, [invoiceId],
        )).map((r) => ({
          deliveredOn: (r.delivered_on as string) ?? null,
          orderId: (r.order_id as string) ?? null,
          reference: (r.reference as string) ?? null,
          complimentary: !!r.complimentary,
          compKind: (r.comp_kind as string) ?? null,
          compReason: (r.comp_reason as string) ?? null,
          valuePerCaseCents: r.value_per_case_cents == null ? null : num(r.value_per_case_cents),
          valuePerBottleCents: r.value_per_bottle_cents == null ? null : num(r.value_per_bottle_cents),
          productId: r.product_id as string,
          cases: num(r.cases),
          looseBottles: num(r.loose_bottles),
          pricePerCaseCents: num(r.price_per_case_cents),
          pricePerBottleCents: num(r.price_per_bottle_cents),
          lineTotal: num(r.line_total_cents),
        }));

    const fixed = changes.discountFixedCents !== undefined
      ? Math.max(0, Math.round(Number(changes.discountFixedCents) || 0))
      : (changes.discountPercent !== undefined ? 0 : num(existing.discount_fixed_cents));
    const discountPercent = fixed > 0 ? 0 : (changes.discountPercent ?? num(existing.discount_percent));
    const gctExempt = changes.gctExempt ?? existing.gct_exempt;
    const totals = computeTotals(lines, discountPercent, !gctExempt, fixed);

    if (changes.lines) {
      await t.query(`DELETE FROM invoice_line_items WHERE invoice_id = $1`, [invoiceId]);
      await insertLines(t, invoiceId, lines);
    }

    if (moneyChange) {
      await t.query(
        `UPDATE invoices SET subtotal_cents = $2, discount_percent = $3,
           discount_amount_cents = $4, gct_cents = $5, grand_total_cents = $6,
           discount_fixed_cents = $7, gct_exempt = $8, updated_at = now()
         WHERE id = $1`,
        [invoiceId, totals.subtotal, discountPercent, totals.discountAmount,
         totals.gct, totals.grandTotal, fixed, gctExempt],
      );
    }
    const datesChanged = newInvoiceDate !== before.invoiceDate || newDueDate !== before.dueDate;
    if (datesChanged) {
      await t.query(`UPDATE invoices SET invoice_date = $2::date, due_date = $3::date, updated_at = now() WHERE id = $1`,
        [invoiceId, newInvoiceDate, newDueDate]);
    }
    // A QuickBooks balance: its amount and reference. The reason is kept in
    // the invoice's history (audit), not printed on what the customer sees.
    if (openingEdit) {
      if (openingAmount !== null && openingAmount !== before.grandTotalCents) {
        await t.query(
          `UPDATE invoices SET subtotal_cents = $2, grand_total_cents = $2, gct_cents = 0,
                  discount_amount_cents = 0, discount_percent = 0, discount_fixed_cents = 0, updated_at = now()
           WHERE id = $1`, [invoiceId, openingAmount]);
      }
      if (changes.openingReference !== undefined) {
        const ref = String(changes.openingReference ?? '').trim() || null;
        const old = existing.opening_reference ?? null;
        await t.query(
          `UPDATE invoices SET opening_reference = $2, updated_at = now(),
                  notes = CASE WHEN $3::text IS NOT NULL AND $2::text IS NOT NULL
                               THEN replace(notes, 'QuickBooks invoice ' || $3::text, 'QuickBooks invoice ' || $2::text)
                               ELSE notes END
           WHERE id = $1`, [invoiceId, ref, old]);
      }
    }
    const grandTotal = moneyChange ? totals.grandTotal : openingAmount ?? before.grandTotalCents;

    let creditNoteId: string | null = null;
    const paid = before.amountPaidCents;

    // The edit reduced the bill below what the customer has already paid:
    // post a Credit Note for the difference, approved on the Admin's authority.
    if (grandTotal < paid) {
      const difference = paid - grandTotal;
      const creditNumber = await nextNumber(t, 'invoice_number_seq', 'CN');
      const cn = await t.one<{ id: string }>(
        `INSERT INTO invoices
           (invoice_number, customer_id, invoice_date, subtotal_cents,
            discount_amount_cents, gct_cents, grand_total_cents,
            is_credit_note, credit_status, linked_invoice_id, notes)
         VALUES ($1,$2,business_today(),$3,0,0,$4,true,'Approved',$5,$6)
         RETURNING id`,
        [creditNumber, existing.customer_id, -difference, -difference, invoiceId,
         `Automatic credit note from admin edit of ${before.invoiceNumber}`],
      );
      creditNoteId = cn.id;
      await audit(t, actor, 'create', 'Invoice', cn.id, creditNumber, {
        autoGenerated: true,
        reason: 'invoice edited below amount already paid',
        linkedInvoiceId: invoiceId,
        amountCents: -difference,
        approvalRequired: false,
      });
    }

    const after = await getInvoiceLedger(t, invoiceId);

    // Always logged with before/after, regardless of whether a reason exists.
    await audit(t, actor, 'update', 'Invoice', invoiceId, before.invoiceNumber, {
      reason: changes.reason ?? null,
      gctExempt, discountFixedCents: fixed,
      ...(changes.lines ? { lines: lines.map((l) => ({ productId: l.productId, cases: l.cases, looseBottles: l.looseBottles,
        pricePerCaseCents: l.pricePerCaseCents, pricePerBottleCents: l.pricePerBottleCents })) } : {}),
      before: {
        grandTotalCents: before.grandTotalCents,
        status: before.status,
        amountPaidCents: before.amountPaidCents,
        invoiceDate: before.invoiceDate, dueDate: before.dueDate,
        ...(openingEdit ? { openingReference: existing.opening_reference } : {}),
      },
      after: {
        grandTotalCents: after!.grandTotalCents,
        status: after!.status,
        amountPaidCents: after!.amountPaidCents,
        invoiceDate: after!.invoiceDate, dueDate: after!.dueDate,
        ...(openingEdit ? { openingReference: changes.openingReference ?? existing.opening_reference } : {}),
      },
      creditNoteId,
    });

    return { invoice: after!, creditNoteId };
  }
}

/**
 * Void an invoice or credit note at any stage (Everton, 26 Oct 2026: "delete/
 * void at any stage with reason"). Admin only, reason required.
 *
 * Nothing is deleted - the number stays used and the document stays visible,
 * marked Cancelled, so the numbering has no gaps and the history shows what
 * happened. It stops counting toward what the customer owes. Money paid
 * against it is NOT refunded or lost: it goes back onto their account as
 * credit, to apply to another invoice or refund. Credit notes raised against
 * a voided invoice are voided with it (they would otherwise credit twice),
 * and anything waiting in Needs a decision for it is turned down.
 *
 * This cancels the bill only. Goods, stock and bottles are untouched: for a
 * delivery that never happened, use Undo on the order instead.
 */
export async function voidInvoice(
  db: Db, actor: Actor, invoiceId: string, input: { reason?: string | null },
): Promise<{ invoiceNumber: string; movedToCreditCents: Cents; creditNotesVoided: string[] }> {
  requireRole(actor, 'admin');
  const reason = String(input.reason ?? '').trim();
  if (!reason) throw new RuleViolation('say why it is being voided');
  return db.tx((t) => voidInvoiceIn(t, actor, invoiceId, reason));
}

/** The void itself, inside the caller's transaction (also used by cycles.moveInvoiceToCycle). */
export async function voidInvoiceIn(
  t: Queryable, actor: Actor, invoiceId: string, reason: string,
): Promise<{ invoiceNumber: string; movedToCreditCents: Cents; creditNotesVoided: string[] }> {
  {
    const inv = await t.maybeOne<{ id: string; invoice_number: string; lifecycle: string; is_credit_note: boolean }>(
      `SELECT id, invoice_number, lifecycle, is_credit_note FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
    if (!inv) throw new RuleViolation('that invoice no longer exists');
    if (inv.lifecycle === 'Cancelled') throw new RuleViolation(`${inv.invoice_number} is already void`);
    const why = `Voided by ${actor.name}: ${reason}`;

    const targets: Array<{ id: string; number: string }> = [{ id: inv.id, number: inv.invoice_number }];
    const creditNotesVoided: string[] = [];
    if (!inv.is_credit_note) {
      const cns = await t.query<{ id: string; invoice_number: string }>(
        `SELECT id, invoice_number FROM invoices
         WHERE linked_invoice_id = $1 AND is_credit_note AND lifecycle <> 'Cancelled' FOR UPDATE`, [invoiceId]);
      for (const c of cns) { targets.push({ id: c.id, number: c.invoice_number }); creditNotesVoided.push(c.invoice_number); }
    }

    let movedToCreditCents = 0;
    for (const d of targets) {
      const moved = await t.query<{ id: string; amount_cents: number; status: string }>(
        `UPDATE payments SET invoice_id = NULL WHERE invoice_id = $1 RETURNING id, amount_cents, status`, [d.id]);
      for (const p of moved) {
        if (p.status === 'Confirmed') movedToCreditCents += num(p.amount_cents);
        await audit(t, actor, 'adjust', 'Payment', p.id, p.id, { movedToCredit: true, from: d.number, reason: why });
      }
      await t.query(
        `UPDATE approval_requests SET status = 'Rejected', reviewed_by_id = $2, reviewed_date = now(),
                review_notes = $3
         WHERE entity_id = $1 AND status = 'Pending' AND request_type IN ('Discount','CreditNote')`,
        [d.id, actor.id, why]);
      await t.query(
        `UPDATE invoices SET lifecycle = 'Cancelled', updated_at = now(),
                notes = concat_ws(E'\\n', NULLIF(notes, ''), $2::text) WHERE id = $1`,
        [d.id, d.id === inv.id ? why : `${why} (with ${inv.invoice_number})`]);
      await audit(t, actor, 'update', 'Invoice', d.id, d.number, {
        lifecycle: 'Cancelled', voided: true, reason, ...(d.id === inv.id ? {} : { withInvoice: inv.invoice_number }),
      });
    }
    return { invoiceNumber: inv.invoice_number, movedToCreditCents, creditNotesVoided };
  }
}

/**
 * Raise a credit note (Everton's revisions, 30 Sep 2026: its own screen).
 *
 * For a customer, optionally against one of their invoices, either
 *   - by PRODUCT: lines priced like an invoice, GCT worked out the same way,
 *     for goods returned, short-delivered or damaged; or
 *   - by AMOUNT: a GCT-inclusive figure, split back into its GCT portion so
 *     the tax on the credit is right (unless the customer is GCT-exempt).
 *
 * Stored as a negative invoice (is_credit_note), so it reduces the ONE
 * customer balance exactly as before. A User's credit note is saved at once
 * but does not count until an admin approves it; an admin's counts at once.
 */
export async function createCreditNote(
  db: Db,
  actor: Actor,
  args: {
    invoiceId?: string | null;
    customerId?: string | null;
    amountCents?: Cents | null;
    lines?: readonly InvoiceLineInput[] | null;
    reason: string;
    /** Put the credit on their open invoices now, oldest first (11 Nov 2026). */
    applyToOpenInvoices?: boolean;
  },
): Promise<{ id: string; invoiceNumber: string; approvalRequestId: string | null; totalCents: Cents }> {
  requireRole(actor, 'admin', 'user');
  const reason = (args.reason ?? '').trim();
  if (!reason) throw new RuleViolation('say why the credit is being given');
  const byLines = (args.lines?.length ?? 0) > 0;
  if (!byLines && !(Number(args.amountCents) > 0)) {
    throw new RuleViolation('a credit note needs products or an amount');
  }

  return db.tx(async (t) => {
    let customerId = args.customerId ?? null;
    let linkedNumber: string | null = null;
    let gctExempt = false;
    if (args.invoiceId) {
      const target = await t.maybeOne<{
        customer_id: string; invoice_number: string; is_credit_note: boolean; gct_exempt: boolean;
      }>(
        `SELECT customer_id, invoice_number, is_credit_note, gct_exempt FROM invoices WHERE id = $1`,
        [args.invoiceId],
      );
      if (!target) throw new RuleViolation('that invoice no longer exists');
      if (target.is_credit_note) throw new RuleViolation('a credit note cannot be credited');
      if (customerId && customerId !== target.customer_id) {
        throw new RuleViolation('that invoice belongs to a different customer');
      }
      customerId = target.customer_id;
      linkedNumber = target.invoice_number;
      gctExempt = target.gct_exempt;
    }
    if (!customerId) throw new RuleViolation('choose the customer the credit is for');
    const cust = await t.one<{ gct_exempt: boolean }>(
      `SELECT gct_exempt FROM customers WHERE id = $1`, [customerId],
    );
    if (!args.invoiceId) gctExempt = cust.gct_exempt;

    let subtotal: Cents;
    let gct: Cents;
    let priced: PricedLine[] = [];
    if (byLines) {
      priced = await priceLines(t, args.lines!);
      const totals = computeTotals(priced, 0, !gctExempt);
      subtotal = totals.subtotal;
      gct = totals.gct;
    } else {
      const amount = Math.round(Number(args.amountCents));
      // The amount given is what the customer is credited, GCT included.
      subtotal = gctExempt ? amount : Math.round(amount / (1 + GCT_RATE));
      gct = amount - subtotal;
    }
    const total = subtotal + gct;
    if (total <= 0) throw new RuleViolation('a credit note must be for more than nothing');

    // An Admin's credit note is approved on their own authority; a User's is
    // saved immediately but does not reduce what is owed until approved.
    const isAdmin = actor.role === 'admin';
    const creditStatus = isAdmin ? 'Approved' : 'Pending';

    const number = await nextNumber(t, 'invoice_number_seq', 'CN');
    const cn = await t.one<{ id: string }>(
      `INSERT INTO invoices
         (invoice_number, customer_id, invoice_date, subtotal_cents,
          gct_cents, grand_total_cents, is_credit_note, credit_status,
          linked_invoice_id, notes, gct_exempt)
       VALUES ($1,$2,business_today(),$3,$4,$5,true,$6,$7,$8,$9)
       RETURNING id`,
      [number, customerId,
       isAdmin ? -subtotal : 0, isAdmin ? -gct : 0, isAdmin ? -total : 0,
       creditStatus, args.invoiceId ?? null, reason, gctExempt],
    );
    if (priced.length) await insertLines(t, cn.id, priced);

    let approvalRequestId: string | null = null;
    if (!isAdmin) {
      const req = await t.one<{ id: string }>(
        `INSERT INTO approval_requests
           (request_type, entity_type, entity_id, entity_label, customer_id,
            amount_cents, reason, requested_by_id, payload)
         VALUES ('CreditNote','Invoice',$1,$2,$3,$4,$5,$6,$7)
         RETURNING id`,
        [cn.id, number, customerId, -total, reason, actor.id,
         JSON.stringify({ subtotalCents: -subtotal, gctCents: -gct, totalCents: -total,
           linkedInvoiceNumber: linkedNumber, applyToOpenInvoices: !!args.applyToOpenInvoices })],
      );
      approvalRequestId = req.id;
      await t.query(`UPDATE invoices SET approval_request_id = $2 WHERE id = $1`,
        [cn.id, req.id]);
    }

    await audit(t, actor, 'create', 'Invoice', cn.id, number, {
      isCreditNote: true, creditStatus, linkedInvoiceId: args.invoiceId ?? null,
      amountCents: -total, gctCents: -gct, byProduct: byLines, reason,
    });
    // An admin's counts at once; raised against an invoice, it settles it.
    if (isAdmin && (args.invoiceId || args.applyToOpenInvoices)) {
      await autoApplyLinked(t, actor, cn.id, { toOpenInvoices: !!args.applyToOpenInvoices });
    }

    return { id: cn.id, invoiceNumber: number, approvalRequestId, totalCents: total };
  });
}

/** Every credit note, newest first, for the Credit notes screen. */
export async function listCreditNotes(db: Db, customerId?: string | null) {
  return db.query(
    `SELECT i.id, i.invoice_number, i.invoice_date::text AS invoice_date, i.customer_id,
            c.name AS customer_name, i.grand_total_cents, i.gct_cents, i.credit_status,
            i.notes AS reason, li.invoice_number AS linked_invoice_number,
            i.linked_invoice_id, i.sent_date::text AS sent_date,
            (SELECT COUNT(*)::int FROM invoice_line_items l WHERE l.invoice_id = i.id) AS line_count,
            ar.amount_cents AS pending_amount_cents
     FROM invoices i
     JOIN customers c ON c.id = i.customer_id
     LEFT JOIN invoices li ON li.id = i.linked_invoice_id
     LEFT JOIN approval_requests ar ON ar.id = i.approval_request_id
     WHERE i.is_credit_note AND ($1::uuid IS NULL OR i.customer_id = $1::uuid)
     ORDER BY i.created_at DESC
     LIMIT 300`,
    [customerId ?? null],
  );
}

/** Mark an invoice as sent to the customer. */
export async function markInvoiceSent(db: Db, actor: Actor, invoiceId: string): Promise<void> {
  requireRole(actor, 'admin', 'user');
  await db.tx(async (t) => {
    await t.query(
      `UPDATE invoices SET lifecycle = 'Sent', sent_date = business_today()
       WHERE id = $1 AND lifecycle = 'Open'`, [invoiceId],
    );
    await audit(t, actor, 'update', 'Invoice', invoiceId, invoiceId, { lifecycle: 'Sent' });
  });
}

export async function getInvoiceDetail(db: Db, invoiceId: string) {
  const ledger = await getInvoiceLedger(db, invoiceId);
  if (!ledger) return null;
  const header = await db.one(`SELECT * FROM invoices WHERE id = $1`, [invoiceId]);
  const lines = await db.query(
    `SELECT ili.*, p.name AS product_name, p.bottles_per_case, p.size AS product_size, p.is_bottle_charge,
            p.is_charge, p.charge_unit
     FROM invoice_line_items ili JOIN products p ON p.id = ili.product_id
     WHERE ili.invoice_id = $1`, [invoiceId],
  );
  const payments = await db.query(
    `SELECT id, amount_cents, business_date(payment_date)::text AS payment_date,
            method, status, is_reversal, reference, reverses_payment_id
     FROM payments WHERE invoice_id = $1 ORDER BY payment_date`, [invoiceId],
  );
  // Who it is for, and what it came from. Without these the screen showed a
  // number, some lines and no way to tell whose invoice it was.
  const customer = await db.one(
    `SELECT id, name, email, phone, delivery_address, payment_terms, delivery_zone,
            address_line1, address_line2, city, parish, contact_person
     FROM customers WHERE id = $1`, [ledger.customerId],
  );
  const orders = await db.query(
    `SELECT o.id, o.order_number, o.delivery_mode, o.order_date::text AS order_date,
            o.requested_delivery_date::text AS requested_delivery_date, o.status, o.customer_po
     FROM invoice_orders io JOIN customer_orders o ON o.id = io.order_id
     WHERE io.invoice_id = $1 ORDER BY o.order_number`, [invoiceId],
  );
  // What the invoice page's "What has happened" and "on their account"
  // prompt need: the delivery that raised it, credit notes against it, its
  // own audit trail, and money the customer has paid that is not yet
  // against any invoice.
  const delivery = await db.maybeOne(
    `SELECT ds.zone, ds.delivery_date::text AS delivery_date, ds.driver_name,
            u.name AS driver_user_name,
            st.bottles_delivered_full, st.bottles_empties_picked_up, st.bottles_lost_damaged
     FROM delivery_stops st
     JOIN delivery_sheets ds ON ds.id = st.delivery_sheet_id
     LEFT JOIN users u ON u.id = ds.assigned_driver_id
     WHERE st.invoice_id = $1 LIMIT 1`, [invoiceId],
  );
  const creditNotes = await db.query(
    `SELECT id, invoice_number, grand_total_cents, credit_status, created_at
     FROM invoices WHERE linked_invoice_id = $1 AND is_credit_note ORDER BY created_at`,
    [invoiceId],
  );
  const history = await db.query(
    `SELECT ts, user_name, action, details FROM audit_log
     WHERE entity_type = 'Invoice' AND entity_id = $1 ORDER BY ts`, [invoiceId],
  );
  const onAccount = await db.one<{ cents: number }>(
    `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS cents FROM payments q
     WHERE q.customer_id = $1 AND q.invoice_id IS NULL AND q.status = 'Confirmed'
       AND NOT q.is_reversal AND q.amount_cents > 0
       AND NOT EXISTS (SELECT 1 FROM payments r WHERE r.reverses_payment_id = q.id)`, [ledger.customerId],
  );
  // Credit applied to this invoice, and the customer's credit notes with
  // credit still unused (4 Nov 2026) - or, on a credit note, where it went.
  const creditApplied = ledger.isCreditNote ? [] : await creditAppliedTo(db, invoiceId);
  const creditUnused = ledger.isCreditNote ? [] : await unusedCredit(db, ledger.customerId);
  const appliedFrom = ledger.isCreditNote
    ? await db.query(
      `SELECT a.id, a.invoice_id, inv.invoice_number, a.amount_cents::text AS amount_cents
       FROM credit_applications a JOIN invoices inv ON inv.id = a.invoice_id
       WHERE a.credit_note_id = $1 AND inv.lifecycle <> 'Cancelled' ORDER BY a.created_at`, [invoiceId])
    : [];
  // Where its deliveries went (7 Dec 2026): the order's own address, not
  // always the main one. Empty when nothing on it was delivered.
  const shipTo = ledger.isCreditNote ? [] : await invoiceShipTo(db, invoiceId);
  // One line per order when it covers several (7 Dec 2026): the same
  // grouping the PDF prints, so the page and the PDF never disagree.
  const grouped = await invoiceOrderGroups(db, {
    lines: lines as Array<Record<string, unknown>>, invoiceDate: ledger.invoiceDate,
    discountCents: num((header as { discount_amount_cents?: number }).discount_amount_cents),
    isCreditNote: ledger.isCreditNote,
    isOpeningBalance: !!(header as { is_opening_balance?: boolean }).is_opening_balance,
  });
  const orderGroups = grouped ? {
    discountsOnOrders: grouped.discountsOnOrders,
    groups: grouped.groups.map(({ lines: _lines, ...g }) => g),
  } : null;
  return {
    ...header, ...ledger, lines, payments, customer, orders,
    delivery, creditNotes, history, onAccountCents: Number(onAccount.cents),
    creditApplied, creditUnused, appliedFrom, shipTo, orderGroups,
  };
}
