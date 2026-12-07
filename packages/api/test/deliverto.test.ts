/**
 * Where each order went (Everton, 7 Dec 2026, using Broken Plate): the Orders
 * list says which address an order goes to, and an invoice's Ship to is the
 * order's own address, not always the main one.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPgliteDb, type Db } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { seed } from '../src/db/seed.ts';
import { listOrders } from '../src/services/orders.ts';
import { getInvoiceDetail } from '../src/services/invoices.ts';
import { renderInvoicePdf } from '../src/services/documents.ts';
import { invoiceShipTo, placeLine } from '../src/services/deliverto.ts';

let db: Db;
let customerId = '';
let alti = '';
let eggs = '';
let productId = '';
before(async () => {
  db = await createPgliteDb(); await migrate(db, { quiet: true }); await seed(db, { quiet: true });
  customerId = (await db.one<{ id: string }>(
    `UPDATE customers SET delivery_address = '1 Barbican Road, Kingston 6', address_label = NULL
      WHERE id = (SELECT id FROM customers WHERE NOT is_walk_in ORDER BY name LIMIT 1) RETURNING id`)).id;
  alti = (await db.one<{ id: string }>(
    `INSERT INTO customer_addresses (customer_id, label, address_line1, city, is_delivery)
     VALUES ($1, 'Alti', '1 Belmont Road', 'Kingston 5', true) RETURNING id`, [customerId])).id;
  eggs = (await db.one<{ id: string }>(
    `INSERT INTO customer_addresses (customer_id, label, address_line1, is_delivery)
     VALUES ($1, 'Eggs And…', '56-58 Lady Musgrave Road', true) RETURNING id`, [customerId])).id;
  productId = (await db.one<{ id: string }>(`SELECT id FROM products ORDER BY name LIMIT 1`)).id;
});
after(async () => { await db.close(); });

let n = 0;
async function order(mode: 'Delivery' | 'Pickup', addressId: string | null) {
  n += 1;
  return (await db.one<{ id: string }>(
    `INSERT INTO customer_orders (customer_id, order_number, order_date, status, delivery_mode, address_id)
     VALUES ($1, $2, current_date, 'Delivered', $3, $4) RETURNING id`,
    [customerId, `SO-88800${n}`, mode, addressId])).id;
}
async function invoice(num: string) {
  return (await db.one<{ id: string }>(
    `INSERT INTO invoices (customer_id, invoice_number, invoice_date, subtotal_cents, gct_cents, grand_total_cents)
     VALUES ($1, $2, current_date, 1000, 150, 1150) RETURNING id`, [customerId, num])).id;
}

test('the Orders list says where each order goes', async () => {
  const main = await order('Delivery', null);
  const toAlti = await order('Delivery', alti);
  const pickup = await order('Pickup', null);
  const rows = await listOrders(db, { customerId }) as Array<{
    id: string; deliver_label: string | null; deliver_address: string | null; deliver_main: boolean | null;
  }>;
  const by = (id: string) => rows.find((r) => r.id === id)!;
  assert.deepEqual([by(main).deliver_label, by(main).deliver_address, by(main).deliver_main],
    [null, '1 Barbican Road, Kingston 6', true]);
  assert.deepEqual([by(toAlti).deliver_label, by(toAlti).deliver_address, by(toAlti).deliver_main],
    ['Alti', '1 Belmont Road, Kingston 5', false]);
  assert.deepEqual([by(pickup).deliver_label, by(pickup).deliver_address, by(pickup).deliver_main],
    [null, null, null], 'a collection goes nowhere');
});

test("an invoice for Alti ships to Alti, not the main address", async () => {
  const o = await order('Delivery', alti);
  const inv = await invoice('INV-888001');
  await db.query(`INSERT INTO invoice_orders (invoice_id, order_id) VALUES ($1,$2)`, [inv, o]);
  const places = await invoiceShipTo(db, inv);
  assert.equal(places.length, 1);
  assert.equal(placeLine(places[0]), 'Alti, 1 Belmont Road, Kingston 5');
  const detail = await getInvoiceDetail(db, inv) as unknown as { shipTo: unknown[] };
  assert.equal(detail.shipTo.length, 1);
  const pdf = await renderInvoicePdf(db, inv);
  assert.equal(pdf.pdf.subarray(0, 5).toString('latin1'), '%PDF-');
});

test('a weekly invoice over two places lists both, main address first', async () => {
  const a = await order('Delivery', null);
  const b = await order('Delivery', eggs);
  const inv = await invoice('INV-888002');
  for (const o of [a, b]) {
    await db.query(
      `INSERT INTO invoice_line_items (invoice_id, product_id, loose_bottles, price_per_bottle_cents, line_total_cents,
                                       order_id, delivered_on, reference)
       VALUES ($1, $2, 1, 500, 500, $3, current_date, 'SO')`, [inv, productId, o]);
  }
  const places = await invoiceShipTo(db, inv);
  assert.deepEqual(places.map((p) => [p.label, p.main, p.orderIds]), [
    [null, true, [a]], ['Eggs And…', false, [b]],
  ]);
  const pdf = await renderInvoicePdf(db, inv);
  assert.ok(pdf.pdf.length > 800);
});

test('a counter sale or opening balance keeps the old Ship to (no places)', async () => {
  const inv = await invoice('INV-888003');
  assert.deepEqual(await invoiceShipTo(db, inv), []);
  const pdf = await renderInvoicePdf(db, inv);
  assert.equal(pdf.pdf.subarray(0, 5).toString('latin1'), '%PDF-');
});
