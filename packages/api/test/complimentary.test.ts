/**
 * Complimentary water (Everton, 24 Nov 2026): allowances on the account,
 * one-offs and giveaways held for an administrator, the report, and the
 * Kool FM advertising offset.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { createOrder, editOrder, getOrder } from '../src/services/orders.ts';
import { counterSale } from '../src/services/counter.ts';
import { markStop, addOrderToSheet } from '../src/services/delivery.ts';
import { reviewApproval } from '../src/services/approvals.ts';
import { getInvoiceLedger } from '../src/services/invoices.ts';
import { recordPayment } from '../src/services/payments.ts';
import { endOfDay } from '../src/services/endofday.ts';
import { salesReport } from '../src/services/reports.ts';
import {
  complimentaryReport, listAllowances, periodOf, removeAllowance, saveAllowance,
} from '../src/services/complimentary.ts';
import { renderComplimentaryPdf } from '../src/services/complimentarypdf.ts';
import { businessToday } from '../src/services/core.ts';
import { addDays } from '@alka/shared';

let f: Fixture;
before(async () => {
  f = await setupFixture();
  await f.db.query(`INSERT INTO finished_goods_stock (product_id, quantity_on_hand) VALUES ($1, 9000), ($2, 9000)
                    ON CONFLICT (product_id) DO UPDATE SET quantity_on_hand = 9000`, [f.casedProductId, f.fiveGalProductId]);
});
after(async () => { await f.close(); });

// A Monday far enough ahead that every day of its week is in the future.
const monday = (() => { const p = periodOf(addDays(businessToday(), 14), 'Week'); return p.from; })();

const linesOf = async (orderId: string) => ((await getOrder(f.db, orderId)) as unknown as {
  lines: Array<{ product_id: string; cases: number; loose_bottles: number; complimentary: boolean; comp_pending: boolean;
    comp_kind: string | null; price_per_case_cents: string; price_per_bottle_cents: string; value_per_case_cents: string | null }>;
}).lines;
const requestFor = (orderId: string) => f.db.maybeOne<{ id: string; payload: { afterTheFact?: boolean } }>(
  `SELECT id, payload FROM approval_requests WHERE request_type = 'Complimentary' AND entity_id = $1 AND status = 'Pending'`, [orderId]);
async function deliver(orderId: string) {
  const stop = await f.db.one<{ id: string }>(`SELECT id FROM delivery_stops WHERE order_id = $1`, [orderId]);
  const r = await markStop(f.db, f.driver, { stopId: stop.id, outcome: 'Delivered' } as never);
  return r.invoiceId!;
}

describe('periods', () => {
  test('a calendar week runs Monday to Sunday; a month is the calendar month', () => {
    assert.deepEqual([periodOf('2026-11-24', 'Week').from, periodOf('2026-11-24', 'Week').to], ['2026-11-23', '2026-11-29']);
    assert.deepEqual([periodOf('2026-11-29', 'Week').from, periodOf('2026-11-29', 'Week').to], ['2026-11-23', '2026-11-29']);
    assert.deepEqual([periodOf('2026-02-10', 'Month').from, periodOf('2026-02-10', 'Month').to], ['2026-02-01', '2026-02-28']);
  });
});

describe('Allowances on the account', () => {
  test('only an administrator sets one, with a reason', async () => {
    await assert.rejects(saveAllowance(f.db, f.office, f.customerId,
      { basis: 'Units', productId: f.casedProductId, quantity: 10, period: 'Week', reason: 'FOC' }));
    await assert.rejects(saveAllowance(f.db, f.admin, f.customerId,
      { basis: 'Units', productId: f.casedProductId, quantity: 10, period: 'Week', reason: ' ' }), /say why/);
  });

  test('within the allowance it is complimentary; over it is charged, with a warning; the next week starts again', async () => {
    await saveAllowance(f.db, f.admin, f.customerId,
      { basis: 'Units', productId: f.casedProductId, quantity: 10, period: 'Week', reason: 'Church FOC arrangement' });

    const a = await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: monday,
      lines: [{ productId: f.casedProductId, cases: 6 }],
    } as never);
    assert.equal(a.grandTotalCents, 0);
    const la = await linesOf(a.id);
    assert.equal(la.length, 1);
    assert.equal(la[0].complimentary, true);
    assert.equal(la[0].comp_kind, 'Allowance');
    assert.equal(Number(la[0].value_per_case_cents), 120_000, 'value = their Corporate price');
    assert.equal(await requestFor(a.id), null, 'no approval needed');

    const b = await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 3),
      lines: [{ productId: f.casedProductId, cases: 7 }],
    } as never);
    const lb = await linesOf(b.id);
    const free = lb.filter((l) => l.complimentary).reduce((s, l) => s + Number(l.cases), 0);
    const charged = lb.filter((l) => !l.complimentary).reduce((s, l) => s + Number(l.cases), 0);
    assert.deepEqual([free, charged], [4, 3]);
    assert.equal(b.grandTotalCents, 3 * 138_000, '3 cases at 1,200 + GCT');
    assert.ok(b.warnings.some((w) => /3 cases of 500ml are over the complimentary allowance this week/.test(w)), b.warnings.join(' | '));

    const c = await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 7),
      lines: [{ productId: f.casedProductId, cases: 2 }],
    } as never);
    assert.equal(c.grandTotalCents, 0, 'a new week: unused allowance lapsed, fresh 10');

    const list = await listAllowances(f.db, f.customerId, addDays(monday, 2));
    assert.equal(list[0].usedUnits, 10);

    // Delivered: the invoice shows it complimentary at nothing.
    const inv = await deliver(a.id);
    assert.equal((await getInvoiceLedger(f.db, inv))!.grandTotalCents, 0);
    const il = await f.db.one<{ complimentary: boolean; line_total_cents: string; value_per_case_cents: string; comp_reason: string }>(
      `SELECT complimentary, line_total_cents, value_per_case_cents, comp_reason FROM invoice_line_items WHERE invoice_id = $1`, [inv]);
    assert.equal(il.complimentary, true);
    assert.equal(Number(il.line_total_cents), 0);
    assert.equal(Number(il.value_per_case_cents), 120_000);
    assert.equal(il.comp_reason, 'Church FOC arrangement');
  });

  test('editing an order works its allowance out again without counting itself twice', async () => {
    const day = addDays(monday, 14);
    const o = await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: day,
      lines: [{ productId: f.casedProductId, cases: 8 }],
    } as never);
    assert.equal(o.grandTotalCents, 0);
    const r = await editOrder(f.db, f.office, o.id, { lines: [{ productId: f.casedProductId, cases: 9 }] });
    assert.equal(r.grandTotalCents, 0, 'still within 10 for the week');
    const r2 = await editOrder(f.db, f.office, o.id, { lines: [{ productId: f.casedProductId, cases: 12 }] });
    assert.equal(r2.grandTotalCents, 2 * 138_000);
  });

  test('a J$ allowance covers whole units of anything up to its value', async () => {
    await saveAllowance(f.db, f.admin, f.otherCustomerId,
      { basis: 'Value', valueCents: 100_000, period: 'Month', reason: 'Staff canteen' });
    const day = addDays(businessToday(), 40);
    const o = await createOrder(f.db, f.office, {
      customerId: f.otherCustomerId, deliveryMode: 'Pickup', requestedDeliveryDate: day,
      lines: [{ productId: f.fiveGalProductId, looseBottles: 3 }],
    } as never);
    const l = await linesOf(o.id);
    assert.deepEqual(l.map((x) => [x.complimentary, Number(x.loose_bottles)]).sort(), [[false, 1], [true, 2]],
      '2 x 450 fit in 1,000; the third is charged');
  });

  test('one allowance per product; removing it leaves orders that used it alone', async () => {
    await assert.rejects(saveAllowance(f.db, f.admin, f.customerId,
      { basis: 'Units', productId: f.casedProductId, quantity: 3, period: 'Month', reason: 'again' }), /already has an allowance/);
    const [a] = await listAllowances(f.db, f.customerId);
    await removeAllowance(f.db, f.admin, f.customerId, a.id);
    assert.equal((await listAllowances(f.db, f.customerId)).length, 0);
    const o = await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 21),
      lines: [{ productId: f.casedProductId, cases: 1 }],
    } as never);
    assert.equal(o.grandTotalCents, 138_000);
  });
});

describe('One-offs and giveaways', () => {
  test('a reason is needed', async () => {
    await assert.rejects(createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 1),
      lines: [{ productId: f.fiveGalProductId, looseBottles: 2, complimentary: true }],
    } as never), /say why the water is complimentary/);
  });

  test('from office staff it is held until approved, then goes on its round complimentary', async () => {
    const o = await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 1),
      lines: [{ productId: f.fiveGalProductId, looseBottles: 2, complimentary: true }, { productId: f.casedProductId, cases: 1 }],
      compReason: 'Event/sponsorship: Hope Gardens fun day',
    } as never);
    assert.equal(o.needsReview, true);
    assert.equal(o.deliveryStopId, null, 'not on a round yet');
    assert.ok(o.warnings.some((w) => /waiting for an administrator/.test(w)));
    const req = await requestFor(o.id);
    assert.ok(req);
    assert.equal(req!.payload.afterTheFact, false);

    // Cannot be put on a round by hand while it waits.
    const sheet = await f.db.one<{ id: string }>(
      `INSERT INTO delivery_sheets (delivery_date, zone) VALUES ($1, 'Kingston') RETURNING id`, [addDays(monday, 1)]);
    await assert.rejects(addOrderToSheet(f.db, f.office, sheet.id, o.id), /complimentary water waiting/);

    await reviewApproval(f.db, f.admin, req!.id, 'Approved');
    const l = await linesOf(o.id);
    const five = l.find((x) => x.product_id === f.fiveGalProductId)!;
    assert.equal(five.complimentary, true);
    assert.equal(five.comp_pending, false);
    assert.equal(Number(five.price_per_bottle_cents), 0);
    const ord = await f.db.one<{ needs_review: boolean; g: string }>(
      `SELECT needs_review, grand_total_cents AS g FROM customer_orders WHERE id = $1`, [o.id]);
    assert.equal(ord.needs_review, false);
    assert.equal(Number(ord.g), 138_000, 'only the case is charged');
    const inv = await deliver(o.id);
    assert.equal((await getInvoiceLedger(f.db, inv))!.grandTotalCents, 138_000);
  });

  test('turned down: charged at the normal price and goes out, or cancelled', async () => {
    const o = await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 2),
      lines: [{ productId: f.fiveGalProductId, looseBottles: 1, complimentary: true }], compReason: 'Goodwill',
    } as never);
    await reviewApproval(f.db, f.admin, (await requestFor(o.id))!.id, 'Rejected');
    const l = await linesOf(o.id);
    assert.equal(l[0].complimentary, false);
    assert.equal(Number(l[0].price_per_bottle_cents), 45_000);
    assert.ok(await f.db.maybeOne(`SELECT 1 FROM delivery_stops WHERE order_id = $1`, [o.id]), 'on its round, charged');

    const c = await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 2),
      lines: [{ productId: f.fiveGalProductId, looseBottles: 1, complimentary: true }], compReason: 'Donation',
    } as never);
    const r = await reviewApproval(f.db, f.admin, (await requestFor(c.id))!.id, 'Rejected', undefined, { cancel: true });
    assert.equal(r.orderCancelled, true);
    assert.equal((await f.db.one<{ s: string }>(`SELECT status AS s FROM customer_orders WHERE id = $1`, [c.id])).s, 'Cancelled');
  });

  test("an administrator's own one-off is complimentary at once", async () => {
    const o = await createOrder(f.db, f.admin, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 3),
      lines: [{ productId: f.fiveGalProductId, looseBottles: 3, complimentary: true }], compReason: 'Samples & promotion: new office',
    } as never);
    assert.equal(o.grandTotalCents, 0);
    assert.equal(o.needsReview, false);
    assert.equal(await requestFor(o.id), null);
  });

  test('an approved one-off stays approved when office staff edit the order', async () => {
    const o = await createOrder(f.db, f.admin, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(monday, 4),
      lines: [{ productId: f.fiveGalProductId, looseBottles: 3, complimentary: true }], compReason: 'Goodwill',
    } as never);
    await editOrder(f.db, f.office, o.id, { lines: [{ productId: f.fiveGalProductId, looseBottles: 2, complimentary: true }] });
    assert.equal(await requestFor(o.id), null);
    await editOrder(f.db, f.office, o.id, { lines: [{ productId: f.fiveGalProductId, looseBottles: 5, complimentary: true }] });
    assert.ok(await requestFor(o.id), 'more than was approved goes back to an administrator');
  });

  test('at the counter it goes out complimentary and is reviewed after; turned down, it is charged', async () => {
    const sale = await counterSale(f.db, f.office, {
      customerId: f.customerId, lines: [{ productId: f.fiveGalProductId, looseBottles: 2, complimentary: true }],
      compReason: 'Samples & promotion: tasting', amountPaidCents: 0, method: 'Cash',
    } as never);
    assert.equal(sale.grandTotalCents, 0);
    const req = await requestFor(sale.orderId);
    assert.equal(req!.payload.afterTheFact, true);
    await reviewApproval(f.db, f.admin, req!.id, 'Rejected');
    assert.equal((await getInvoiceLedger(f.db, sale.invoiceId))!.grandTotalCents, 2 * 51_750, 'charged: 2 x 450 + GCT');
  });
});

describe('Reports and the advertising offset', () => {
  test('the Complimentary report lists what went out, by customer, with its value; the PDF renders', async () => {
    const r = await complimentaryReport(f.db, null, null);
    assert.ok(r.items.length >= 2);
    assert.ok(r.items.every((i) => i.valueCents > 0));
    const church = r.items.find((i) => i.kind === 'Allowance')!;
    assert.equal(church.reason, 'Church FOC arrangement');
    assert.equal(church.approvedBy, 'Admin');
    assert.ok(r.byCustomer.length >= 1);
    const pdf = await renderComplimentaryPdf(f.db, null, null);
    assert.ok(pdf.pdf.subarray(0, 5).toString() === '%PDF-');
    const sales = await salesReport(f.db, null, null);
    assert.ok(sales.complimentary.valueCents > 0);
  });

  test('an advertising offset settles the invoice but is not money collected', async () => {
    const o = await createOrder(f.db, f.admin, {
      customerId: f.otherCustomerId, deliveryMode: 'Pickup', lines: [{ productId: f.casedProductId, cases: 1 }],
    } as never);
    void o;
    const inv = await f.db.one<{ id: string }>(
      `INSERT INTO invoices (invoice_number, customer_id, subtotal_cents, gct_cents, grand_total_cents)
       VALUES ('INV-KOOL', $1, 100000, 15000, 115000) RETURNING id`, [f.otherCustomerId]);
    await recordPayment(f.db, f.office, {
      customerId: f.otherCustomerId, invoiceId: inv.id, amountCents: 115_000, method: 'Advertising offset',
      reference: 'Kool FM airtime',
    } as never);
    assert.equal((await getInvoiceLedger(f.db, inv.id))!.balanceCents, 0);
    const eod = await endOfDay(f.db, businessToday());
    assert.equal(eod.money.offsetCents, 115_000);
    const money = eod.money.payments.filter((p) => p.confirmed && p.method !== 'Advertising offset')
      .reduce((a, p) => a + p.amountCents, 0);
    assert.equal(eod.money.confirmedCents, money, 'collected leaves the offset out');
  });
});
