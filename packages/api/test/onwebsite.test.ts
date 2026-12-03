/**
 * "Show on the website" per product (Everton, 2 Dec 2026): 5-gallon purified
 * water for a small group of customers, sold by the bottle like the Alka
 * Vida 5 Gallon (same returnable jugs), J$300, kept off the website. Any
 * customer may order it at the office or on the portal; ticking it later
 * puts it on the website.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { createProduct, updateProduct, priceMatrix } from '../src/services/pricing.ts';
import { siteInfo } from '../src/services/website.ts';
import { customerPrices } from '../src/services/customers.ts';

let f: Fixture;
let purified: string;
before(async () => { f = await setupFixture(); });
after(async () => { await f.close(); });

test('a 5-gallon sold by the bottle, returnable, kept off the website', async () => {
  purified = (await createProduct(f.db, f.office, {
    name: 'Purified Water 5 Gallon', size: '5 gal', bottlesPerCase: 0, pricePerBottleCents: 30000,
    isReturnable: true, brandId: f.brandId, onWebsite: false,
  })).id;
  const p = (await priceMatrix(f.db)).products.find((x) => x.id === purified)!;
  assert.equal(p.unit, 'bottle');
  assert.equal(p.isReturnable, true);
  assert.equal(p.listPriceCents, 30000);
  assert.equal(p.onWebsite, false);
  assert.ok(!(await siteInfo(f.db)).products.some((x) => x.id === purified));
  // The office and the portal still sell it to any customer.
  assert.ok((await customerPrices(f.db, f.customerId)).some((x) => (x as { product_id: string }).product_id === purified));
});

test('ticking it puts it on the website; existing products stay on', async () => {
  await updateProduct(f.db, f.office, purified, { onWebsite: true });
  assert.ok((await siteInfo(f.db)).products.some((x) => x.id === purified));
  assert.ok((await siteInfo(f.db)).products.some((x) => x.id === f.casedProductId));
  await updateProduct(f.db, f.office, purified, { onWebsite: false });
  assert.ok(!(await siteInfo(f.db)).products.some((x) => x.id === purified));
});
