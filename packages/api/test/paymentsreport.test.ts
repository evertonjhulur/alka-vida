/**
 * The Payments report (Everton, 8 Dec 2026): what money came in, when and
 * how. Driver cash counts on the day of the delivery; one line per payment;
 * reversed payments, opening credits and rounding are left out; money still
 * with a driver on a round not settled yet is shown apart.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { createOrder } from '../src/services/orders.ts';
import { markStop } from '../src/services/delivery.ts';
import { settleRoute } from '../src/services/settlement.ts';
import { receivePayment, reversePayment } from '../src/services/payments.ts';
import { paymentsReport } from '../src/services/paymentsreport.ts';
import { renderPaymentsPdf } from '../src/services/paymentspdf.ts';
import { businessToday } from '../src/services/core.ts';
import { addDays } from '@alka/shared';

let f: Fixture;
const today = businessToday();
before(async () => { f = await setupFixture(); });
after(async () => { await f.close(); });

let n = 0;
const customer = async () => (await f.db.one<{ id: string }>(
  `INSERT INTO customers (name, phone, email, price_tier_id, delivery_address, delivery_zone, payment_terms)
   VALUES ($1, '876-555-0100', '', $2, '1 Test Rd, Kingston', 'Kingston', 'Net 30') RETURNING id`,
  [`Payments Report ${++n}`, f.tierId],
)).id;
const TOTAL = 276_000; // 2 cases at $1,200.00 + GCT
const order = (customerId: string, days: number) => createOrder(f.db, f.office, {
  customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(today, days),
  lines: [{ productId: f.casedProductId, cases: 2 }],
});
const stopOf = (orderId: string) => f.db.one<{ id: string; delivery_sheet_id: string }>(
  `SELECT id, delivery_sheet_id FROM delivery_stops WHERE order_id = $1`, [orderId]);

/** Deliver an order and have the driver collect cash for it. */
async function deliverAndCollect(orderId: string) {
  const stop = await stopOf(orderId);
  const r = await markStop(f.db, f.driver, { stopId: stop.id, outcome: 'Delivered' });
  await f.db.query(`UPDATE delivery_stops SET payment_amount_cents = $2, payment_method = 'Cash',
                     payment_received = true WHERE id = $1`, [stop.id, TOTAL]);
  await f.db.query(`INSERT INTO delivery_stop_allocations (stop_id, invoice_id, amount_cents) VALUES ($1,$2,$3)`,
    [stop.id, r.invoiceId, TOTAL]);
  return { stop, invoiceId: r.invoiceId! };
}

describe('Payments report', () => {
  test('office cash, a bank transfer, a driver round and a reversal, counted where and when they came in', async () => {
    const a = await customer();
    const b = await customer();

    // The office takes cash; a customer sends a transfer.
    await receivePayment(f.db, f.office, { customerId: a, amountCents: 50_000, method: 'Cash', paymentDate: today });
    await receivePayment(f.db, f.office, { customerId: b, amountCents: 120_000, method: 'Bank Transfer', reference: 'JMMB 4471', paymentDate: today });
    // A payment made in error and reversed: neither side counts.
    const wrong = await receivePayment(f.db, f.office, { customerId: a, amountCents: 99_900, method: 'Cash', paymentDate: today });
    await reversePayment(f.db, f.admin, wrong.paymentIds[0], 'entered twice');

    // A round on a later day, settled today: counts on the delivery day.
    const o = await order(a, 3);
    const { stop } = await deliverAndCollect(o.id);
    await settleRoute(f.db, f.office, stop.delivery_sheet_id, { actualCashCents: TOTAL });

    const r = await paymentsReport(f.db, today, addDays(today, 3));
    const office = r.lines.filter((l) => l.source === 'Office');
    assert.equal(office.length, 1, 'only the real office cash; the reversed one and its reversal are left out');
    assert.equal(office[0].amountCents, 50_000);
    const transfer = r.lines.find((l) => l.source === 'Transfer')!;
    assert.equal(transfer.amountCents, 120_000);
    assert.equal(transfer.reference, 'JMMB 4471');
    const driver = r.lines.find((l) => l.source === 'Driver')!;
    assert.equal(driver.day, addDays(today, 3), 'on the day of the delivery');
    assert.equal(driver.recordedDay, today, 'written when the round was settled');
    assert.equal(driver.amountCents, TOTAL);
    assert.ok(driver.round, 'names the round');

    assert.equal(r.totals.moneyCents, 50_000 + 120_000 + TOTAL);
    const cash = r.byMethod.find((m) => m.method === 'Cash')!;
    assert.equal(cash.cents, 50_000 + TOTAL);
    assert.deepEqual(r.byDay.map((d) => d.day), [today, addDays(today, 3)]);
    assert.equal(r.byDay[0].byMethod['Bank Transfer'], 120_000);
    assert.equal(r.bySource.find((s) => s.source === 'Driver')!.cents, TOTAL);

    // Only today: the driver's cash is on the delivery day, not here.
    const t = await paymentsReport(f.db, today, today);
    assert.equal(t.totals.moneyCents, 170_000);
    assert.ok(!t.lines.some((l) => l.source === 'Driver'));
  });

  test('a payment spread over two invoices is one line', async () => {
    const c = await customer();
    const o1 = await order(c, 5);
    const o2 = await order(c, 5);
    const one = await deliverAndCollect(o1.id);
    await f.db.query(`UPDATE delivery_stops SET payment_amount_cents = 0, payment_received = false WHERE id = $1`, [one.stop.id]);
    await f.db.query(`DELETE FROM delivery_stop_allocations WHERE stop_id = $1`, [one.stop.id]);
    const two = await deliverAndCollect(o2.id);
    await f.db.query(`UPDATE delivery_stops SET payment_amount_cents = 0, payment_received = false WHERE id = $1`, [two.stop.id]);
    await f.db.query(`DELETE FROM delivery_stop_allocations WHERE stop_id = $1`, [two.stop.id]);

    const day = addDays(today, 6);
    await receivePayment(f.db, f.office, {
      customerId: c, amountCents: 2 * TOTAL, method: 'Cheque', paymentDate: day,
      allocations: [{ invoiceId: one.invoiceId, amountCents: TOTAL }, { invoiceId: two.invoiceId, amountCents: TOTAL }],
    });
    const r = await paymentsReport(f.db, day, day);
    const mine = r.lines.filter((l) => l.customerId === c);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].amountCents, 2 * TOTAL);
    assert.equal(mine[0].against.length, 2);
    assert.ok(mine[0].receiptNumber);

    // That round is not settled: nothing was collected on it, so nothing waits.
    assert.ok(!r.unsettled.some((u) => u.sheetId === one.stop.delivery_sheet_id));
  });

  test('cash still with a driver on a round not settled yet is shown apart', async () => {
    const c = await customer();
    const o = await order(c, 8);
    const { stop } = await deliverAndCollect(o.id);
    const day = addDays(today, 8);
    const r = await paymentsReport(f.db, day, day);
    assert.ok(!r.lines.some((l) => l.customerId === c), 'not a payment until settled');
    const u = r.unsettled.find((x) => x.sheetId === stop.delivery_sheet_id)!;
    assert.equal(u.cents, TOTAL);
    assert.equal(u.stops, 1);

    const pdf = await renderPaymentsPdf(f.db, day, day);
    assert.equal(pdf.pdf.subarray(0, 4).toString(), '%PDF');
    assert.equal(pdf.filename, `payments-${day}.pdf`);
  });

  test('opening credits and rounding are not money in', async () => {
    const c = await customer();
    const day = addDays(today, 10);
    await f.db.query(
      `INSERT INTO payments (customer_id, amount_cents, payment_date, method, status, kind)
       VALUES ($1, 5000, ($2::date + time '12:00') AT TIME ZONE 'America/Jamaica', 'Other', 'Confirmed', 'Opening credit'),
              ($1, 1, ($2::date + time '12:00') AT TIME ZONE 'America/Jamaica', 'Cash', 'Confirmed', 'Rounding')`,
      [c, day]);
    const r = await paymentsReport(f.db, day, day);
    assert.ok(!r.lines.some((l) => l.customerId === c));
  });
});
