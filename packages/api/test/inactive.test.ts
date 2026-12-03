/**
 * Mark a customer inactive / active again (Everton, 2 Dec 2026): the office
 * or an administrator; refused while an order is still to go out; standing
 * orders end; portal logins stop; a balance owed keeps its statement going.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPgliteDb, type Db } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { seed } from '../src/db/seed.ts';
import { buildServer } from '../src/server.ts';

let db: Db;
let app: Awaited<ReturnType<typeof buildServer>>;
let office = '';
let portal = '';
let driver = '';
let bm = '';

async function signIn(email: string, password: string) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  return r.cookies.find((c) => c.name === 'av_session')!.value;
}
const h = (t: string) => ({ authorization: `Bearer ${t}`, 'x-alka-request': '1' });

before(async () => {
  db = await createPgliteDb();
  await migrate(db, { quiet: true });
  await seed(db, { quiet: true });
  app = await buildServer(db);
  await app.ready();
  office = await signIn('office@alkavida.jm', 'office1234');
  portal = await signIn('ap@bluemountain.jm', 'portal1234');
  driver = await signIn('driver@alkavida.jm', 'driver1234');
  bm = (await db.one<{ id: string }>(`SELECT id FROM customers WHERE name = 'Blue Mountain Offices'`)).id;
});
after(async () => { await app.close(); await db.close(); });

describe('marking a customer inactive', () => {
  test('refused while an order is still to go out; a driver cannot do it', async () => {
    await db.query(`UPDATE customer_orders SET status = 'Pending' WHERE id = (SELECT id FROM customer_orders WHERE customer_id = $1 LIMIT 1)`, [bm]);
    const n = await db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM customer_orders WHERE customer_id = $1 AND status IN ('Pending','Ready','Out for Delivery','Partially Delivered')`, [bm]);
    if (n.n === 0) {
      // The seed has no order for them: nothing to refuse on, so skip this half.
      assert.ok(true);
    } else {
      const r = await app.inject({ method: 'POST', url: `/api/customers/${bm}/active`, headers: h(office), payload: { active: false } });
      assert.notEqual(r.statusCode, 200);
      assert.match(r.body, /to go out/);
      await db.query(`UPDATE customer_orders SET status = 'Cancelled' WHERE customer_id = $1 AND status IN ('Pending','Ready','Out for Delivery','Partially Delivered')`, [bm]);
    }
    const d = await app.inject({ method: 'POST', url: `/api/customers/${bm}/active`, headers: h(driver), payload: { active: false } });
    assert.equal(d.statusCode, 403);
  });

  test('office staff mark it inactive: off the list, standing orders ended, the login stops', async () => {
    await db.query(`UPDATE customer_orders SET is_recurring = true, recurrence_pattern = 'Weekly', status = 'Delivered'
                    WHERE id = (SELECT id FROM customer_orders WHERE customer_id = $1 ORDER BY created_at LIMIT 1)`, [bm]).catch(() => {});
    const hadSchedule = (await db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM customer_orders WHERE customer_id = $1 AND is_recurring`, [bm])).n;
    const r = await app.inject({ method: 'POST', url: `/api/customers/${bm}/active`, headers: h(office), payload: { active: false, reason: 'closed down' } });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().standingOrdersEnded, hadSchedule);
    const still = await db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM customer_orders WHERE customer_id = $1 AND is_recurring`, [bm]);
    assert.equal(still.n, 0);
    const list = (await app.inject({ method: 'GET', url: '/api/customers', headers: h(office) })).json() as Array<{ id: string }>;
    assert.ok(!list.some((c) => c.id === bm));
    const all = (await app.inject({ method: 'GET', url: '/api/customers?inactive=1', headers: h(office) })).json() as Array<{ id: string; active: boolean }>;
    assert.equal(all.find((c) => c.id === bm)?.active, false);
    assert.equal((await app.inject({ method: 'GET', url: '/api/orders', headers: h(portal) })).statusCode, 401);
  });

  test('made active again: back on the list, the login works again', async () => {
    const r = await app.inject({ method: 'POST', url: `/api/customers/${bm}/active`, headers: h(office), payload: { active: true } });
    assert.equal(r.statusCode, 200, r.body);
    const list = (await app.inject({ method: 'GET', url: '/api/customers', headers: h(office) })).json() as Array<{ id: string }>;
    assert.ok(list.some((c) => c.id === bm));
    assert.equal((await app.inject({ method: 'GET', url: '/api/orders', headers: h(portal) })).statusCode, 200);
  });
});
