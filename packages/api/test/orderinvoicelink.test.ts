/**
 * The order number opens its invoice once delivered (Everton, 3 Dec 2026):
 * the order list carries the order's invoice, never a voided one.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPgliteDb, type Db } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { seed } from '../src/db/seed.ts';
import { listOrders } from '../src/services/orders.ts';

let db: Db;
before(async () => { db = await createPgliteDb(); await migrate(db, { quiet: true }); await seed(db, { quiet: true }); });
after(async () => { await db.close(); });

test('listOrders gives the order its invoice, leaving out a voided one', async () => {
  const c = await db.one<{ id: string }>(`SELECT id FROM customers WHERE NOT is_walk_in ORDER BY name LIMIT 1`);
  const o = await db.one<{ id: string }>(
    `INSERT INTO customer_orders (customer_id, order_number, order_date, status, delivery_mode)
     VALUES ($1, 'SO-777001', current_date, 'Delivered', 'Delivery') RETURNING id`, [c.id]);
  const mk = async (num: string, life: string) => (await db.one<{ id: string }>(
    `INSERT INTO invoices (customer_id, invoice_number, invoice_date, subtotal_cents, gct_cents, grand_total_cents, lifecycle)
     VALUES ($1, $2, current_date, 1000, 150, 1150, $3) RETURNING id`, [c.id, num, life])).id;
  const voided = await mk('INV-777001', 'Cancelled');
  await db.query(`INSERT INTO invoice_orders (invoice_id, order_id) VALUES ($1,$2)`, [voided, o.id]);
  let row = (await listOrders(db, { customerId: c.id })).find((r) => (r as { id: string }).id === o.id) as { invoice_id: string | null };
  assert.equal(row.invoice_id, null);
  const good = await mk('INV-777002', 'Sent');
  await db.query(`INSERT INTO invoice_orders (invoice_id, order_id) VALUES ($1,$2)`, [good, o.id]);
  row = (await listOrders(db, { customerId: c.id })).find((r) => (r as { id: string }).id === o.id) as { invoice_id: string | null };
  assert.equal(row.invoice_id, good);
});
