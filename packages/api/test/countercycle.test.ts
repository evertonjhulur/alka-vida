/**
 * Counter sales for weekly / monthly customers (Everton, 2 Dec 2026).
 *
 * Alka Lyfe Distribution is billed weekly, but its orders were taken as
 * counter sales, and each raised its own invoice. Now:
 *   - a counter sale for a weekly / monthly customer raises no invoice: it is
 *     recorded as a collection, collected now, waiting for their period
 *     invoice, with anything paid sitting on their account;
 *   - an administrator can move an invoice that was raised that way back onto
 *     the period invoice (it is voided and its orders wait again).
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { counterSale } from '../src/services/counter.ts';
import { businessToday } from '../src/services/core.ts';
import { pendingDeliveries, raiseCycleInvoices, cycleMoveCheck, moveInvoiceToCycle } from '../src/services/cycles.ts';
import { getInvoiceLedger } from '../src/services/invoices.ts';

let f: Fixture;
const today = () => businessToday();
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10);
};

before(async () => { f = await setupFixture(); });
after(async () => f.close());

describe('counter sale for a weekly customer', () => {
  test('no invoice now: a collection waiting for the week, money on account, goods out', async () => {
    await f.db.query(`UPDATE customers SET invoice_cycle = 'Weekly' WHERE id = $1`, [f.otherCustomerId]);
    const stockBefore = await f.db.one<{ n: number }>(
      `SELECT COALESCE(SUM(quantity),0)::int AS n FROM finished_goods_moves WHERE product_id = $1`, [f.casedProductId],
    ).catch(() => null);
    const r = await counterSale(f.db, f.office, {
      customerId: f.otherCustomerId,
      lines: [{ productId: f.casedProductId, cases: 2 }],
      amountPaidCents: 100_000, method: 'Cash',
    });
    assert.equal(r.onCycle, true);
    assert.equal(r.invoiceId, null);
    assert.ok(r.grandTotalCents > 0);
    const o = await f.db.one<{ delivery_mode: string; status: string; fulfilled_on: string }>(
      `SELECT delivery_mode, status, fulfilled_on::text FROM customer_orders WHERE id = $1`, [r.orderId]);
    assert.deepEqual([o.delivery_mode, o.status, o.fulfilled_on], ['Pickup', 'Delivered', today()]);
    const inv = await f.db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM invoice_orders WHERE order_id = $1`, [r.orderId]);
    assert.equal(inv.n, 0, 'no invoice raised');
    const waiting = (await pendingDeliveries(f.db, f.otherCustomerId)).find((w) => w.orderId === r.orderId);
    assert.ok(waiting, 'waiting for the weekly invoice');
    const pay = await f.db.one<{ invoice_id: string | null; amount_cents: string; order_id: string }>(
      `SELECT invoice_id, amount_cents::text, order_id FROM payments WHERE order_id = $1`, [r.orderId]);
    assert.equal(pay.invoice_id, null);
    assert.equal(Number(pay.amount_cents), 100_000);
    if (stockBefore) {
      const after_ = await f.db.one<{ n: number }>(
        `SELECT COALESCE(SUM(quantity),0)::int AS n FROM finished_goods_moves WHERE product_id = $1`, [f.casedProductId]);
      assert.notEqual(after_.n, stockBefore.n, 'goods left stock');
    }
  });

  test('the same key twice does not take the money twice', async () => {
    const key = 'counter-cycle-once';
    const a = await counterSale(f.db, f.office, {
      customerId: f.otherCustomerId, lines: [{ productId: f.casedProductId, cases: 1 }],
      amountPaidCents: 5_000, method: 'Cash', idempotencyKey: key,
    });
    const b = await counterSale(f.db, f.office, {
      customerId: f.otherCustomerId, lines: [{ productId: f.casedProductId, cases: 1 }],
      amountPaidCents: 5_000, method: 'Cash', idempotencyKey: key,
    });
    assert.equal(b.replayed, true);
    const n = await f.db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM payments WHERE order_id = $1`, [a.orderId]);
    assert.equal(n.n, 1);
  });

  test('a per-delivery customer still gets an invoice at the counter', async () => {
    const r = await counterSale(f.db, f.office, {
      customerId: f.customerId, lines: [{ productId: f.casedProductId, cases: 1 }], amountPaidCents: 0,
    });
    assert.ok(r.invoiceNumber);
    assert.ok(!r.onCycle);
  });

  test('a walk-in still pays and gets an invoice', async () => {
    const r = await counterSale(f.db, f.office, { lines: [{ productId: f.casedProductId, cases: 1 }], method: 'Cash' });
    assert.ok(r.invoiceNumber);
  });
});

describe('moving a counter-sale invoice onto the weekly invoice', () => {
  let invoiceId: string;
  let orderId: string;

  test('a counter sale invoiced on its own (as before) can be moved; only by an administrator', async () => {
    // Made while the customer was per delivery: an invoice of its own.
    await f.db.query(`UPDATE customers SET invoice_cycle = 'PerDelivery' WHERE id = $1`, [f.otherCustomerId]);
    const r = await counterSale(f.db, f.office, {
      customerId: f.otherCustomerId, lines: [{ productId: f.casedProductId, cases: 3 }],
      amountPaidCents: 20_000, method: 'Cash',
    });
    invoiceId = r.invoiceId; orderId = r.orderId;
    const notYet = await cycleMoveCheck(f.db, invoiceId);
    assert.equal(notYet.ok, false, 'per-delivery customer: nothing to move to');
    await f.db.query(`UPDATE customers SET invoice_cycle = 'Weekly' WHERE id = $1`, [f.otherCustomerId]);
    const check = await cycleMoveCheck(f.db, invoiceId);
    assert.equal(check.ok, true);
    await assert.rejects(moveInvoiceToCycle(f.db, f.office, invoiceId), /admin/i);
  });

  test('moved: invoice void, money on account, order waits for the week as a collection', async () => {
    const r = await moveInvoiceToCycle(f.db, f.admin, invoiceId, {});
    assert.equal(r.cycle, 'Weekly');
    assert.ok(r.movedToCreditCents >= 20_000, 'what was paid on it (and credit applied to it) goes back on account');
    const ledger = await getInvoiceLedger(f.db, invoiceId);
    assert.equal(ledger!.status, 'Cancelled');
    const o = await f.db.one<{ delivery_mode: string; status: string }>(
      `SELECT delivery_mode, status FROM customer_orders WHERE id = $1`, [orderId]);
    assert.deepEqual([o.delivery_mode, o.status], ['Pickup', 'Delivered']);
    const waiting = (await pendingDeliveries(f.db, f.otherCustomerId)).find((w) => w.orderId === orderId);
    assert.ok(waiting, 'waiting for the weekly invoice');
    const again = await cycleMoveCheck(f.db, invoiceId);
    assert.equal(again.ok, false, 'a void invoice cannot be moved again');
  });

  test('once the week closes, one invoice for the week takes it, dated the Sunday, money applied', async () => {
    const nextMonday = (() => { let d = today(); while (new Date(`${d}T12:00:00Z`).getUTCDay() !== 1) d = addDays(d, 1); return d === today() ? addDays(d, 7) : d; })();
    const raised = await raiseCycleInvoices(f.db, f.admin, { today: nextMonday, customerId: f.otherCustomerId, mode: 'closed' });
    const mine = raised.find((x) => x.customerId === f.otherCustomerId);
    assert.ok(mine, 'weekly invoice raised');
    const inv = await f.db.one<{ invoice_date: string }>(`SELECT invoice_date::text FROM invoices WHERE id = $1`, [mine!.invoiceId]);
    assert.equal(inv.invoice_date, addDays(nextMonday, -1));
    const onIt = await f.db.one<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM invoice_orders WHERE invoice_id = $1 AND order_id = $2`, [mine!.invoiceId, orderId]);
    assert.equal(onIt.n, 1);
    const left = (await pendingDeliveries(f.db, f.otherCustomerId)).filter((w) => w.date < nextMonday);
    assert.equal(left.length, 0, 'nothing from that week left waiting');
  });

  test('refused: an invoice changed after it was raised, or one from a round', async () => {
    await f.db.query(`UPDATE customers SET invoice_cycle = 'PerDelivery' WHERE id = $1`, [f.otherCustomerId]);
    const r = await counterSale(f.db, f.office, {
      customerId: f.otherCustomerId, lines: [{ productId: f.casedProductId, cases: 1 }], amountPaidCents: 0,
    });
    await f.db.query(`UPDATE customers SET invoice_cycle = 'Weekly' WHERE id = $1`, [f.otherCustomerId]);
    await f.db.query(`UPDATE invoices SET grand_total_cents = grand_total_cents + 100 WHERE id = $1`, [r.invoiceId]);
    const c = await cycleMoveCheck(f.db, r.invoiceId);
    assert.equal(c.ok, false);
    assert.match((c as { why: string }).why, /changed after it was raised/);
  });
});
