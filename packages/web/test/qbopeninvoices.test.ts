/**
 * Reading a QuickBooks open-invoices list (30 Nov 2026): the reconciled
 * Rubis list has no Balance column, the MOH one does.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readQbOpenInvoices } from '../src/lib/qbOpenInvoices.ts';

test('with a Balance column, the balance is what is open; the total goes in amountCents', () => {
  const r = readQbOpenInvoices({ Worksheet: [
    ['Type: Invoices Status: Open Delivery Method: Any Date: All'],
    ['Date', 'Type', 'No.', 'Customer', 'Memo', 'Balance', 'Amount', 'Status'],
    ['07/10/2026', 'Invoice', '16299', 'Test Ministry', '', '7590', '7590', 'overdue'],
    ['19/08/2026', 'Invoice', '15675', 'Test Ministry', '', '2261', '7590', 'overdue'],
    ['20/08/2026', 'Payment', '', 'Test Ministry', '', '-500', '-500', ''],
    ['Total', '', '', '', '', '9851', '', ''],
  ] });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.customers, ['Test Ministry']);
  assert.deepEqual(r.items, [
    { reference: '16299', date: '2026-10-07', openCents: 759000, amountCents: 759000 },
    { reference: '15675', date: '2026-08-19', openCents: 226100, amountCents: 759000 },
  ]);
});

test('without a Balance column, the Amount is what is open', () => {
  const r = readQbOpenInvoices({ Worksheet: [
    ['Date', 'Type', 'No.', 'Customer', 'Memo', 'Amount', 'Status'],
    ['03/09/2026', 'Invoice', '15856', 'Test Energy', '', '16,560.00', 'overdue'],
  ] });
  assert.deepEqual(r.items, [{ reference: '15856', date: '2026-09-03', openCents: 1656000, amountCents: 1656000 }]);
});

test('a file with no invoice list says so', () => {
  const r = readQbOpenInvoices({ Sheet1: [['Name', 'Phone'], ['A', '1']] });
  assert.equal(r.items.length, 0);
  assert.ok(r.errors[0].includes('Date and No.'));
});
