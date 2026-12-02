/**
 * Sub-accounts, phase 1 (Everton, 2 Dec 2026): several people on one account,
 * one person on several accounts; Full or Orders only; the office and a
 * company's main contact add colleagues; removing someone takes effect at once.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPgliteDb, type Db } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { seed } from '../src/db/seed.ts';
import { buildServer } from '../src/server.ts';
import { setMailSinkForTests, type MailMessage } from '../src/services/documents.ts';

let db: Db;
let app: Awaited<ReturnType<typeof buildServer>>;
const sent: MailMessage[] = [];
let blueMountain: string;
let portmore: string;

async function signIn(email: string, password: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  assert.equal(res.statusCode, 200, res.body);
  return res.cookies.find((c) => c.name === 'av_session')!.value;
}
const h = (token: string) => ({ authorization: `Bearer ${token}`, 'x-alka-request': '1' });
const get = (token: string, url: string) => app.inject({ method: 'GET', url, headers: h(token) });
const send = (token: string, method: 'POST' | 'PATCH' | 'DELETE', url: string, payload: unknown = {}) =>
  app.inject({ method, url, headers: h(token), payload: payload as never });

let main = '';
let office = '';
let clerk = '';
let clerkAccess = '';

before(async () => {
  db = await createPgliteDb();
  await migrate(db, { quiet: true });
  await seed(db, { quiet: true });
  app = await buildServer(db);
  await app.ready();
  setMailSinkForTests((m) => { sent.push(m); });
  blueMountain = (await db.one<{ id: string }>(`SELECT id FROM customers WHERE name = 'Blue Mountain Offices'`)).id;
  portmore = (await db.one<{ id: string }>(`SELECT id FROM customers WHERE name = 'Portmore Pharmacy'`)).id;
  main = await signIn('ap@bluemountain.jm', 'portal1234');
  office = await signIn('office@alkavida.jm', 'office1234');
});
after(async () => { setMailSinkForTests(null); await app.close(); await db.close(); });

describe('the main contact of a company', () => {
  test('the existing login is the main contact, with full access', async () => {
    const me = (await get(main, '/api/auth/me')).json();
    assert.equal(me.customerId, blueMountain);
    assert.equal(me.accessLevel, 'Full');
    assert.equal(me.isMain, true);
    assert.equal(me.accountCount, 1);
  });

  test('adds a colleague for orders only; they get a link to choose a password', async () => {
    const r = await send(main, 'POST', '/api/portal/people', { name: 'Kim Clerk', email: 'kim@bluemountain.jm', level: 'Orders' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().newLogin, true);
    clerkAccess = r.json().accessId;
    const mail = sent.at(-1)!;
    assert.equal(mail.to, 'kim@bluemountain.jm');
    const token = /set-password\?token=([A-Za-z0-9_-]+)/.exec(mail.text ?? '')![1];
    const set = await app.inject({ method: 'POST', url: `/api/invitations/${token}/accept`, payload: { password: 'water1234' } });
    assert.equal(set.statusCode, 200, set.body);
    clerk = await signIn('kim@bluemountain.jm', 'water1234');
    const list = (await get(main, '/api/portal/people')).json() as Array<{ name: string; level: string; isMain: boolean }>;
    assert.deepEqual(list.map((p) => [p.name, p.level, p.isMain]), [['Blue Mountain AP', 'Full', true], ['Kim Clerk', 'Orders', false]]);
  });
});

describe('orders only', () => {
  test('can order and see orders, not invoices, statements or balances', async () => {
    const me = (await get(clerk, '/api/auth/me')).json();
    assert.deepEqual([me.customerId, me.accessLevel, me.isMain], [blueMountain, 'Orders', false]);
    assert.equal((await get(clerk, '/api/orders')).statusCode, 200);
    const prof = await get(clerk, '/api/portal/profile');
    assert.equal(prof.statusCode, 200);
    assert.equal(prof.json().position, null, 'no balance in the profile either');
    assert.equal((await get(clerk, '/api/invoices')).statusCode, 403);
    assert.equal((await get(clerk, `/api/customers/${blueMountain}/statement`)).statusCode, 403);
    assert.equal((await send(clerk, 'PATCH', '/api/portal/profile', { phone: '1' })).statusCode, 403);
    const home = (await get(clerk, '/api/portal/home')).json();
    assert.equal(home.position, null);
  });

  test('cannot add people', async () => {
    const r = await send(clerk, 'POST', '/api/portal/people', { name: 'X', email: 'x@bluemountain.jm', level: 'Full' });
    assert.equal(r.statusCode, 403);
  });

  test('given full access, it works on their very next request', async () => {
    const r = await send(main, 'PATCH', `/api/portal/people/${clerkAccess}`, { level: 'Full' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await get(clerk, '/api/invoices')).statusCode, 200);
    // Still not the main contact, so still cannot add people.
    assert.equal((await send(clerk, 'POST', '/api/portal/people', { name: 'X', email: 'x@bluemountain.jm' })).statusCode, 403);
  });
});

describe('one person, several accounts', () => {
  test('the office adds the main contact to another account; they switch between them', async () => {
    const r = await send(office, 'POST', `/api/customers/${portmore}/people`, { name: 'Blue Mountain AP', email: 'AP@bluemountain.jm', level: 'Full' });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().newLogin, false, 'their existing login, not a new one');
    const accounts = (await get(main, '/api/portal/accounts')).json();
    assert.equal(accounts.accounts.length, 2);
    assert.equal(accounts.current, blueMountain);
    const sw = await send(main, 'POST', '/api/portal/switch', { customerId: portmore });
    assert.equal(sw.statusCode, 200, sw.body);
    const there = sw.cookies.find((c) => c.name === 'av_session')!.value;
    const me = (await get(there, '/api/auth/me')).json();
    assert.deepEqual([me.customerId, me.isMain, me.accountCount], [portmore, false, 2]);
    const invs = (await get(there, '/api/invoices')).json() as Array<{ customer_id: string }>;
    assert.ok(invs.every((i) => i.customer_id === portmore));
    // Not the main contact at Portmore: cannot add people there.
    assert.equal((await send(there, 'POST', '/api/portal/people', { name: 'Y', email: 'y@portmore.jm' })).statusCode, 403);
  });

  test('cannot switch to an account that is not theirs', async () => {
    const other = (await db.one<{ id: string }>(`SELECT id FROM customers WHERE name = 'Ocho Rios Resort'`)).id;
    assert.equal((await send(main, 'POST', '/api/portal/switch', { customerId: other })).statusCode, 403);
  });
});

describe('removing someone', () => {
  test('takes effect at once; their orders stay on the account', async () => {
    const r = await send(main, 'DELETE', `/api/portal/people/${clerkAccess}`);
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((await get(clerk, '/api/orders')).statusCode, 401);
    const people = (await get(office, `/api/customers/${blueMountain}/people`)).json() as Array<{ name: string }>;
    assert.deepEqual(people.map((p) => p.name), ['Blue Mountain AP']);
  });

  test('the main contact cannot be removed', async () => {
    const people = (await get(office, `/api/customers/${blueMountain}/people`)).json() as Array<{ accessId: string }>;
    const r = await send(office, 'DELETE', `/api/customers/${blueMountain}/people/${people[0].accessId}`);
    assert.notEqual(r.statusCode, 200);
  });
});

describe('home accounts', () => {
  test('a home account\'s main contact cannot add people; the office can', async () => {
    await db.query(`UPDATE customers SET account_type = 'Individual' WHERE id = $1`, [blueMountain]);
    const r = await send(main, 'POST', '/api/portal/people', { name: 'Spouse', email: 'spouse@example.com' });
    assert.equal(r.statusCode, 403);
    const o = await send(office, 'POST', `/api/customers/${blueMountain}/people`, { name: 'Spouse', email: 'spouse@example.com' });
    assert.equal(o.statusCode, 200, o.body);
    await db.query(`UPDATE customers SET account_type = 'Corporate' WHERE id = $1`, [blueMountain]);
  });
});
