/**
 * What a round's orders need, before the truck is loaded (Everton, 8 Dec 2026:
 * "how do I see the number of bottles on a route without it being loaded yet?").
 * Shown on the round page and printed on the delivery sheet until a loading
 * is logged; after that the sheet prints what is on the truck instead.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { setupFixture, type Fixture } from './helpers.ts';
import { createOrder } from '../src/services/orders.ts';
import { getSheet } from '../src/services/delivery.ts';
import { loadRound } from '../src/services/trucks.ts';
import { renderDeliverySheetPdf } from '../src/services/roundsheet.ts';
import { businessToday } from '../src/services/core.ts';
import { addDays } from '@alka/shared';

let f: Fixture;
before(async () => { f = await setupFixture(); });
after(async () => { await f.close(); });

function pdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  let out = '';
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    let body: string;
    try { body = inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { continue; }
    for (const h of body.matchAll(/<([0-9a-fA-F]+)>/g)) out += Buffer.from(h[1], 'hex').toString('latin1');
    out += '\n';
  }
  return out.replace(/\s+/g, ' ');
}

describe('ordered on this round, before loading', () => {
  test('totals every order on the round per product, then gives way to the truck once loaded', async () => {
    const day = addDays(businessToday(), 5);
    // Both customers in the same zone, so both orders land on one round.
    await f.db.query(
      `UPDATE customers SET delivery_zone = (SELECT delivery_zone FROM customers WHERE id = $1) WHERE id = $2`,
      [f.customerId, f.otherCustomerId]);
    const a = await createOrder(f.db, f.office, {
      customerId: f.customerId, deliveryMode: 'Delivery', requestedDeliveryDate: day,
      lines: [{ productId: f.fiveGalProductId, looseBottles: 3 }, { productId: f.casedProductId, cases: 2 }],
    });
    await createOrder(f.db, f.office, {
      customerId: f.otherCustomerId, deliveryMode: 'Delivery', requestedDeliveryDate: day,
      lines: [{ productId: f.fiveGalProductId, looseBottles: 4 }, { productId: f.casedProductId, cases: 1 }],
    });
    const { delivery_sheet_id: sheetId } = await f.db.one<{ delivery_sheet_id: string }>(
      `SELECT delivery_sheet_id FROM delivery_stops WHERE order_id = $1`, [a.id]);
    const together = await f.db.one<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM delivery_stops WHERE delivery_sheet_id = $1`, [sheetId]);
    assert.equal(together.n, 2, 'both orders landed on the same round');

    const sheet = await getSheet(f.db, sheetId) as unknown as {
      truck: unknown; ordered: Array<{ name: string; bottlesPerCase: number; bottles: number }>;
    };
    assert.equal(sheet.truck, null, 'nothing loaded yet');
    const by = Object.fromEntries(sheet.ordered.map((l) => [l.name, l.bottles]));
    assert.equal(by['Alka Vida 5 Gallon'], 7);
    assert.equal(by['Alka Vida 500ml'], 3 * 24);

    let text = pdfText((await renderDeliverySheetPdf(f.db, sheetId)).pdf);
    assert.ok(text.includes('Ordered on this round'), 'the sheet prints what the orders need');
    assert.ok(text.includes('5 Gallon 7 btl'), text.slice(0, 400));
    assert.ok(text.includes('500ml 3 cs'), text.slice(0, 400));
    assert.ok(!text.includes('On the truck:'));

    // Viewing it moved no stock: the warehouse still holds what it did.
    const moved = await f.db.maybeOne(`SELECT 1 FROM round_loads WHERE delivery_sheet_id = $1`, [sheetId]);
    assert.equal(moved, null);

    await loadRound(f.db, f.office, sheetId, {});
    text = pdfText((await renderDeliverySheetPdf(f.db, sheetId)).pdf);
    assert.ok(text.includes('On the truck:'), 'once loaded the sheet shows the truck');
    assert.ok(!text.includes('Ordered on this round'));
  });

});
