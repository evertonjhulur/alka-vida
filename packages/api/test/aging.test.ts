/**
 * The aged schedule behind the dashboard's Money owed (Everton, 27 Oct 2026),
 * and voided invoices kept out of every age.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { recordPastDelivery } from '../src/services/counter.ts';
import { recordPayment } from '../src/services/payments.ts';
import { voidInvoice } from '../src/services/invoices.ts';
import { agingSchedule, dashboard } from '../src/services/reports.ts';
import { businessToday } from '../src/services/core.ts';
import { addDays } from '@alka/shared';

let f: Fixture;
before(async () => {
  f = await setupFixture();
  await f.db.query(`INSERT INTO finished_goods_stock (product_id, quantity_on_hand) VALUES ($1, 1000)
                    ON CONFLICT (product_id) DO UPDATE SET quantity_on_hand = 1000`, [f.casedProductId]);
});
after(async () => { await f.close(); });

const sale = async (daysAgo: number, cases = 1) => (await recordPastDelivery(f.db, f.admin, {
  customerId: f.customerId, deliveredOn: addDays(businessToday(), -daysAgo), how: 'Delivered',
  lines: [{ productId: f.casedProductId, cases }],
} as never)).invoiceId as string;

describe('Aged receivables', () => {
  test('buckets by due date, voided invoices left out, credit and net per customer', async () => {
    await f.db.query(`UPDATE customers SET payment_terms = 'Due on receipt' WHERE id = $1`, [f.customerId]);
    const a = await sale(0);      // due today: not yet due
    const b = await sale(10);     // 10 days late
    const c = await sale(45);     // 45 days late
    const d = await sale(90);     // 90 days late
    const v = await sale(20);     // voided below
    await f.db.query(`UPDATE invoices SET due_date = invoice_date WHERE id = ANY($1::uuid[])`, [[a, b, c, d, v]]);
    await voidInvoice(f.db, f.admin, v, { reason: 'test' });
    await recordPayment(f.db, f.office, { customerId: f.customerId, amountCents: 10_000, method: 'Cash' } as never);

    const r = await agingSchedule(f.db);
    const one = 138_000; // 1 case x 1,200.00 + 15% GCT
    assert.equal(r.totals.currentCents, one);
    assert.equal(r.totals.d30Cents, one);
    assert.equal(r.totals.d60Cents, one);
    assert.equal(r.totals.d90Cents, one);
    assert.ok(!r.invoices.some((i) => i.invoiceId === v), 'the voided invoice is not owed');
    const me = r.customers.find((x) => x.customerId === f.customerId)!;
    assert.equal(me.openCents, 4 * one);
    assert.equal(me.creditCents, -10_000, 'money on account not yet applied');
    assert.equal(me.netCents, 4 * one - 10_000);
    assert.equal(r.invoices.find((i) => i.invoiceId === d)!.daysLate, 90);

    const dash = await dashboard(f.db);
    assert.equal(dash.aging.totalCents, 4 * one, 'the dashboard leaves the voided invoice out too');
    assert.equal(dash.aging.d90Cents, one);
  });
});

/**
 * As at any day (Everton, 10 Dec 2026): payments by date paid, QuickBooks
 * columns (Current, 1-30, 31-60, 61-90, 91 and over), an invoice voided
 * later still owed on the day, replaced QuickBooks balances never counted.
 */
describe('Aged receivables as at a day', () => {
  test('rebuilds what was owed on an earlier day', async () => {
    const one = 138_000;
    const today = businessToday();
    const ago = (n: number) => addDays(today, -n);
    const C = f.otherCustomerId;
    await f.db.query(`UPDATE customers SET payment_terms = 'Due on receipt' WHERE id = $1`, [C]);
    const sell = async (n: number) => (await recordPastDelivery(f.db, f.admin, {
      customerId: C, deliveredOn: ago(n), how: 'Delivered',
      lines: [{ productId: f.casedProductId, cases: 1 }],
    } as never)).invoiceId as string;
    const inv1 = await sell(100);
    const inv2 = await sell(50);
    const inv3 = await sell(5);
    const inv4 = await sell(60);   // stands in for a QuickBooks balance later replaced
    await f.db.query(`UPDATE invoices SET due_date = invoice_date WHERE id = ANY($1::uuid[])`, [[inv1, inv2, inv3, inv4]]);
    await f.db.query(`UPDATE invoices SET is_opening_balance = true, created_at = now() - interval '200 days' WHERE id = $1`, [inv4]);

    // inv1 paid in full 30 days ago; 100.00 left on account 3 days ago.
    const p1 = await recordPayment(f.db, f.office, { customerId: C, invoiceId: inv1, amountCents: one, method: 'Cash' } as never);
    const p2 = await recordPayment(f.db, f.office, { customerId: C, amountCents: 10_000, method: 'Bank Transfer' } as never);
    await f.db.query(`UPDATE payments SET payment_date = ($2::date + time '12:00') AT TIME ZONE 'America/Jamaica' WHERE id = $1`, [p1.id, ago(30)]);
    await f.db.query(`UPDATE payments SET payment_date = ($2::date + time '12:00') AT TIME ZONE 'America/Jamaica' WHERE id = $1`, [p2.id, ago(3)]);
    // Voided today: inv2 was still owed on every earlier day; inv4 (replaced) never counts.
    await voidInvoice(f.db, f.admin, inv2, { reason: 'test' });
    await voidInvoice(f.db, f.admin, inv4, { reason: 'replaced' });

    const mine = async (day: string | null) => {
      const r = await agingSchedule(f.db, day);
      return { r, c: r.customers.find((x) => x.customerId === C), list: r.invoices.filter((i) => i.customerId === C) };
    };

    // 40 days ago: inv1 60 days past due, inv2 10 days past due, nothing paid yet.
    let m = await mine(ago(40));
    assert.equal(m.r.live, false);
    assert.equal(m.c!.d60Cents, one, 'inv1, 60 days past due');
    assert.equal(m.c!.d30Cents, one, 'inv2, 10 days past due');
    assert.equal(m.c!.netCents, 2 * one);
    assert.ok(!m.list.some((i) => i.invoiceId === inv4), 'a replaced QuickBooks balance never counts');

    // 10 days ago: inv1 paid (30 days ago), inv2 still owed though voided since.
    m = await mine(ago(10));
    assert.ok(!m.list.some((i) => i.invoiceId === inv1));
    const v = m.list.find((i) => i.invoiceId === inv2)!;
    assert.equal(v.voidedSince, true);
    assert.equal(v.bucket, 'd60');
    assert.equal(m.c!.netCents, one);

    // Yesterday: inv3 now 4 days past due, and the 100.00 on account shows as credit.
    m = await mine(ago(1));
    assert.equal(m.c!.d30Cents, one);
    assert.equal(m.c!.d60Cents, one);
    assert.equal(m.c!.creditCents, -10_000);
    assert.equal(m.c!.netCents, 2 * one - 10_000);

    // Today: the live position, which is the account balance.
    m = await mine(null);
    assert.equal(m.r.live, true);
    const bal = await f.db.one<{ b: string }>(`SELECT balance_cents::text AS b FROM customer_balances WHERE customer_id = $1`, [C]);
    assert.equal(m.c!.netCents, Number(bal.b));
    assert.equal(m.c!.netCents, one - 10_000);
    assert.ok(!m.list.some((i) => i.invoiceId === inv2));

    // An unpaid invoice past 90 days lands in "91 and over".
    const old = await sell(95);
    await f.db.query(`UPDATE invoices SET due_date = invoice_date WHERE id = $1`, [old]);
    m = await mine(null);
    assert.equal(m.list.find((i) => i.invoiceId === old)!.bucket, 'd91');
    assert.equal(m.c!.d91Cents, one);
  });

  test('a day before the app\'s figures start is refused', async () => {
    const r = await agingSchedule(f.db, null);
    assert.ok(r.earliest, 'the opening balance sets the first day');
    await assert.rejects(() => agingSchedule(f.db, addDays(r.earliest!, -1)), /QuickBooks/);
    await assert.rejects(() => agingSchedule(f.db, 'not a day'));
  });

  test('the PDF renders, all and one column', async () => {
    const { renderAgingPdf } = await import('../src/services/agingpdf.ts');
    const all = await renderAgingPdf(f.db, addDays(businessToday(), -10), 'all');
    assert.ok(all.pdf.subarray(0, 4).toString() === '%PDF');
    const d91 = await renderAgingPdf(f.db, null, 'd91');
    assert.match(d91.filename, /d91/);
  });
});
