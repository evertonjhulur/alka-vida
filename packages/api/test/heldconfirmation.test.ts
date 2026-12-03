/**
 * Order confirmations wait for a discount to be decided (Everton, 3 Dec 2026).
 *
 * SO-001480: office staff put a full discount on an order instead of using
 * Complimentary. The customer was emailed a J$0.00 confirmation at once; the
 * discount was then turned down and the order quietly went back to full
 * price. Now the confirmation is held until an administrator decides, and
 * turning a discount down means either "charge the normal price" (the
 * confirmation then goes at full price) or "cancel the order" (nothing goes,
 * since the customer never heard of it).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPgliteDb, type Db } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { seed } from '../src/db/seed.ts';
import { buildServer } from '../src/server.ts';
import { setMailSinkForTests, type MailMessage } from '../src/services/documents.ts';
import { businessToday } from '../src/services/core.ts';
import { addDays } from '@alka/shared';

let db: Db;
let app: Awaited<ReturnType<typeof buildServer>>;
const sent: MailMessage[] = [];
let admin: Record<string, string>;
let office: Record<string, string>;
let customerId = '';
let productId = '';

async function login(email: string, password: string) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  return { authorization: `Bearer ${res.cookies.find((c) => c.name === 'av_session')!.value}`, 'x-alka-request': '1' };
}
const settle = () => new Promise((r) => setTimeout(r, 150));
const mailsFor = (orderNumber: string) => sent.filter((m) => m.subject.includes(orderNumber));

before(async () => {
  db = await createPgliteDb();
  await migrate(db, { quiet: true });
  await seed(db, { quiet: true });
  app = await buildServer(db);
  await app.ready();
  admin = await login('admin@alkavida.jm', 'admin1234');
  office = await login('office@alkavida.jm', 'office1234');
  setMailSinkForTests((m) => { sent.push(m); });
  const c = await db.one<{ id: string }>(
    `SELECT id FROM customers WHERE NOT is_walk_in AND active AND invoice_cycle = 'PerDelivery' ORDER BY name LIMIT 1`);
  customerId = c.id;
  await db.query(`UPDATE customers SET email = 'held.test@gmail.com' WHERE id = $1`, [customerId]);
  const p = await db.one<{ id: string }>(
    `SELECT p.id FROM products p JOIN brands b ON b.id = p.brand_id
     WHERE b.type = 'Owned' AND p.bottles_per_case = 0 AND NOT p.is_bottle_charge AND p.active ORDER BY p.name LIMIT 1`);
  productId = p.id;
  await db.query(`INSERT INTO finished_goods_stock (product_id, quantity_on_hand) VALUES ($1, 900)
                  ON CONFLICT (product_id) DO UPDATE SET quantity_on_hand = 900`, [productId]);
});
after(async () => { setMailSinkForTests(null); await app.close(); await db.close(); });

async function officeOrder(extra: Record<string, unknown>, day = 2) {
  const res = await app.inject({ method: 'POST', url: '/api/orders', headers: office, payload: {
    customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(businessToday(), day),
    lines: [{ productId, looseBottles: 1 }], ...extra } });
  assert.equal(res.statusCode, 200, res.body);
  await settle();
  return res.json() as { id: string; orderNumber: string };
}
async function requestFor(orderId: string, type = 'Discount') {
  return db.one<{ id: string }>(
    `SELECT id FROM approval_requests WHERE entity_id = $1 AND request_type = $2 AND status = 'Pending'`, [orderId, type]);
}
async function decide(id: string, payload: Record<string, unknown>) {
  const res = await app.inject({ method: 'POST', url: `/api/approvals/${id}/review`, headers: admin, payload });
  await settle();
  return res;
}

describe('Order confirmation held while a discount waits', () => {
  test('an ordinary office order is confirmed at once', async () => {
    const o = await officeOrder({});
    assert.equal(mailsFor(o.orderNumber).length, 1);
    assert.match(mailsFor(o.orderNumber)[0].subject, /received/);
  });

  test('held, then charged at the normal price: the confirmation goes at full price', async () => {
    const o = await officeOrder({ discountPercent: 100 });
    assert.equal(mailsFor(o.orderNumber).length, 0, 'nothing to the customer while the discount waits');

    // Office staff cannot send it by hand meanwhile.
    const manual = await app.inject({ method: 'POST', url: `/api/orders/${o.id}/email-confirmation`, headers: office, payload: {} });
    assert.notEqual(manual.statusCode, 200);
    assert.match(manual.body, /waiting for an administrator/);

    const list = await app.inject({ method: 'GET', url: '/api/approvals', headers: admin });
    const row = (list.json() as Array<{ entityId: string; order: { status: string; confirmationSent: boolean } | null }>)
      .find((r) => r.entityId === o.id)!;
    assert.deepEqual(row.order, { status: 'Pending', standing: false, confirmationSent: false });

    const r = await decide((await requestFor(o.id)).id, { decision: 'Rejected' });
    assert.equal(r.statusCode, 200, r.body);
    const m = mailsFor(o.orderNumber);
    assert.equal(m.length, 1, 'the confirmation goes once decided');
    assert.doesNotMatch(m[0].text, /Discount/);
    const ord = await db.one<{ g: string; s: string }>(
      `SELECT grand_total_cents AS g, status AS s FROM customer_orders WHERE id = $1`, [o.id]);
    assert.ok(Number(ord.g) > 0);
    assert.equal(ord.s, 'Pending');
  });

  test('held, then approved: the confirmation goes with the discount', async () => {
    const o = await officeOrder({ discountPercent: 10 }, 3);
    assert.equal(mailsFor(o.orderNumber).length, 0);
    await decide((await requestFor(o.id)).id, { decision: 'Approved' });
    const m = mailsFor(o.orderNumber);
    assert.equal(m.length, 1);
    assert.match(m[0].text, /Discount/);
  });

  test('held, then cancelled: the order is cancelled, off its round, and the customer hears nothing', async () => {
    const o = await officeOrder({ discountPercent: 100 }, 4);
    const r = await decide((await requestFor(o.id)).id, { decision: 'Rejected', cancel: true });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().orderCancelled, true);
    const ord = await db.one<{ s: string }>(`SELECT status AS s FROM customer_orders WHERE id = $1`, [o.id]);
    assert.equal(ord.s, 'Cancelled');
    assert.equal((await db.query(`SELECT 1 FROM delivery_stops WHERE order_id = $1`, [o.id])).length, 0);
    assert.equal(mailsFor(o.orderNumber).length, 0, 'no confirmation and no cancellation email');
    const reqs = await db.query(`SELECT 1 FROM approval_requests WHERE entity_id = $1 AND status = 'Pending'`, [o.id]);
    assert.equal(reqs.length, 0);
  });

  test('a discount added after the customer was confirmed: cancelling tells them', async () => {
    const o = await officeOrder({}, 5);
    assert.equal(mailsFor(o.orderNumber).length, 1);
    const ed = await app.inject({ method: 'PATCH', url: `/api/orders/${o.id}`, headers: office, payload: { discountPercent: 50 } });
    assert.equal(ed.statusCode, 200, ed.body);
    await decide((await requestFor(o.id)).id, { decision: 'Rejected', cancel: true, notes: 'entered in error' });
    const m = mailsFor(o.orderNumber);
    assert.equal(m.length, 2);
    assert.match(m[1].subject, /cancelled/);
  });

  test('complimentary water held for approval: no confirmation until decided', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/orders', headers: office, payload: {
      customerId, deliveryMode: 'Delivery', requestedDeliveryDate: addDays(businessToday(), 6),
      lines: [{ productId, looseBottles: 1, complimentary: true }], compReason: 'Goodwill' } });
    assert.equal(res.statusCode, 200, res.body);
    await settle();
    const o = res.json() as { id: string; orderNumber: string };
    assert.equal(mailsFor(o.orderNumber).length, 0);
    await decide((await requestFor(o.id, 'Complimentary')).id, { decision: 'Approved' });
    assert.equal(mailsFor(o.orderNumber).length, 1);
  });
});
