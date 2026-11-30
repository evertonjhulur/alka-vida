/**
 * Reminders history (Everton, 30 Nov 2026): when each reminder went, how, by
 * whom, whether an order came in, and who was due but never reminded.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { buildServer } from '../src/server.ts';
import { createOrder } from '../src/services/orders.ts';
import { remindersFor, markReminded, reminderHistory, emailReminders } from '../src/services/reminders.ts';
import { setMailSinkForTests } from '../src/services/documents.ts';
import { businessToday } from '../src/services/core.ts';
import { addDays } from '@alka/shared';

let f: Fixture;
const today = businessToday();
const wdOf = (d: string) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${d}T12:00:00Z`).getUTCDay()];

before(async () => {
  f = await setupFixture();
  setMailSinkForTests(() => {});
});
after(async () => { setMailSinkForTests(null); await f.close(); });

describe('reminders history', () => {
  test('the tag on the to-send list carries the time and the sender\'s first name', async () => {
    const day = addDays(today, 7);
    await f.db.query(`UPDATE customers SET delivery_days = ARRAY[$2], whatsapp = '876-555-0199' WHERE id = $1`, [f.customerId, wdOf(day)]);
    const staff = { ...f.office, name: 'Shanice Brown' };
    await markReminded(f.db, staff, f.customerId, day);
    const me = (await remindersFor(f.db, { date: day })).rows.find((r) => r.customerId === f.customerId)!;
    assert.deepEqual(me.remindedBy, ['WhatsApp']);
    assert.equal(me.remindedByName, 'Shanice');
    assert.ok(me.remindedAt && !Number.isNaN(Date.parse(me.remindedAt)));
  });

  test('a day: reminded with time and sender, ordered after, and the due customer never reminded', async () => {
    const day = addDays(today, 14);
    const wd = wdOf(day);
    await f.db.query(`UPDATE customers SET delivery_days = ARRAY[$2], service_emails = true WHERE id = ANY($1::uuid[])`,
      [[f.customerId, f.otherCustomerId], wd]);
    const staff = { ...f.office, name: 'Shanice Brown' };
    await markReminded(f.db, staff, f.customerId, day);
    // The reminder went a minute before the order came in.
    await f.db.query(`UPDATE order_reminders SET sent_at = now() - interval '1 minute' WHERE customer_id = $1 AND for_date = $2`, [f.customerId, day]);
    await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: day, lines: [{ productId: f.casedProductId, cases: 2 }],
    });

    const h = await reminderHistory(f.db, f.office, { from: day, to: day });
    const me = h.rows.find((r) => r.customerId === f.customerId)!;
    assert.equal(me.sends.length, 1);
    assert.equal(me.sends[0].channel, 'WhatsApp');
    assert.equal(me.sends[0].by, 'Shanice Brown');
    assert.equal(me.outcome, 'OrderedAfter');
    assert.ok(me.order?.number);
    const other = h.rows.find((r) => r.customerId === f.otherCustomerId)!;
    assert.equal(other.due, true);
    assert.equal(other.sends.length, 0);
    assert.equal(other.outcome, 'NotYet', 'a day still to come');
    assert.deepEqual(h.senders.map((s) => s.name), ['Shanice Brown']);

    // Emailed too, then sent again on WhatsApp: every send is listed, in order.
    await emailReminders(f.db, f.office, day, [f.otherCustomerId]);
    await markReminded(f.db, f.office, f.otherCustomerId, day);
    const again = (await reminderHistory(f.db, f.office, { from: day, to: day })).rows.find((r) => r.customerId === f.otherCustomerId)!;
    assert.deepEqual(again.sends.map((s) => s.channel), ['Email', 'WhatsApp']);
    assert.equal(again.outcome, 'NoOrder');
  });

  test('a past day: due and never reminded is NotReminded; ordered without one is NoReminderNeeded', async () => {
    const day = addDays(today, -2);
    await f.db.query(`UPDATE customers SET created_at = now() - interval '30 days', delivery_days = ARRAY[$2] WHERE id = ANY($1::uuid[])`,
      [[f.customerId, f.otherCustomerId], wdOf(day)]);
    // An order recorded for that day (entered ahead, its date moved back).
    const o = await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(today, 2), lines: [{ productId: f.casedProductId, cases: 1 }],
    }) as { id: string };
    await f.db.query(`UPDATE customer_orders SET requested_delivery_date = $2::date WHERE id = $1`, [o.id, day]);
    const h = await reminderHistory(f.db, f.office, { from: day, to: day });
    assert.equal(h.rows.find((r) => r.customerId === f.customerId)!.outcome, 'NoReminderNeeded');
    assert.equal(h.rows.find((r) => r.customerId === f.otherCustomerId)!.outcome, 'NotReminded');
  });

  test('one customer over a stretch; bad input is refused clearly; drivers cannot see it', async () => {
    const h = await reminderHistory(f.db, f.office, { from: addDays(today, -5), to: addDays(today, 20), customerId: f.otherCustomerId });
    assert.ok(h.rows.length > 0);
    assert.ok(h.rows.every((r) => r.customerId === f.otherCustomerId));
    assert.ok(h.rows[0].forDate >= h.rows.at(-1)!.forDate, 'newest day first');
    await assert.rejects(reminderHistory(f.db, f.office, { from: addDays(today, 3), to: today }), /before/);
    await assert.rejects(reminderHistory(f.db, f.office, { from: addDays(today, -200), to: today }), /92 days/);
    await assert.rejects(reminderHistory(f.db, f.office, { customerId: 'nope' }), /could not be found/);
    await assert.rejects(reminderHistory(f.db, f.driver, {}));

    const app = await buildServer(f.db);
    const { signToken } = await import('../src/lib/auth.ts');
    const tok = signToken({ id: f.office.id, name: f.office.name, role: 'user', customerId: null });
    const res = await app.inject({ method: 'GET', url: `/api/reminders/history?from=${today}&to=${today}`, headers: { authorization: `Bearer ${tok}` } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().from, today);
    const bad = await app.inject({ method: 'GET', url: '/api/reminders/history?from=2026-13-45', headers: { authorization: `Bearer ${tok}` } });
    assert.equal(bad.statusCode, 400);
    await app.close();
  });
});
