/**
 * Sales report: money collected in the period, by payment type
 * (Everton, 10 Dec 2026). Same figures as Reports > Payments.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { recordPayment } from '../src/services/payments.ts';
import { salesReport } from '../src/services/reports.ts';
import { businessToday } from '../src/services/core.ts';
import { addDays } from '@alka/shared';

let f: Fixture;
before(async () => { f = await setupFixture(); });
after(async () => { await f.close(); });

describe('Sales report: money collected', () => {
  test('by payment type, in the period only', async () => {
    const today = businessToday();
    await recordPayment(f.db, f.office, { customerId: f.customerId, amountCents: 50_000, method: 'Cash' } as never);
    await recordPayment(f.db, f.office, { customerId: f.customerId, amountCents: 20_000, method: 'Cash' } as never);
    await recordPayment(f.db, f.office, { customerId: f.otherCustomerId, amountCents: 120_000, method: 'Bank Transfer' } as never);
    const old = await recordPayment(f.db, f.office, { customerId: f.customerId, amountCents: 99_900, method: 'Cheque' } as never);
    await f.db.query(`UPDATE payments SET payment_date = now() - interval '40 days' WHERE id = $1`, [old.id]);

    const r = await salesReport(f.db, today, today);
    const c = r.collected;
    assert.equal(c.moneyCents, 190_000);
    assert.equal(c.payments, 3);
    const by = Object.fromEntries(c.byMethod.map((m) => [m.method, m]));
    assert.equal(by.Cash.cents, 70_000);
    assert.equal(by.Cash.count, 2);
    assert.equal(by['Bank Transfer'].cents, 120_000);
    assert.equal(by['Bank Transfer'].label, 'Bank transfer');
    assert.ok(!by.Cheque, 'a payment outside the period is not counted');

    const wider = await salesReport(f.db, addDays(today, -60), today);
    assert.equal(wider.collected.moneyCents, 289_900);
  });
});
