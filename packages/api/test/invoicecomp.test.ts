/**
 * Complimentary on the admin invoice edit (Everton, 9 Dec 2026, SO-001547):
 * unticking a complimentary line charges it on the invoice AND on its order,
 * so it leaves the Complimentary report and the customer's allowance.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { createOrder, getOrder } from '../src/services/orders.ts';
import { markStop } from '../src/services/delivery.ts';
import { editInvoice, getInvoiceLedger } from '../src/services/invoices.ts';
import { allowanceUsed, complimentaryReport, periodOf, saveAllowance } from '../src/services/complimentary.ts';
import { businessToday } from '../src/services/core.ts';
import { addDays } from '@alka/shared';

let f: Fixture;
before(async () => {
  f = await setupFixture();
  await f.db.query(`INSERT INTO finished_goods_stock (product_id, quantity_on_hand) VALUES ($1, 9000), ($2, 9000)
                    ON CONFLICT (product_id) DO UPDATE SET quantity_on_hand = 9000`, [f.casedProductId, f.fiveGalProductId]);
});
after(async () => { await f.close(); });

const monday = periodOf(addDays(businessToday(), 14), 'Week').from;
let n = 0;
const customer = async () => (await f.db.one<{ id: string }>(
  `INSERT INTO customers (name, phone, email, price_tier_id, delivery_address, delivery_zone, payment_terms)
   VALUES ($1, '876-555-0100', '', $2, '1 Test Rd, Kingston', 'Kingston', 'Net 30') RETURNING id`,
  [`Invoice Comp ${++n}`, f.tierId],
)).id;
async function deliver(orderId: string) {
  const stop = await f.db.one<{ id: string }>(`SELECT id FROM delivery_stops WHERE order_id = $1`, [orderId]);
  const r = await markStop(f.db, f.driver, { stopId: stop.id, outcome: 'Delivered' } as never);
  return r.invoiceId!;
}
type Row = {
  product_id: string; cases: number; loose_bottles: number; price_per_case_cents: string; price_per_bottle_cents: string;
  order_id: string | null; delivered_on: string | null; reference: string | null; complimentary: boolean;
  comp_kind: string | null; comp_reason: string | null; value_per_case_cents: string | null; value_per_bottle_cents: string | null;
};
const invLines = (invoiceId: string) => f.db.query<Row>(
  `SELECT product_id, cases, loose_bottles, price_per_case_cents, price_per_bottle_cents, order_id,
          delivered_on::text AS delivered_on, reference, complimentary, comp_kind, comp_reason,
          value_per_case_cents, value_per_bottle_cents
   FROM invoice_line_items WHERE invoice_id = $1 ORDER BY id`, [invoiceId]);
/** The lines as the edit panel sends them; `charge` unticks the complimentary line of that product at its value. */
async function editLines(invoiceId: string, opts: { charge?: string; remove?: string; chargeUnits?: number } = {}) {
  const rows = await invLines(invoiceId);
  const out: Array<Record<string, unknown>> = [];
  for (const r of rows) {
    if (opts.remove && r.product_id === opts.remove && r.complimentary) continue;
    const base = {
      productId: r.product_id, cases: Number(r.cases), looseBottles: Number(r.loose_bottles),
      pricePerCaseCents: Number(r.price_per_case_cents), pricePerBottleCents: Number(r.price_per_bottle_cents),
      orderId: r.order_id, deliveredOn: r.delivered_on, reference: r.reference,
    };
    const comp = r.complimentary ? {
      complimentary: true, compKind: r.comp_kind, compReason: r.comp_reason,
      valuePerCaseCents: r.value_per_case_cents == null ? null : Number(r.value_per_case_cents),
      valuePerBottleCents: r.value_per_bottle_cents == null ? null : Number(r.value_per_bottle_cents),
    } : {};
    if (opts.charge && r.product_id === opts.charge && r.complimentary) {
      const cased = Number(r.cases) > 0;
      const charged = { ...base, pricePerCaseCents: Number(r.value_per_case_cents ?? 0), pricePerBottleCents: Number(r.value_per_bottle_cents ?? 0) };
      if (opts.chargeUnits) {
        const rest = (cased ? Number(r.cases) : Number(r.loose_bottles)) - opts.chargeUnits;
        out.push({ ...charged, ...(cased ? { cases: opts.chargeUnits } : { looseBottles: opts.chargeUnits }) });
        out.push({ ...base, ...comp, ...(cased ? { cases: rest } : { looseBottles: rest }) });
      } else out.push(charged);
      continue;
    }
    out.push({ ...base, ...comp });
  }
  return out as never;
}
const orderLines = async (orderId: string) => ((await getOrder(f.db, orderId)) as unknown as {
  lines: Array<{ product_id: string; complimentary: boolean; comp_kind: string | null; allowance_id: string | null;
    price_per_case_cents: string; price_per_bottle_cents: string; value_per_bottle_cents: string | null }>;
  grand_total_cents?: string; grandTotalCents?: number;
}).lines;

describe('Unticking complimentary on the invoice', () => {
  test('a one-off is charged on the invoice and the order, and leaves the Complimentary report', async () => {
    const c = await customer();
    const o = await createOrder(f.db, f.admin, {
      customerId: c, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 1),
      lines: [{ productId: f.fiveGalProductId, looseBottles: 2, complimentary: true }, { productId: f.casedProductId, cases: 1 }],
      compReason: 'Goodwill',
    } as never);
    const invoiceId = await deliver(o.id);
    const before = (await getInvoiceLedger(f.db, invoiceId))!;
    const inReport = async () => (await complimentaryReport(f.db, null, null, c)).items.length;
    assert.equal(await inReport(), 1);
    const value = Number((await invLines(invoiceId)).find((l) => l.complimentary)!.value_per_bottle_cents);
    assert.ok(value > 0);

    const r = await editInvoice(f.db, f.admin, invoiceId, { lines: await editLines(invoiceId, { charge: f.fiveGalProductId }), reason: 'Not complimentary after all' });
    assert.equal(r.chargedOnOrders.length, 1);
    assert.equal(r.chargedOnOrders[0].units, 2);

    // The invoice: charged, and up by 2 bottles plus GCT.
    const after_ = (await getInvoiceLedger(f.db, invoiceId))!;
    assert.ok(after_.grandTotalCents > before.grandTotalCents);
    assert.ok(!(await invLines(invoiceId)).some((l) => l.complimentary));
    // The order: charged at the same price, totals worked out again.
    const five = (await orderLines(o.id)).find((l) => l.product_id === f.fiveGalProductId)!;
    assert.equal(five.complimentary, false);
    assert.equal(Number(five.price_per_bottle_cents), value);
    assert.equal(five.value_per_bottle_cents, null);
    const ord = await f.db.one<{ grand_total_cents: string }>(`SELECT grand_total_cents FROM customer_orders WHERE id = $1`, [o.id]);
    assert.equal(Number(ord.grand_total_cents), after_.grandTotalCents, 'order and invoice agree');
    // Off the Complimentary report.
    assert.equal(await inReport(), 0);
    // In the order's history.
    const log = await f.db.maybeOne(`SELECT 1 FROM audit_log WHERE entity_id = $1 AND entity_type = 'CustomerOrder'
                                      AND details::text LIKE '%complimentaryCharged%'`, [o.id]);
    assert.ok(log);
  });

  test('from an allowance: charged, it no longer counts against the allowance', async () => {
    const c = await customer();
    await saveAllowance(f.db, f.admin, c, { basis: 'Units', productId: f.casedProductId, quantity: 10, period: 'Week', reason: 'FOC' });
    const o = await createOrder(f.db, f.office, {
      customerId: c, deliveryMode: 'Delivery', requestedDeliveryDate: monday,
      lines: [{ productId: f.casedProductId, cases: 4 }],
    } as never);
    const l0 = (await orderLines(o.id))[0];
    assert.equal(l0.comp_kind, 'Allowance');
    const allowance = { id: l0.allowance_id!, period: 'Week' as const };
    assert.equal((await allowanceUsed(f.db, allowance, monday)).units, 4);
    const invoiceId = await deliver(o.id);

    await editInvoice(f.db, f.admin, invoiceId, { lines: await editLines(invoiceId, { charge: f.casedProductId }), reason: 'Over their arrangement' });
    assert.equal((await allowanceUsed(f.db, allowance, monday)).units, 0, 'the allowance is free again');
    const l1 = (await orderLines(o.id))[0];
    assert.equal(l1.complimentary, false);
    assert.equal(l1.allowance_id, null);
    assert.ok(Number(l1.price_per_case_cents) > 0);
  });

  test('taken off the invoice (not charged) leaves the order alone; part of a line is refused', async () => {
    const c = await customer();
    const o = await createOrder(f.db, f.admin, {
      customerId: c, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 2),
      lines: [{ productId: f.fiveGalProductId, looseBottles: 3, complimentary: true }, { productId: f.casedProductId, cases: 1 }],
      compReason: 'Donation',
    } as never);
    const invoiceId = await deliver(o.id);

    await assert.rejects(
      editInvoice(f.db, f.admin, invoiceId, { lines: await editLines(invoiceId, { charge: f.fiveGalProductId, chargeUnits: 1 }), reason: 'part' }),
      /untick the whole line/);
    assert.equal((await orderLines(o.id)).find((l) => l.product_id === f.fiveGalProductId)!.complimentary, true, 'nothing changed');

    const r = await editInvoice(f.db, f.admin, invoiceId, { lines: await editLines(invoiceId, { remove: f.fiveGalProductId }), reason: 'not on this bill' });
    assert.equal(r.chargedOnOrders.length, 0);
    assert.equal((await orderLines(o.id)).find((l) => l.product_id === f.fiveGalProductId)!.complimentary, true);
  });

  test('an edit that does not touch complimentary lines changes nothing on the order', async () => {
    const c = await customer();
    const o = await createOrder(f.db, f.admin, {
      customerId: c, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 3),
      lines: [{ productId: f.fiveGalProductId, looseBottles: 1, complimentary: true }, { productId: f.casedProductId, cases: 2 }],
      compReason: 'Goodwill',
    } as never);
    const invoiceId = await deliver(o.id);
    const r = await editInvoice(f.db, f.admin, invoiceId, { lines: await editLines(invoiceId), discountPercent: 5, reason: 'discount' });
    assert.equal(r.chargedOnOrders.length, 0);
    assert.equal((await orderLines(o.id)).find((l) => l.product_id === f.fiveGalProductId)!.complimentary, true);
  });
});
