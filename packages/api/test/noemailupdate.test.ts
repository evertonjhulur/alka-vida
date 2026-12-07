/**
 * A customer with no email (blank, or "No Email" from the upload) can still
 * have their details updated, and new customers may be added without one
 * for now (Everton, 4 Dec 2026).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { createCustomer, updateCustomer } from '../src/services/customers.ts';

let f: Fixture;
before(async () => { f = await setupFixture(); });
after(async () => f.close());

test('updating a customer with no email works', async () => {
  const id = (await f.db.one<{ id: string }>(
    `INSERT INTO customers (name, phone, email, price_tier_id) VALUES ('Tony (Indian)','876-000-1111','No Email',$1) RETURNING id`, [f.tierId])).id;
  await updateCustomer(f.db, f.office, id, { name: 'Tony (Indian)', phone: '876-000-2222', email: '' } as never);
  const c = await f.db.one<{ phone: string; email: string }>(`SELECT phone, email FROM customers WHERE id = $1`, [id]);
  assert.deepEqual([c.phone, c.email], ['876-000-2222', '']);
});

test('a new customer can be added without an email, with a warning', async () => {
  const r = await createCustomer(f.db, f.office, { name: 'New', phone: '876-000-3333', email: '' } as never);
  assert.ok(r.id);
  assert.ok(r.warnings.some((w) => /No email/.test(w)));
});
