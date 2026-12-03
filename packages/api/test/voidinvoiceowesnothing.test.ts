/**
 * A voided invoice owes nothing (Everton, 3 Dec 2026, CSRA Jamaica).
 * OB-15674 and OB-14472 were voided but still listed J$5,000 / J$500 as owed
 * in the customer's Take a payment form, and money could be put against them.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPgliteDb, type Db } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { seed } from '../src/db/seed.ts';
import { buildServer } from '../src/server.ts';

let db: Db;
let app: Awaited<ReturnType<typeof buildServer>>;
let h: Record<string, string>;
let customerId = '';
let invoiceId = '';

before(async () => {
  db = await createPgliteDb();
  await migrate(db, { quiet: true });
  await seed(db, { quiet: true });
  app = await buildServer(db);
  await app.ready();
  const res = await app.inject({ method: 'POST', url: '/api/auth/login',
    payload: { email: 'admin@alkavida.jm', password: 'admin1234' } });
  h = { authorization: `Bearer ${res.cookies.find((c) => c.name === 'av_session')!.value}`, 'x-alka-request': '1' };
  const c = await db.one<{ id: string }>(
    `SELECT c.id FROM customers c JOIN users u ON u.id = c.user_id WHERE u.email = 'ap@bluemountain.jm'`);
  customerId = c.id;
  invoiceId = (await db.one<{ id: string }>(
    `INSERT INTO invoices (customer_id, invoice_number, invoice_date, due_date, subtotal_cents, gct_cents, grand_total_cents, lifecycle, notes)
     VALUES ($1, 'OB-99001', '2026-08-19', '2026-09-18', 500000, 0, 500000, 'Sent', 'Opening balance') RETURNING id`, [customerId])).id;
  const v = await app.inject({ method: 'POST', url: `/api/invoices/${invoiceId}/void`, headers: h, payload: { reason: 'did not make this delivery' } });
  assert.equal(v.statusCode, 200, v.body);
});
after(async () => { await app.close(); await db.close(); });

describe('A voided invoice owes nothing', () => {
  test('the customer does not see it on their portal (3 Dec 2026)', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login',
      payload: { email: 'ap@bluemountain.jm', password: 'portal1234' } });
    const ph = { authorization: `Bearer ${res.cookies.find((c) => c.name === 'av_session')!.value}`, 'x-alka-request': '1' };
    const list = await app.inject({ method: 'GET', url: '/api/invoices', headers: ph });
    assert.equal(list.statusCode, 200, list.body);
    assert.ok(!(list.json() as Array<{ invoice_id: string }>).some((i) => i.invoice_id === invoiceId));
    const one = await app.inject({ method: 'GET', url: `/api/invoices/${invoiceId}`, headers: ph });
    assert.notEqual(one.statusCode, 200);
    const pdf = await app.inject({ method: 'GET', url: `/api/portal/invoices/${invoiceId}/pdf`, headers: ph });
    assert.notEqual(pdf.statusCode, 200);
    // The office still sees it.
    const office = await app.inject({ method: 'GET', url: `/api/invoices?customerId=${customerId}`, headers: h });
    assert.ok((office.json() as Array<{ invoice_id: string }>).some((i) => i.invoice_id === invoiceId));
  });

  test('the ledger shows nothing owed on it', async () => {
    const r = await db.one<{ status: string; balance_cents: string }>(
      `SELECT status, balance_cents FROM invoice_ledger WHERE invoice_id = $1`, [invoiceId]);
    assert.equal(r.status, 'Cancelled');
    assert.equal(Number(r.balance_cents), 0);
    const hist = await app.inject({ method: 'GET', url: `/api/customers/${customerId}/history`, headers: h });
    const row = (hist.json().invoices as Array<{ invoice_id: string; balance_cents: string }>).find((i) => i.invoice_id === invoiceId)!;
    assert.equal(Number(row.balance_cents), 0);
  });

  test('money cannot be put against it', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/payments/receive', headers: h, payload: {
      customerId, amountCents: 500000, method: 'Cash', allocations: [{ invoiceId, amountCents: 500000 }] } });
    assert.notEqual(r.statusCode, 200);
    assert.match(r.body, /void/);
    const paid = await db.query(`SELECT 1 FROM payments WHERE invoice_id = $1`, [invoiceId]);
    assert.equal(paid.length, 0);
  });
});
