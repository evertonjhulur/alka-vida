/**
 * Replacing a customer's QuickBooks opening balances with a reconciled list
 * (Everton, 30 Nov 2026: Rubis and MOH). The list replaces the go-live
 * QuickBooks lines; app invoices and payments stay as the app has them.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { importCustomers } from '../src/services/imports.ts';
import { replaceOpeningBalances } from '../src/services/openingreplace.ts';
import { insertPayment, applyToInvoice } from '../src/services/payments.ts';
import { createInvoice, editInvoice } from '../src/services/invoices.ts';

let f: Fixture;
before(async () => { f = await setupFixture(); });
after(async () => { await f.close(); });

const bal = async (id: string) => Number((await f.db.one<{ b: number }>(
  `SELECT COALESCE(balance_cents,0) AS b FROM customer_balances WHERE customer_id = $1`, [id])).b);
const live = async (id: string) => (await f.db.query<{ invoice_number: string; grand_total_cents: string; balance_cents: string; opening_reference: string | null; invoice_date: string }>(
  `SELECT l.invoice_number, l.grand_total_cents::text, l.balance_cents::text, i.opening_reference, i.invoice_date::text
   FROM invoice_ledger l JOIN invoices i ON i.id = l.invoice_id
   WHERE l.customer_id = $1 AND l.status <> 'Cancelled' ORDER BY i.invoice_date`, [id]));
const byNumber = async (n: string) => f.db.one<{ id: string; lifecycle: string }>(
  `SELECT id, lifecycle FROM invoices WHERE invoice_number = $1`, [n]);

describe('Replace QuickBooks opening balances', () => {
  test('the Rubis case: paid lines go, a stand-in line gets its own number, money goes oldest first', async () => {
    const item = (reference: string, date: string, openCents: number) => ({ reference, type: 'Invoice', date, openCents });
    const items = [
      item('15346', '2026-07-22', 315000), item('15474', '2026-07-31', 1863000),
      item('15691', '2026-08-21', 2070000), item('15801', '2026-08-28', 1173000),
      item('16460', '2026-10-23', 1440002),
    ];
    await importCustomers(f.db, f.admin, {
      asOf: '2026-10-23',
      rows: [{ name: 'Rubis Test Ltd', customerType: 'Corporate', phone: '876-555-1111', openingBalanceCents: items.reduce((s, x) => s + x.openCents, 0), openItems: items }],
    });
    const c = (await f.db.one<{ id: string }>(`SELECT id FROM customers WHERE name = 'Rubis Test Ltd'`)).id;

    // In the app since go-live: a November invoice and a J$49,680 payment.
    await f.db.tx((t) => createInvoice(t, f.admin, { customerId: c,
      lines: [{ productId: f.fiveGalProductId, cases: 0, looseBottles: 24, pricePerCaseCents: 0, pricePerBottleCents: 60000 }] }));
    await insertPayment(f.db, f.admin, { customerId: c, amountCents: 4968000, method: 'Other', paymentDate: '2026-11-16' } as never);
    await applyToInvoice(f.db, f.admin, { invoiceId: (await byNumber('OB-15474')).id });
    // OB-15346 was turned into QuickBooks 15856 by hand.
    await editInvoice(f.db, f.admin, (await byNumber('OB-15346')).id,
      { openingAmountCents: 1656000, openingReference: '15856', invoiceDate: '2026-09-03', dueDate: '2026-10-03', reason: 'stand-in' });

    const before = await bal(c);
    const list = {
      asOf: '2026-10-31',
      items: [
        { reference: '16460', date: '2026-10-23', openCents: 1656000 },
        { reference: '15856', date: '2026-09-03', openCents: 1656000 },
        { reference: '15801', date: '2026-08-28', openCents: 1173000 },
        { reference: '15691', date: '2026-08-21', openCents: 2070000 },
      ],
    };

    const preview = await replaceOpeningBalances(f.db, f.admin, c, { ...list, dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.deepEqual(preview.rows.map((r) => [r.number, r.action]),
      [['OB-16460', 'change'], ['OB-15856', 'add'], ['OB-15801', 'keep'], ['OB-15691', 'keep']]);
    assert.deepEqual(preview.voids.map((v) => v.number).sort(), ['OB-15346', 'OB-15474']);
    assert.ok(preview.warnings.some((w) => w.includes('OB-15346') && w.includes('15856')));
    // 16460 up by J$2,159.98, 15474 (J$18,630) and the stand-in (J$16,560) go, 15856 (J$16,560) comes.
    assert.equal(preview.balanceAfterCents, before + 215998 - 1863000);
    assert.equal(await bal(c), before, 'a preview changes nothing');

    await assert.rejects(replaceOpeningBalances(f.db, f.office, c, list), /admin/i);

    const done = await replaceOpeningBalances(f.db, f.admin, c, list);
    assert.equal(done.balanceAfterCents, preview.balanceAfterCents);
    assert.equal(await bal(c), preview.balanceAfterCents);
    assert.equal((await byNumber('OB-15346')).lifecycle, 'Cancelled');
    assert.equal((await byNumber('OB-15474')).lifecycle, 'Cancelled');

    const rows = await live(c);
    const ob = rows.filter((r) => r.invoice_number.startsWith('OB-'));
    assert.deepEqual(ob.map((r) => [r.invoice_number, r.opening_reference, Number(r.grand_total_cents)]), [
      ['OB-15691', '15691', 2070000], ['OB-15801', '15801', 1173000],
      ['OB-15856', '15856', 1656000], ['OB-16460', '16460', 1656000],
    ]);
    // The J$49,680 that sat on 15474 now pays the oldest: 15691, 15801, 15856,
    // and the last J$690 goes on the next oldest (16460).
    const owed = Object.fromEntries(ob.map((r) => [r.invoice_number, Number(r.balance_cents)]));
    assert.equal(owed['OB-15691'], 0);
    assert.equal(owed['OB-15801'], 0);
    assert.equal(owed['OB-15856'], 0);
    assert.equal(owed['OB-16460'], 1656000 - 69000);
    const unattached = await f.db.one<{ c: number }>(
      `SELECT COALESCE(SUM(amount_cents),0)::bigint AS c FROM payments WHERE customer_id = $1 AND invoice_id IS NULL`, [c]);
    assert.equal(Number(unattached.c), 0);

    // Running the same list again changes nothing.
    const again = await replaceOpeningBalances(f.db, f.admin, c, { ...list, dryRun: true });
    assert.ok(again.rows.every((r) => r.action === 'keep'));
    assert.equal(again.voids.length, 0);
    assert.equal(again.balanceAfterCents, await bal(c));
  });

  test('a part-paid QuickBooks invoice keeps its total in the note; a voided number is not reused', async () => {
    await importCustomers(f.db, f.admin, {
      asOf: '2026-10-23',
      rows: [{ name: 'Ministry Test', customerType: 'Corporate', phone: '876-555-2222', openingBalanceCents: 480000,
        openItems: [{ reference: '14768', type: 'Invoice', date: '2026-06-01', openCents: 480000 }] }],
    });
    const c = (await f.db.one<{ id: string }>(`SELECT id FROM customers WHERE name = 'Ministry Test'`)).id;
    const r = await replaceOpeningBalances(f.db, f.admin, c, {
      asOf: '2026-10-31',
      items: [{ reference: '15675', date: '2026-08-19', openCents: 226100, amountCents: 759000 }],
    });
    assert.deepEqual(r.voids.map((v) => v.number), ['OB-14768']);
    assert.equal(await bal(c), 226100);
    const notes = (await f.db.one<{ notes: string }>(`SELECT notes FROM invoices WHERE invoice_number = 'OB-15675'`)).notes;
    assert.match(notes, /invoice total J\$7,590\.00, J\$2,261\.00 still open/);

    // 14768 back on a later list: OB-14768 is void, so it comes in as OB-14768-2.
    const p = await replaceOpeningBalances(f.db, f.admin, c, {
      asOf: '2026-10-31', dryRun: true,
      items: [{ reference: '15675', date: '2026-08-19', openCents: 226100, amountCents: 759000 },
        { reference: '14768', date: '2026-06-01', openCents: 552000 }],
    });
    assert.equal(p.rows.find((x) => x.reference === '14768')!.number, 'OB-14768-2');
  });

  test('bad lists are refused', async () => {
    await assert.rejects(replaceOpeningBalances(f.db, f.admin, f.customerId, { asOf: '2026-10-31', items: [] }), /no invoices/);
    await assert.rejects(replaceOpeningBalances(f.db, f.admin, f.customerId, {
      asOf: '2026-10-31', items: [{ reference: '1', date: '2026-10-01', openCents: 100 }, { reference: '1', date: '2026-10-01', openCents: 100 }],
    }), /twice/);
    await assert.rejects(replaceOpeningBalances(f.db, f.admin, f.customerId, {
      asOf: '2026-10-31', items: [{ reference: '1', date: 'soon', openCents: 100 }],
    }), /date/);
  });
});
