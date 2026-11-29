/**
 * Payment method on Sales transactions (Everton, 28 Nov 2026).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { counterSale } from '../src/services/counter.ts';
import { createCreditNote } from '../src/services/invoices.ts';
import { salesTransactions, paymentMethodLabel } from '../src/services/reports.ts';
import { businessToday } from '../src/services/core.ts';

let f: Fixture;
const today = businessToday();

before(async () => { f = await setupFixture(); });
after(async () => { await f.close(); });

// Sold on account, nothing paid at the counter.
const sale = () => counterSale(f.db, f.office, {
  customerId: f.customerId, lines: [{ productId: f.casedProductId, cases: 1 }], amountPaidCents: 0,
});
/** Money straight onto an invoice: `cents` of it, or what is left when null. */
const pay = (invoiceId: string, method: string, cents: number | null = null) => f.db.query(
  `INSERT INTO payments (customer_id, invoice_id, amount_cents, method, status)
   SELECT customer_id, id, COALESCE($3::bigint, grand_total_cents
            - COALESCE((SELECT SUM(amount_cents) FROM payments WHERE invoice_id = $1), 0)), $2, 'Confirmed'
   FROM invoices WHERE id = $1`, [invoiceId, method, cents]);

describe('Sales transactions show how each invoice was paid', () => {
  test('cash, bank transfer, two methods, credit note, and credit notes left blank', async () => {
    const cash = await sale(); await pay(cash.invoiceId, 'Cash');
    const transfer = await sale(); await pay(transfer.invoiceId, 'Bank Transfer');
    const split = await sale(); await pay(split.invoiceId, 'Cash', 1_000); await pay(split.invoiceId, 'Bank Transfer');
    const unpaid = await sale();
    const cn = await createCreditNote(f.db, f.admin, { invoiceId: unpaid.invoiceId, amountCents: 1_000, reason: 'short' });

    const rows = await salesTransactions(f.db, today, today);
    const by = (id: string) => rows.find((r) => r.invoiceId === id)!;
    assert.equal(by(cash.invoiceId).paymentMethod, 'Cash');
    assert.equal(by(transfer.invoiceId).paymentMethod, 'Bank Transfer');
    assert.equal(by(split.invoiceId).paymentMethod, 'Bank Transfer + Cash', 'largest first');
    assert.equal(by(unpaid.invoiceId).paymentMethod, 'Credit note', 'the credit note settled part of it');
    const cnRow = rows.find((r) => r.invoiceId === cn.id);
    if (cnRow) assert.equal(cnRow.paymentMethod, '', 'a credit note has no payment method');
  });

  test('a reversed payment drops out, and J$0 invoices read No charge', () => {
    assert.equal(paymentMethodLabel(false, 11_500, 11_500, null, false), 'Not paid yet');
    assert.equal(paymentMethodLabel(false, 0, 0, null, false), 'No charge');
    assert.equal(paymentMethodLabel(false, 11_500, 0, 'Cash', true), 'Cash + Credit note');
    assert.equal(paymentMethodLabel(true, -11_500, -11_500, null, false), '');
  });

  test('cash taken then reversed leaves the invoice Not paid yet', async () => {
    const s = await sale();
    await pay(s.invoiceId, 'Cash', 5_000); await pay(s.invoiceId, 'Cash', -5_000);
    const rows = await salesTransactions(f.db, today, today);
    assert.equal(rows.find((r) => r.invoiceId === s.invoiceId)!.paymentMethod, 'Not paid yet');
  });
});
