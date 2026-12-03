/**
 * The printed stock count sheet (Everton, 2 Dec 2026): every product and
 * material with blank boxes, and no system figures (a blind count).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { createPgliteDb, type Db } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { seed } from '../src/db/seed.ts';
import { buildServer } from '../src/server.ts';
import { renderCountSheetPdf } from '../src/services/countsheet.ts';

let db: Db;
let app: Awaited<ReturnType<typeof buildServer>>;
const tokens: Record<string, string> = {};

before(async () => {
  db = await createPgliteDb();
  await migrate(db, { quiet: true });
  await seed(db, { quiet: true });
  app = await buildServer(db);
  await app.ready();
  for (const [role, email, password] of [
    ['office', 'office@alkavida.jm', 'office1234'],
    ['driver', 'driver@alkavida.jm', 'driver1234'],
  ] as const) {
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
    assert.equal(res.statusCode, 200, `${role} login failed: ${res.body}`);
    tokens[role] = res.cookies.find((c) => c.name === 'av_session')!.value;
  }
});
after(async () => { await app.close(); await db.close(); });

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

describe('printed stock count sheet', () => {
  test('lists every product and material, with boxes and no system figures', async () => {
    // Give one product and one material an unusual stock figure to look for.
    const p = await db.one<{ id: string; name: string }>(
      `SELECT id, name FROM products WHERE active AND NOT (is_bottle_charge OR is_charge) ORDER BY name LIMIT 1`);
    await db.query(
      `INSERT INTO finished_goods_stock (product_id, quantity_on_hand) VALUES ($1, 98765)
       ON CONFLICT (product_id) DO UPDATE SET quantity_on_hand = 98765`, [p.id]);
    const m = await db.one<{ id: string; name: string }>(`SELECT id, name FROM raw_materials ORDER BY name LIMIT 1`);
    await db.query(`UPDATE raw_materials SET quantity_on_hand = 54321 WHERE id = $1`, [m.id]);

    const doc = await renderCountSheetPdf(db);
    assert.match(doc.filename, /^Stock count sheet \d{4}-\d{2}-\d{2}\.pdf$/);
    assert.equal(doc.pdf.subarray(0, 4).toString(), '%PDF');
    const text = pdfText(doc.pdf);

    const goods = await db.query<{ name: string }>(
      `SELECT name FROM products WHERE active AND NOT (is_bottle_charge OR is_charge)`);
    const materials = await db.query<{ name: string }>(
      `SELECT name FROM raw_materials WHERE retired_at IS NULL OR quantity_on_hand > 0`);
    assert.ok(goods.length > 0 && materials.length > 0, 'the seed has stock to count');
    for (const g of goods) {
      const short = g.name.replace(/^Alka Vida\s+/i, '');
      assert.ok(text.includes(short), `lists the product "${short}"`);
    }
    for (const x of materials) assert.ok(text.includes(x.name), `lists the material "${x.name}"`);
    for (const want of ['Stock count sheet', 'Date of count', 'Finished goods', 'Raw materials', 'Full cases',
      'Loose bottles', 'Damaged', 'Counted by']) {
      assert.ok(text.includes(want), `the sheet shows "${want}"`);
    }
    assert.match(text, /Stock . Count/, 'says where to type it in');
    // A blind count: what the system holds is not printed.
    assert.ok(!text.includes('98765') && !text.includes('98,765'), 'no finished-goods figure');
    assert.ok(!text.includes('54321') && !text.includes('54,321'), 'no raw-material figure');
    assert.ok(!/System ha/.test(text), 'no "System has" column');
  });

  test('the office opens it from the app; a driver cannot', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/stock/count-sheet.pdf',
      headers: { authorization: `Bearer ${tokens.office}` },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.headers['content-type'], 'application/pdf');
    assert.match(String(res.headers['content-disposition']), /^inline; filename="Stock count sheet /);
    const driver = await app.inject({
      method: 'GET', url: '/api/stock/count-sheet.pdf',
      headers: { authorization: `Bearer ${tokens.driver}` },
    });
    assert.equal(driver.statusCode, 403);
  });
});
