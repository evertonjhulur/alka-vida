/**
 * A whole batch in one entry (Everton, 2 Dec 2026): several sizes on one
 * batch number, saved together, each its own run; one brand per entry.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPgliteDb, type Db } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { seed } from '../src/db/seed.ts';
import { completeProductionSet, productionSetFeasibility, productionFeasibility } from '../src/services/inventory.ts';
import type { Actor } from '../src/services/core.ts';

let db: Db;
let office: Actor;
type P = { id: string; name: string; brand_id: string | null; bottles_per_case: number };
let alka: P[];
let other: P | undefined;

before(async () => {
  db = await createPgliteDb();
  await migrate(db, { quiet: true });
  await seed(db, { quiet: true });
  const u = await db.one<{ id: string; name: string }>(`SELECT id, name FROM users WHERE role = 'user' LIMIT 1`);
  office = { id: u.id, name: u.name, role: 'user' };
  const ps = await db.query<P>(
    `SELECT p.id, p.name, p.brand_id, p.bottles_per_case FROM products p
     WHERE p.active AND NOT (p.is_bottle_charge OR p.is_charge)
       AND EXISTS (SELECT 1 FROM bom_line_items b WHERE b.product_id = p.id) ORDER BY p.name`);
  const brand = ps.find((p) => p.bottles_per_case > 0)!.brand_id;
  alka = ps.filter((p) => p.brand_id === brand && p.bottles_per_case > 0);
  // The brand check comes before anything is recorded, so any other-brand product will do.
  other = (await db.query<P>(
    `SELECT id, name, brand_id, bottles_per_case FROM products
     WHERE active AND NOT (is_bottle_charge OR is_charge) AND brand_id IS DISTINCT FROM $1 LIMIT 1`, [brand]))[0];
  assert.ok(alka.length >= 2, 'the seed has two cased sizes of one brand');
});
after(async () => { await db.close(); });

const stockOf = async (id: string) =>
  Number((await db.maybeOne<{ q: number }>(`SELECT quantity_on_hand AS q FROM finished_goods_stock WHERE product_id = $1`, [id]))?.q ?? 0);

describe('several sizes on one batch number', () => {
  test('records each size as its own run, all on the same batch number, day and operator', async () => {
    const [a, b] = alka;
    const before = [await stockOf(a.id), await stockOf(b.id)];
    const r = await completeProductionSet(db, office, {
      batchCode: 'B-0212', operator: 'Collin', productionDate: null,
      lines: [{ productId: a.id, cases: 2, looseBottles: 3 }, { productId: b.id, cases: 1 }],
    });
    assert.equal(r.runs.length, 2);
    assert.equal(r.bottlesProduced, 2 * a.bottles_per_case + 3 + b.bottles_per_case);
    assert.equal(await stockOf(a.id), before[0] + 2 * a.bottles_per_case + 3);
    assert.equal(await stockOf(b.id), before[1] + b.bottles_per_case);
    const rows = await db.query<{ batch_code: string; operator: string; run_number: number; product_id: string }>(
      `SELECT pb.batch_code, pb.operator, pb.run_number, li.product_id FROM production_batches pb
       JOIN production_batch_line_items li ON li.batch_id = pb.id WHERE pb.id = ANY($1::uuid[])`,
      [r.runs.map((x) => x.batchId)]);
    assert.equal(rows.length, 2);
    assert.ok(rows.every((x) => x.batch_code === 'B-0212' && x.operator === 'Collin'));
    assert.notEqual(rows[0].run_number, rows[1].run_number, 'each size has its own run number');
  });

  test('needs the batch number when a size comes in cases', async () => {
    await assert.rejects(
      completeProductionSet(db, office, { lines: [{ productId: alka[0].id, cases: 1 }, { productId: alka[1].id, cases: 1 }] }),
      /batch number/);
  });

  test('refuses the same size twice, and nothing at all', async () => {
    await assert.rejects(
      completeProductionSet(db, office, { batchCode: 'X1', lines: [{ productId: alka[0].id, cases: 1 }, { productId: alka[0].id, cases: 2 }] }),
      /twice/);
    await assert.rejects(completeProductionSet(db, office, { batchCode: 'X1', lines: [] }), /at least one size/);
  });

  test('one brand per entry', async () => {
    assert.ok(other, 'the seed has a second brand');
    await assert.rejects(
      completeProductionSet(db, office, { batchCode: 'X2', lines: [{ productId: alka[0].id, cases: 1 }, { productId: other!.id, cases: 1, looseBottles: 1 }] }),
      /one brand per entry/);
  });

  test('all or nothing: a size that cannot be made leaves the others unrecorded', async () => {
    const [a, b] = alka;
    const before = [await stockOf(a.id), await stockOf(b.id)];
    const runs = Number((await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM production_batches`)).n);
    await assert.rejects(completeProductionSet(db, office, {
      batchCode: 'B-FAIL', lines: [{ productId: a.id, cases: 1 }, { productId: b.id, cases: 0, looseBottles: 0 }],
    }));
    assert.equal(await stockOf(a.id), before[0]);
    assert.equal(await stockOf(b.id), before[1]);
    assert.equal(Number((await db.one<{ n: number }>(`SELECT count(*)::int AS n FROM production_batches`)).n), runs);
  });

  test('the materials check adds the sizes together', async () => {
    const [a, b] = alka;
    const one = await productionFeasibility(db, a.id, a.bottles_per_case);
    const two = await productionFeasibility(db, b.id, b.bottles_per_case);
    const both = await productionSetFeasibility(db, [
      { productId: a.id, bottles: a.bottles_per_case }, { productId: b.id, bottles: b.bottles_per_case }]);
    const sum = new Map<string, number>();
    for (const c of [...one.components, ...two.components]) sum.set(c.rawMaterialId, (sum.get(c.rawMaterialId) ?? 0) + c.required);
    assert.equal(both.components.length, sum.size);
    for (const c of both.components) assert.ok(Math.abs(c.required - sum.get(c.rawMaterialId)!) < 1e-6, `${c.name} totals both sizes`);
    assert.equal(both.estimatedCostCents, one.estimatedCostCents + two.estimatedCostCents);
    assert.deepEqual(both.noRecipe, []);
  });
});
