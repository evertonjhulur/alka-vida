/**
 * Make a fully discounted order complimentary (Everton, 7 Dec 2026).
 *
 * SO-001401, a 5-gallon given to Alka Lyfe, was entered with a 100% discount
 * instead of as complimentary water, so their weekly invoice charged it and
 * then discounted it, and it was missing from the Complimentary report.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { createInvoice, getInvoiceLedger } from '../src/services/invoices.ts';
import { makeComplimentary } from '../src/services/makecomplimentary.ts';
import { complimentaryReport } from '../src/services/complimentary.ts';
import { renderInvoicePdf } from '../src/services/documents.ts';

let f: Fixture;
before(async () => { f = await setupFixture(); });
after(async () => f.close());

/** A collected order with one line, delivered in full. */
async function order(no: string, product: 'cased' | 'five', qty: number, price: number,
  disc: { pct?: number; fixed?: number } = {}) {
  const o = await f.db.one<{ id: string }>(
    `INSERT INTO customer_orders (customer_id, order_number, status, delivery_mode, order_date, fulfilled_on,
                                  discount_percent, discount_fixed_cents)
     VALUES ($1,$2,'Delivered','Pickup','2026-12-01','2026-12-01',$3,$4) RETURNING id`,
    [f.otherCustomerId, no, disc.pct ?? 0, disc.fixed ?? 0]);
  const cased = product === 'cased';
  await f.db.query(
    `INSERT INTO order_line_items (order_id, product_id, cases, loose_bottles, total_bottles,
       price_per_case_cents, price_per_bottle_cents, delivered_cases, delivered_loose, delivered_total)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$3,$4,$5)`,
    [o.id, cased ? f.casedProductId : f.fiveGalProductId, cased ? qty : 0, cased ? 0 : qty,
     cased ? qty * 24 : qty, cased ? price : 0, cased ? 0 : price]);
  return o.id;
}

const line = (orderId: string, ref: string, product: string, cases: number, loose: number, price: number) => ({
  productId: product, cases, looseBottles: loose,
  pricePerCaseCents: cases ? price : 0, pricePerBottleCents: loose ? price : 0,
  orderId, reference: ref, deliveredOn: '2026-12-01',
});

describe('make a fully discounted order complimentary', () => {
  test('on a weekly invoice: shown complimentary, discount comes off, total unchanged, on the report', async () => {
    const free = await order('SO-MC-1', 'five', 1, 52174, { pct: 100 });
    const paid = await order('SO-MC-2', 'cased', 7, 84700);
    const inv = await createInvoice(f.db, null, {
      customerId: f.otherCustomerId, orderIds: [free, paid],
      lines: [line(free, 'SO-MC-1', f.fiveGalProductId, 0, 1, 52174), line(paid, 'SO-MC-2', f.casedProductId, 7, 0, 84700)],
      discountFixedCents: 52174, discountStatus: 'Approved',
      invoiceDate: '2026-12-06', cycle: 'Weekly', periodFrom: '2026-11-30', periodTo: '2026-12-06',
    });
    const before = await getInvoiceLedger(f.db, inv.id);

    const plan = await makeComplimentary(f.db, f.admin, free, { dryRun: true });
    assert.equal(plan.valueCents, 52174);
    assert.deepEqual(plan.invoices.map((i) => [i.discountBeforeCents, i.discountAfterCents]), [[52174, 0]]);
    const still = await f.db.one<{ complimentary: boolean }>(`SELECT complimentary FROM order_line_items WHERE order_id = $1`, [free]);
    assert.equal(still.complimentary, false, 'a dry run changes nothing');

    await assert.rejects(makeComplimentary(f.db, f.office, free, { reason: 'Goodwill' }), 'administrators only');
    await assert.rejects(makeComplimentary(f.db, f.admin, free, { reason: '  ' }), /say why/);

    await makeComplimentary(f.db, f.admin, free, { reason: 'Goodwill: 5-gallon for their office' });

    const after_ = await getInvoiceLedger(f.db, inv.id);
    assert.equal(after_!.grandTotalCents, before!.grandTotalCents, 'the total does not change');
    const head = await f.db.one<{ subtotal_cents: string; discount_amount_cents: string }>(
      `SELECT subtotal_cents, discount_amount_cents FROM invoices WHERE id = $1`, [inv.id]);
    assert.equal(Number(head.discount_amount_cents), 0);
    assert.equal(Number(head.subtotal_cents), 7 * 84700);
    const lines = await f.db.query<{ order_id: string; complimentary: boolean; line_total_cents: string; value_per_bottle_cents: string | null }>(
      `SELECT order_id, complimentary, line_total_cents, value_per_bottle_cents FROM invoice_line_items WHERE invoice_id = $1`, [inv.id]);
    const mine = lines.find((l) => l.order_id === free)!;
    assert.equal(mine.complimentary, true);
    assert.equal(Number(mine.line_total_cents), 0);
    assert.equal(Number(mine.value_per_bottle_cents), 52174);
    assert.equal(lines.find((l) => l.order_id === paid)!.complimentary, false, 'the other order is untouched');

    const o = await f.db.one<{ discount_percent: string; grand_total_cents: string; comp_reason: string }>(
      `SELECT discount_percent, grand_total_cents, comp_reason FROM customer_orders WHERE id = $1`, [free]);
    assert.deepEqual([Number(o.discount_percent), Number(o.grand_total_cents), o.comp_reason],
      [0, 0, 'Goodwill: 5-gallon for their office']);

    const report = await complimentaryReport(f.db, '2026-12-01', '2026-12-31', f.otherCustomerId);
    const item = (report as unknown as { items: Array<{ orderNumber: string; valueCents: number; approvedBy: string | null; invoiceNumber: string | null }> })
      .items.find((i) => i.orderNumber === 'SO-MC-1');
    assert.ok(item, 'it is on the Complimentary report');
    assert.equal(item.valueCents, 52174);
    assert.equal(item.approvedBy, 'Admin');

    const pdf = await renderInvoicePdf(f.db, inv.id);
    assert.equal(pdf.pdf.subarray(0, 5).toString('latin1'), '%PDF-');

    await assert.rejects(makeComplimentary(f.db, f.admin, free, { reason: 'Goodwill' }), /already complimentary/,
      'only once');
  });

  test('its own invoice, discounted 100%: no discount left, total stays nothing', async () => {
    const free = await order('SO-MC-3', 'cased', 2, 120000, { pct: 100 });
    const inv = await createInvoice(f.db, null, {
      customerId: f.otherCustomerId, orderIds: [free],
      lines: [{ productId: f.casedProductId, cases: 2, looseBottles: 0, pricePerCaseCents: 120000, pricePerBottleCents: 0 }],
      discountPercent: 100, discountStatus: 'Approved',
    });
    await makeComplimentary(f.db, f.admin, free, { reason: 'Samples & promotion' });
    const head = await f.db.one<{ discount_amount_cents: string; discount_percent: string; grand_total_cents: string }>(
      `SELECT discount_amount_cents, discount_percent, grand_total_cents FROM invoices WHERE id = $1`, [inv.id]);
    assert.deepEqual([Number(head.discount_amount_cents), Number(head.discount_percent), Number(head.grand_total_cents)], [0, 0, 0]);
  });

  test('not discounted in full, or discount still waiting: refused, nothing changes', async () => {
    const part = await order('SO-MC-4', 'cased', 2, 120000, { pct: 50 });
    await assert.rejects(makeComplimentary(f.db, f.admin, part, { reason: 'Goodwill' }), /discounted in full/);
    const waiting = await order('SO-MC-5', 'cased', 1, 120000, { pct: 100 });
    await f.db.query(`UPDATE customer_orders SET discount_status = 'Pending' WHERE id = $1`, [waiting]);
    await assert.rejects(makeComplimentary(f.db, f.admin, waiting, { reason: 'Goodwill' }), /decide it first/);
    const fixedInFull = await order('SO-MC-6', 'cased', 1, 120000, { fixed: 120000 });
    const plan = await makeComplimentary(f.db, f.admin, fixedInFull, { dryRun: true });
    assert.equal(plan.notInvoicedYet, true, 'a weekly order not invoiced yet can still be made complimentary');
  });
});
