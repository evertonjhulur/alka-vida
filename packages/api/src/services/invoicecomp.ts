/**
 * Complimentary on the admin invoice edit (Everton, 9 Dec 2026, prompted by
 * SO-001547): "include complimentary status in the edit invoice feature. So
 * if unchecked, it reverses the complimentary count on the customer
 * allocation and the complimentary report. It would also retroactively
 * correct the order details."
 *
 * The Complimentary report and allowance use are both counted from the
 * ORDER's lines, so charging a line on the invoice alone would leave them
 * wrong. After an admin's edit, for each order and product whose
 * complimentary water came off the invoice and was charged there instead,
 * the matching order lines are charged too, at the price on the invoice:
 * they stop counting against the customer's allowance and leave the
 * Complimentary report, and the order's totals are worked out again.
 *
 * Matched by order, product and kind (allowance / one-off), which invoices
 * copy from the order. A line simply removed from the invoice (not charged)
 * leaves the order alone, as before. Part of one complimentary line charged
 * is refused: untick it all, then change the quantity.
 */
import type { Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { RuleViolation } from '@alka/shared';
import { num, audit } from './core.ts';
import { recomputeTotalsFromLines, closeComplimentaryRequests } from './complimentary.ts';

export interface InvLineSnap {
  order_id: string | null; product_id: string; comp_kind: string | null; complimentary: boolean;
  units: number; price: number;
}

export async function invoiceLineSnapshot(t: Queryable, invoiceId: string): Promise<InvLineSnap[]> {
  return (await t.query<InvLineSnap>(
    // A line names its order only on an invoice covering several; an
    // invoice of one order is linked to it through invoice_orders.
    `SELECT COALESCE(l.order_id,
              (SELECT MIN(io.order_id::text)::uuid FROM invoice_orders io WHERE io.invoice_id = l.invoice_id
               HAVING COUNT(*) = 1)) AS order_id,
            l.product_id, l.comp_kind, l.complimentary,
            CASE WHEN p.bottles_per_case > 0 THEN l.cases ELSE l.loose_bottles END AS units,
            CASE WHEN p.bottles_per_case > 0 THEN l.price_per_case_cents ELSE l.price_per_bottle_cents END AS price
     FROM invoice_line_items l JOIN products p ON p.id = l.product_id
     WHERE l.invoice_id = $1`, [invoiceId],
  )).map((r) => ({ ...r, complimentary: !!r.complimentary, units: num(r.units), price: num(r.price) }));
}

export interface ChargedOnOrder {
  orderId: string; orderNumber: string; product: string; units: number;
  /** Other live invoices of the order that still show it complimentary. */
  alsoOn: string[];
}

/**
 * Charge on the orders what an admin's edit of `invoiceId` charged on the
 * invoice. `before` is the invoice's lines before the edit.
 */
export async function chargeUntickedOnOrders(
  t: Queryable, actor: Actor, invoiceId: string, before: InvLineSnap[], reason: string | null,
): Promise<ChargedOnOrder[]> {
  const after = await invoiceLineSnapshot(t, invoiceId);
  const sum = (rows: InvLineSnap[], f: (r: InvLineSnap) => boolean) => rows.filter(f).reduce((a, r) => a + r.units, 0);

  const keys = new Map<string, { orderId: string; productId: string; kind: string | null }>();
  for (const l of before) {
    if (l.complimentary && l.order_id) keys.set(`${l.order_id}|${l.product_id}|${l.comp_kind ?? ''}`, { orderId: l.order_id, productId: l.product_id, kind: l.comp_kind });
  }
  const out: ChargedOnOrder[] = [];
  const touched = new Set<string>();
  for (const k of keys.values()) {
    const same = (r: InvLineSnap) => r.order_id === k.orderId && r.product_id === k.productId;
    const compBefore = sum(before, (r) => same(r) && r.complimentary && (r.comp_kind ?? '') === (k.kind ?? ''));
    const compAfter = sum(after, (r) => same(r) && r.complimentary && (r.comp_kind ?? '') === (k.kind ?? ''));
    const chargedBefore = sum(before, (r) => same(r) && !r.complimentary);
    const chargedAfter = sum(after, (r) => same(r) && !r.complimentary);
    if (compAfter >= compBefore) continue;            // nothing came off
    if (chargedAfter <= chargedBefore) continue;      // taken off the invoice, not charged: the order is left alone

    const o = await t.one<{ order_number: string }>(`SELECT order_number FROM customer_orders WHERE id = $1`, [k.orderId]);
    const product = (await t.one<{ name: string }>(`SELECT name FROM products WHERE id = $1`, [k.productId])).name;
    if (compAfter > 0) {
      throw new RuleViolation(`part of ${o.order_number}'s complimentary ${product} was charged: untick the whole line to charge it, then change the quantity if needed`);
    }
    // The price it is charged at on the invoice (the largest charged line of it).
    const priced = after.filter((r) => same(r) && !r.complimentary).sort((a, b) => b.units - a.units)[0];
    const lines = await t.query<{ id: string; units: number; bpc: number; value: number }>(
      `SELECT oli.id, p.bottles_per_case AS bpc,
              CASE WHEN p.bottles_per_case > 0 THEN oli.cases ELSE oli.loose_bottles END AS units,
              CASE WHEN p.bottles_per_case > 0 THEN COALESCE(oli.value_per_case_cents, 0) ELSE COALESCE(oli.value_per_bottle_cents, 0) END AS value
       FROM order_line_items oli JOIN products p ON p.id = oli.product_id
       WHERE oli.order_id = $1 AND oli.product_id = $2 AND oli.complimentary
         AND COALESCE(oli.comp_kind, '') = $3
       FOR UPDATE OF oli`, [k.orderId, k.productId, k.kind ?? '']);
    if (lines.length === 0) continue;                 // already charged (e.g. from another of its invoices)
    for (const l of lines) {
      const price = priced?.price ?? num(l.value);
      const cased = num(l.bpc) > 0;
      await t.query(
        `UPDATE order_line_items
         SET complimentary = false, comp_kind = NULL, comp_pending = false, allowance_id = NULL, price_tier = NULL,
             price_per_case_cents = $2, price_per_bottle_cents = $3,
             value_per_case_cents = NULL, value_per_bottle_cents = NULL
         WHERE id = $1`, [l.id, cased ? price : 0, cased ? 0 : price]);
    }
    touched.add(k.orderId);
    const units = lines.reduce((a, l) => a + num(l.units), 0);
    const inv = await t.one<{ invoice_number: string }>(`SELECT invoice_number FROM invoices WHERE id = $1`, [invoiceId]);
    const alsoOn = (await t.query<{ invoice_number: string }>(
      `SELECT DISTINCT i.invoice_number FROM invoice_line_items l JOIN invoices i ON i.id = l.invoice_id
       WHERE (l.order_id = $1 OR (l.order_id IS NULL AND EXISTS (
               SELECT 1 FROM invoice_orders io WHERE io.invoice_id = i.id AND io.order_id = $1)))
         AND l.product_id = $2 AND l.complimentary AND i.id <> $3
         AND NOT i.is_credit_note AND i.lifecycle <> 'Cancelled'
       ORDER BY i.invoice_number`, [k.orderId, k.productId, invoiceId])).map((r) => r.invoice_number);
    await audit(t, actor, 'update', 'CustomerOrder', k.orderId, o.order_number, {
      complimentaryCharged: {
        product, units, kind: k.kind, pricePerUnitCents: priced?.price ?? null,
        onInvoice: inv.invoice_number, reason,
      },
    });
    out.push({ orderId: k.orderId, orderNumber: o.order_number, product, units, alsoOn });
  }
  for (const orderId of touched) {
    await recomputeTotalsFromLines(t, orderId);
    const still = await t.maybeOne(
      `SELECT 1 FROM order_line_items WHERE order_id = $1 AND (complimentary OR comp_pending)`, [orderId]);
    if (!still) await closeComplimentaryRequests(t, actor, orderId, 'Charged by an administrator on the invoice');
  }
  return out;
}
