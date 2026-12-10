/**
 * One line per delivered order on an invoice that covers several (Everton,
 * 7 Dec 2026). Alka Lyfe's weekly invoice listed every product of every
 * order (22 lines) and customers found it confusing. Now each order is one
 * line with its total, its products underneath as notes.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { createInvoice, getInvoiceLedger } from '../src/services/invoices.ts';
import { renderInvoicePdf } from '../src/services/documents.ts';
import { byOrderGroups } from '../src/services/invoicegroups.ts';

let f: Fixture;
before(async () => { f = await setupFixture(); });
after(async () => f.close());

describe('weekly invoice laid out by order', () => {
  test('lines gather by order and day, in date order; loose lines stand alone', () => {
    const g = byOrderGroups([
      { order_id: 'b', reference: 'SO-2', delivered_on: '2026-12-02', line_total_cents: 100 },
      { order_id: 'a', reference: 'SO-1', delivered_on: '2026-12-01', line_total_cents: 100 },
      { order_id: 'b', reference: 'SO-2', delivered_on: '2026-12-02', line_total_cents: 100 },
      { order_id: 'b', reference: 'SO-2', delivered_on: '2026-12-04', line_total_cents: 100 },
      { order_id: null, reference: null, delivered_on: '2026-12-03', line_total_cents: 100 },
    ], '2026-12-06');
    assert.deepEqual(g.map((x) => [x.reference, x.date, x.lines.length]), [
      ['SO-1', '2026-12-01', 1], ['SO-2', '2026-12-02', 2], [null, '2026-12-03', 1], ['SO-2', '2026-12-04', 1],
    ]);
  });

  test('an invoice of one order with several products stays product by product', async () => {
    const { invoiceOrderGroups } = await import('../src/services/invoicegroups.ts');
    const g = await invoiceOrderGroups(f.db, {
      lines: [
        { order_id: null, reference: null, delivered_on: null, line_total_cents: 96000, product_name: '5 Gallon' },
        { order_id: null, reference: null, delivered_on: null, line_total_cents: 528000, product_name: '1.5L' },
      ],
      invoiceDate: '2026-12-09', discountCents: 0, isCreditNote: false, isOpeningBalance: false,
    });
    assert.equal(g, null);
  });

  test('an invoice of several orders, one discounted, prints with the same totals', async () => {
    const mk = async (no: string, pct: number) => (await f.db.one<{ id: string }>(
      `INSERT INTO customer_orders (customer_id, order_number, status, delivery_mode, discount_percent)
       VALUES ($1,$2,'Delivered','Pickup',$3) RETURNING id`, [f.otherCustomerId, no, pct])).id;
    const a = await mk('SO-BYORD-1', 100);
    const b = await mk('SO-BYORD-2', 0);
    const line = (orderId: string, ref: string, day: string, cases: number) => ({
      productId: f.casedProductId, cases, looseBottles: 0, pricePerCaseCents: 120000, pricePerBottleCents: 0,
      orderId, reference: ref, deliveredOn: day,
    });
    const inv = await createInvoice(f.db, null, {
      customerId: f.otherCustomerId, orderIds: [a, b],
      lines: [line(a, 'SO-BYORD-1', '2026-12-01', 1), line(b, 'SO-BYORD-2', '2026-12-02', 2), line(b, 'SO-BYORD-2', '2026-12-02', 3)],
      discountFixedCents: 120000, discountStatus: 'Approved',
      invoiceDate: '2026-12-06', cycle: 'Weekly', periodFrom: '2026-11-30', periodTo: '2026-12-06',
    });
    const ledger = await getInvoiceLedger(f.db, inv.id);
    assert.equal(ledger!.grandTotalCents, Math.round(600000 * 1.15));
    const doc = await renderInvoicePdf(f.db, inv.id);
    assert.equal(doc.pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  });
});
