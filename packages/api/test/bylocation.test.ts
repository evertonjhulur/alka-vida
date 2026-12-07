/**
 * Statements by location (Everton, 7 Dec 2026). Broken Plate pays as one
 * company today and will pay by location later: a combined statement grouped
 * by location, a statement for one location, and weekly / monthly invoices
 * one per location.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { recordPastDelivery } from '../src/services/counter.ts';
import { recordPayment } from '../src/services/payments.ts';
import { createCreditNote } from '../src/services/invoices.ts';
import { getStatement } from '../src/services/ledger.ts';
import { renderStatementPdf } from '../src/services/documents.ts';
import { raiseCycleInvoices } from '../src/services/cycles.ts';
import { saveAddress, updateCustomer } from '../src/services/customers.ts';
import { businessToday } from '../src/services/core.ts';

let f: Fixture;
let alti = '';
let eggs = '';
const daysAgo = (n: number) => {
  const d = new Date(`${businessToday()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

/** A delivery recorded for today, sent to an address (null = main). */
async function delivered(customerId: string, bottles: number, addressId: string | null, paid = 0) {
  const r = await recordPastDelivery(f.db, f.office, {
    customerId, deliveredOn: daysAgo(1), how: 'Delivered',
    lines: [{ productId: f.fiveGalProductId, looseBottles: bottles }],
    amountPaidCents: paid, method: 'Cash',
  });
  if (addressId) await f.db.query(`UPDATE customer_orders SET address_id = $2 WHERE id = $1`, [r.orderId, addressId]);
  return r;
}

before(async () => {
  f = await setupFixture();
  await f.db.query(`UPDATE customers SET statements_by_location = true, delivery_address = '1 Barbican Road' WHERE id = $1`, [f.customerId]);
  alti = (await saveAddress(f.db, f.office, f.customerId, null, {
    label: 'Alti', addressLine1: '1 Belmont Road', statementEmail: 'alti@example.jm',
  } as never)).id;
  eggs = (await saveAddress(f.db, f.office, f.customerId, null, {
    label: 'Eggs And…', addressLine1: '56-58 Lady Musgrave Road',
  } as never)).id;
});
after(async () => f.close());

describe('statements by location', () => {
  let altiInvoice = '';
  test('each location carries its own invoices, payments and credit; they add up to the account', async () => {
    await delivered(f.customerId, 4, null, 50_000);           // main, part paid with the delivery
    altiInvoice = (await delivered(f.customerId, 6, alti)).invoiceId!;
    await delivered(f.customerId, 2, eggs);
    await recordPayment(f.db, f.office, { customerId: f.customerId, amountCents: 10_000, method: 'Cash' }); // on account
    await createCreditNote(f.db, f.admin, { invoiceId: altiInvoice, amountCents: 5_000, reason: 'one bottle leaked' });

    const st = await getStatement(f.db, f.customerId);
    assert.equal(st.byLocation, true);
    assert.deepEqual(st.sections!.map((s) => s.name), ['Main address', 'Alti', 'Eggs And…', 'On the account']);
    const sum = st.sections!.reduce((a, s) => a + s.closingBalanceCents, 0);
    assert.equal(sum, st.closingBalanceCents, 'the locations add up to the account');
    const altiSec = st.sections!.find((s) => s.key === alti)!;
    assert.deepEqual(altiSec.entries.map((e) => e.type), ['Invoice', 'Credit Note'], 'the credit note sits with its invoice');
    assert.equal(st.sections!.find((s) => s.key === 'account')!.closingBalanceCents, -10_000, 'money left on account');
    const main = st.sections!.find((s) => s.key === 'main')!;
    assert.deepEqual(main.entries.map((e) => e.type), ['Invoice', 'Payment'], 'the payment sits with the invoice it paid');
  });

  test('one location only: its own lines, balance, email and PDF', async () => {
    const st = await getStatement(f.db, f.customerId, { place: alti });
    assert.equal(st.placeName, 'Alti');
    assert.equal(st.placeEmail, 'alti@example.jm');
    assert.equal(st.sections, null);
    assert.equal(st.entries.length, 2);
    const whole = await getStatement(f.db, f.customerId);
    assert.equal(st.closingBalanceCents, whole.sections!.find((s) => s.key === alti)!.closingBalanceCents);
    const doc = await renderStatementPdf(f.db, f.customerId, { place: alti });
    assert.equal(doc.customerEmail, 'alti@example.jm', 'goes to the location');
    assert.match(doc.filename, /Alti/);
    assert.equal(doc.pdf.subarray(0, 5).toString('latin1'), '%PDF-');
    const combined = await renderStatementPdf(f.db, f.customerId);
    assert.equal(combined.pdf.subarray(0, 5).toString('latin1'), '%PDF-');
    await assert.rejects(() => getStatement(f.db, f.customerId, { place: f.otherCustomerId }), /not on this account/);
  });

  test('an account not kept by location is unchanged', async () => {
    const st = await getStatement(f.db, f.otherCustomerId);
    assert.equal(st.byLocation, false);
    assert.equal(st.sections, null);
    assert.deepEqual(st.places, []);
  });

  test('weekly invoices: one per location when kept by location, one in all otherwise', async () => {
    await f.db.query(`UPDATE customers SET invoice_cycle = 'Weekly' WHERE id = $1`, [f.customerId]);
    await delivered(f.customerId, 1, null);
    await delivered(f.customerId, 1, alti);
    await delivered(f.customerId, 1, alti);
    const raised = await raiseCycleInvoices(f.db, f.office, { customerId: f.customerId, mode: 'now' });
    assert.equal(raised.length, 2, 'main and Alti, each its own invoice');
    assert.deepEqual(raised.map((r) => r.deliveries).sort(), [1, 2]);

    await f.db.query(`UPDATE customers SET statements_by_location = false WHERE id = $1`, [f.customerId]);
    await delivered(f.customerId, 1, null);
    await delivered(f.customerId, 1, eggs);
    const one = await raiseCycleInvoices(f.db, f.office, { customerId: f.customerId, mode: 'now' });
    assert.equal(one.length, 1, 'one invoice when the account is not kept by location');
    await f.db.query(`UPDATE customers SET statements_by_location = true, invoice_cycle = 'PerDelivery' WHERE id = $1`, [f.customerId]);
    const st = await getStatement(f.db, f.customerId);
    assert.ok(st.sections!.some((s) => s.key === 'several'), 'an older invoice over two locations shows under its own heading');
  });

  test("a location's statement email is kept when a form leaves it out, and checked when given", async () => {
    await saveAddress(f.db, f.office, f.customerId, alti, { label: 'Alti', addressLine1: '1 Belmont Road' } as never);
    const a = await f.db.one<{ statement_email: string | null }>(`SELECT statement_email FROM customer_addresses WHERE id = $1`, [alti]);
    assert.equal(a.statement_email, 'alti@example.jm');
    await assert.rejects(() => saveAddress(f.db, f.office, f.customerId, alti,
      { label: 'Alti', addressLine1: '1 Belmont Road', statementEmail: 'not-an-email' } as never), /not an email/);
  });

  test('the office turns it on and off from the customer form', async () => {
    await updateCustomer(f.db, f.office, f.otherCustomerId, { statementsByLocation: true } as never);
    let c = await f.db.one<{ statements_by_location: boolean }>(`SELECT statements_by_location FROM customers WHERE id = $1`, [f.otherCustomerId]);
    assert.equal(c.statements_by_location, true);
    await updateCustomer(f.db, f.office, f.otherCustomerId, { statementsByLocation: false } as never);
    c = await f.db.one(`SELECT statements_by_location FROM customers WHERE id = $1`, [f.otherCustomerId]);
    assert.equal(c.statements_by_location, false);
  });
});
