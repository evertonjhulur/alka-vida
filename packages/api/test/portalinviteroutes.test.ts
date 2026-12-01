/**
 * The Online invitations screen's routes (30 Nov 2026).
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
let token = '';

before(async () => {
  db = await createPgliteDb();
  await migrate(db, { quiet: true });
  await seed(db, { quiet: true });
  app = await buildServer(db);
  await app.ready();
  const res = await app.inject({ method: 'POST', url: '/api/auth/login',
    payload: { email: 'admin@alkavida.jm', password: 'admin1234' } });
  token = res.cookies.find((c) => c.name === 'av_session')!.value;
  setMailSinkForTests((m) => { sent.push(m); });
});
after(async () => { setMailSinkForTests(null); await app.close(); await db.close(); });

describe('Online invitations screen', () => {
  test('lists customers, previews the email and schedules', async () => {
    const h = { authorization: `Bearer ${token}`, 'x-alka-request': '1' };
    const c = await db.one<{ id: string }>(`SELECT id FROM customers WHERE NOT is_walk_in AND active ORDER BY name LIMIT 1`);
    await db.query(`UPDATE customers SET email = 'route.test@gmail.com', user_id = NULL WHERE id = $1`, [c.id]);
    const list = await app.inject({ method: 'GET', url: '/api/portal-invites', headers: h });
    assert.equal(list.statusCode, 200);
    assert.ok((list.json() as Array<{ customerId: string }>).some((r) => r.customerId === c.id));
    const pv = await app.inject({ method: 'GET', url: `/api/portal-invites/preview/${c.id}`, headers: h });
    assert.equal(pv.statusCode, 200);
    assert.match(pv.body, /Online ordering<br>is/);
    const s = await app.inject({ method: 'POST', url: '/api/portal-invites', headers: h,
      payload: { customerIds: [c.id], sendAt: new Date(Date.now() + 3600e3).toISOString() } });
    assert.equal(s.statusCode, 200, s.body);
    assert.equal(s.json().scheduled, 1);
  });
});
