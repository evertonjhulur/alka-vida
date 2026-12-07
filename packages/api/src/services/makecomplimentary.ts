/**
 * Make a fully discounted order complimentary (Everton, 7 Dec 2026).
 *
 * SO-001401, a 5-gallon given to Alka Lyfe, was entered with a 100% discount
 * instead of through Complimentary water. It went on their weekly invoice as
 * $521.74 with a $521.74 discount, and it was missing from the Complimentary
 * report. An administrator can now put that right after the fact:
 *
 *  - only an order discounted in full (so the money cannot change);
 *  - every charged line becomes a one-off complimentary line, priced at
 *    nothing, with its old price kept as what it was worth (the report's
 *    value), and the order's discount is removed;
 *  - every live invoice it is on is changed the same way, through the
 *    ordinary admin invoice edit (so the before and after are in its
 *    history): its lines for this order become complimentary and the
 *    invoice's discount comes down by the same amount. The invoice total
 *    does not change; if it would, nothing is changed at all;
 *  - it is recorded as approved by the administrator, with the reason, so
 *    the Complimentary report shows who and why.
 *
 * Stock, rounds, bottles and payments are not touched: the goods went out
 * exactly as before; only how they were billed is corrected.
 */

import type { Db, Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { audit, num, requireRole } from './core.ts';
import { RuleViolation } from '@alka/shared';
import { recomputeTotalsFromLines, closeComplimentaryRequests } from './complimentary.ts';
import { editInvoiceIn, getInvoiceLedger } from './invoices.ts';

export interface MakeComplimentaryPlan {
  orderId: string;
  orderNumber: string;
  customerName: string;
  /** What becomes complimentary, and what it was worth (before GCT). */
  lines: Array<{ product: string; quantity: string; valueCents: number }>;
  valueCents: number;
  /** Invoices it is on, and how each changes. The total stays the same. */
  invoices: Array<{
    id: string; number: string; totalCents: number;
    discountBeforeCents: number; discountAfterCents: number;
  }>;
  /** A weekly/monthly customer's order not invoiced yet: its period invoice will show it complimentary. */
  notInvoicedYet: boolean;
}

interface OrderRow {
  id: string; order_number: string; status: string; customer_id: string; customer_name: string;
  discount_percent: string | number | null; discount_fixed_cents: string | number | null;
  discount_status: string | null;
}

interface LineRow {
  id: string; product_name: string; bpc: number; cases: number; loose_bottles: number;
  price_per_case_cents: number; price_per_bottle_cents: number;
}

/** Look at the order and work out what would change. Refuses anything that would change the money. */
async function plan(t: Queryable, orderId: string, lock: boolean): Promise<{
  order: OrderRow; lines: LineRow[]; result: MakeComplimentaryPlan;
  invoiceLines: Map<string, Array<Record<string, unknown>>>;
}> {
  const order = await t.maybeOne<OrderRow>(
    `SELECT o.id, o.order_number, o.status, o.customer_id, c.name AS customer_name,
            o.discount_percent, o.discount_fixed_cents, o.discount_status
     FROM customer_orders o JOIN customers c ON c.id = o.customer_id
     WHERE o.id = $1 ${lock ? 'FOR UPDATE OF o' : ''}`, [orderId]);
  if (!order) throw new RuleViolation('that order no longer exists');
  if (order.status === 'Cancelled') throw new RuleViolation(`${order.order_number} is cancelled`);

  const lines = await t.query<LineRow>(
    `SELECT oli.id, p.name AS product_name, p.bottles_per_case AS bpc, oli.cases, oli.loose_bottles,
            oli.price_per_case_cents, oli.price_per_bottle_cents
     FROM order_line_items oli JOIN products p ON p.id = oli.product_id
     WHERE oli.order_id = $1 AND NOT oli.complimentary
     ORDER BY p.name`, [orderId]);
  const worth = (l: LineRow) => (num(l.bpc) > 0
    ? num(l.cases) * num(l.price_per_case_cents)
    : num(l.loose_bottles) * num(l.price_per_bottle_cents));
  const charged = lines.filter((l) => worth(l) > 0);
  const gross = charged.reduce((s, l) => s + worth(l), 0);
  if (gross === 0) {
    throw new RuleViolation(`nothing on ${order.order_number} is charged: it is already complimentary or at no price`);
  }
  if (order.discount_status === 'Pending') {
    throw new RuleViolation(`the discount on ${order.order_number} is still waiting for an administrator: decide it first`);
  }
  const pct = Number(order.discount_percent ?? 0);
  const fixed = num(order.discount_fixed_cents as number);
  const inFull = order.discount_status !== 'Rejected' && (pct >= 100 || fixed >= gross);
  if (!inFull) {
    throw new RuleViolation(`only an order discounted in full can be made complimentary: ${order.order_number} is not`
      + ' (making part of an order complimentary would change what is owed; change the invoice instead)');
  }

  // The invoices it is on, and this order's lines on each.
  const invoices = await t.query<{
    id: string; invoice_number: string; discount_amount_cents: number; orders_on_it: number;
  }>(
    `SELECT i.id, i.invoice_number, i.discount_amount_cents,
            (SELECT COUNT(*)::int FROM invoice_orders x WHERE x.invoice_id = i.id) AS orders_on_it
     FROM invoices i JOIN invoice_orders io ON io.invoice_id = i.id
     WHERE io.order_id = $1 AND NOT i.is_credit_note AND i.lifecycle <> 'Cancelled'
     ORDER BY i.invoice_date, i.invoice_number`, [orderId]);
  const invoiceLines = new Map<string, Array<Record<string, unknown>>>();
  const planned: MakeComplimentaryPlan['invoices'] = [];
  for (const inv of invoices) {
    const all = await t.query<Record<string, unknown>>(
      `SELECT l.product_id, l.cases, l.loose_bottles, l.price_per_case_cents, l.price_per_bottle_cents,
              l.line_total_cents, l.delivered_on::text AS delivered_on, l.order_id, l.reference,
              l.complimentary, l.comp_kind, l.comp_reason, l.value_per_case_cents, l.value_per_bottle_cents
       FROM invoice_line_items l WHERE l.invoice_id = $1 ORDER BY l.id`, [inv.id]);
    // Lines carry their order on a weekly/monthly invoice; an invoice for
    // this order alone may not, and then every line is this order's.
    const mine = (l: Record<string, unknown>) => !l.complimentary
      && (l.order_id ? String(l.order_id) === orderId : num(inv.orders_on_it) === 1);
    const portion = all.filter(mine).reduce((s, l) => s + num(l.line_total_cents as number), 0);
    if (portion === 0) continue;
    const ledger = await getInvoiceLedger(t, inv.id);
    planned.push({
      id: inv.id, number: inv.invoice_number, totalCents: ledger?.grandTotalCents ?? 0,
      discountBeforeCents: num(inv.discount_amount_cents),
      discountAfterCents: Math.max(0, num(inv.discount_amount_cents) - portion),
    });
    invoiceLines.set(inv.id, all.map((l) => ({ ...l, __mine: mine(l) })));
  }

  const qty = (l: LineRow) => (num(l.bpc) > 0
    ? `${num(l.cases)} ${num(l.cases) === 1 ? 'case' : 'cases'}`
    : `${num(l.loose_bottles)} ${num(l.loose_bottles) === 1 ? 'bottle' : 'bottles'}`);
  return {
    order, lines: charged, invoiceLines,
    result: {
      orderId, orderNumber: order.order_number, customerName: order.customer_name,
      lines: charged.map((l) => ({ product: l.product_name, quantity: qty(l), valueCents: worth(l) })),
      valueCents: gross,
      invoices: planned,
      notInvoicedYet: planned.length === 0,
    },
  };
}

/**
 * Make a fully discounted order complimentary. `dryRun` explains what would
 * change and changes nothing. Administrators only; a reason is required.
 */
export async function makeComplimentary(
  db: Db, actor: Actor, orderId: string, opts: { dryRun?: boolean; reason?: string | null } = {},
): Promise<MakeComplimentaryPlan> {
  requireRole(actor, 'admin');
  if (opts.dryRun) return (await plan(db, orderId, false)).result;
  const reason = (opts.reason ?? '').trim();
  if (!reason) throw new RuleViolation('say why it was complimentary');

  return db.tx(async (t) => {
    const { order, result, invoiceLines } = await plan(t, orderId, true);

    // The order: its charged lines become one-off complimentary water,
    // worth what they were priced at; its discount goes.
    await t.query(
      `UPDATE order_line_items
       SET complimentary = true, comp_pending = false, comp_kind = 'OneOff', allowance_id = NULL,
           price_tier = 'Complimentary',
           value_per_case_cents = price_per_case_cents, value_per_bottle_cents = price_per_bottle_cents,
           price_per_case_cents = 0, price_per_bottle_cents = 0
       WHERE order_id = $1 AND NOT complimentary
         AND (cases * price_per_case_cents + loose_bottles * price_per_bottle_cents) > 0`, [orderId]);
    await t.query(
      `UPDATE customer_orders SET discount_percent = 0, discount_fixed_cents = 0, comp_reason = $2 WHERE id = $1`,
      [orderId, reason]);
    await recomputeTotalsFromLines(t, orderId);

    // Each invoice it is on: the same lines complimentary, the discount down
    // by what they were. The total must come out the same.
    for (const inv of result.invoices) {
      const before = await getInvoiceLedger(t, inv.id);
      const next = (invoiceLines.get(inv.id) ?? []).map((l) => {
        const base = {
          productId: String(l.product_id), cases: num(l.cases as number), looseBottles: num(l.loose_bottles as number),
          deliveredOn: (l.delivered_on as string) ?? null, orderId: (l.order_id as string) ?? null,
          reference: (l.reference as string) ?? null,
        };
        if (l.__mine) {
          return {
            ...base, complimentary: true, compKind: 'OneOff', compReason: reason,
            valuePerCaseCents: num(l.price_per_case_cents as number), valuePerBottleCents: num(l.price_per_bottle_cents as number),
            pricePerCaseCents: 0, pricePerBottleCents: 0,
          };
        }
        return {
          ...base, complimentary: !!l.complimentary, compKind: (l.comp_kind as string) ?? null,
          compReason: (l.comp_reason as string) ?? null,
          valuePerCaseCents: l.value_per_case_cents == null ? null : num(l.value_per_case_cents as number),
          valuePerBottleCents: l.value_per_bottle_cents == null ? null : num(l.value_per_bottle_cents as number),
          pricePerCaseCents: num(l.price_per_case_cents as number), pricePerBottleCents: num(l.price_per_bottle_cents as number),
        };
      });
      await editInvoiceIn(t, actor, inv.id, {
        lines: next as never,
        discountFixedCents: inv.discountAfterCents,
        ...(inv.discountAfterCents === 0 ? { discountPercent: 0 } : {}),
        reason: `${order.order_number} made complimentary (was discounted in full): ${reason}`,
      });
      const after = await getInvoiceLedger(t, inv.id);
      if (!before || !after || after.grandTotalCents !== before.grandTotalCents) {
        throw new RuleViolation(`making ${order.order_number} complimentary would change the total of ${inv.number}; nothing was changed`);
      }
    }

    // On the record as approved by this administrator, with the reason, so
    // the Complimentary report shows who and why.
    await closeComplimentaryRequests(t, actor, orderId, 'replaced: made complimentary by an administrator');
    await t.query(
      `INSERT INTO approval_requests
         (request_type, status, entity_type, entity_id, entity_label, customer_id, amount_cents, reason,
          requested_by_id, reviewed_by_id, reviewed_date, review_notes, payload)
       VALUES ('Complimentary','Approved','CustomerOrder',$1,$2,$3,$4,$5,$6,$6,now(),
               'Made complimentary after the fact (was discounted in full)', $7::jsonb)`,
      [orderId, order.order_number, order.customer_id, result.valueCents, reason, actor.id,
       JSON.stringify({ afterTheFact: true, fromDiscount: true })]);
    await audit(t, actor, 'update', 'CustomerOrder', orderId, order.order_number, {
      madeComplimentary: true, reason, valueCents: result.valueCents,
      invoices: result.invoices.map((i) => ({ number: i.number, discountBeforeCents: i.discountBeforeCents,
        discountAfterCents: i.discountAfterCents })),
    });
    return result;
  });
}
