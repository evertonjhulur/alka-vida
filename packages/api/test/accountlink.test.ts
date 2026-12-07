/**
 * Existing customers who sign up again under another email (Everton,
 * 2 Dec 2026: Sharon Beckford, Atai Tenn and Yanik Redway were invited at
 * Yahoo and pressed "Continue with Google" with Gmail).
 *
 *  - Their phone is on exactly one customer with an email: no new account; a
 *    link goes to the email on file, and opening it puts the new login on the
 *    existing account and signs them in. The old login is switched off.
 *  - "This isn't me" opens a new account, flagged as before.
 *  - Merging a duplicate into the existing account carries its login across.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { setupFixture, type Fixture } from './helpers.ts';
import { signUp, acceptLinkRequest, googleSignIn, maskEmail } from '../src/services/signup.ts';
import { mergeCustomers } from '../src/services/customers.ts';
import { setGoogleKeysForTests } from '../src/lib/google.ts';
import { login, loadSigningKey } from '../src/lib/auth.ts';
import { setMailSinkForTests, type MailMessage } from '../src/services/documents.ts';
import { UNUSABLE_PASSWORD } from '../src/services/invitations.ts';

let f: Fixture;
const CLIENT = 'test-client.apps.googleusercontent.com';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function googleToken(claims: Record<string, unknown>) {
  const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
  const body = b64({ iss: 'https://accounts.google.com', aud: CLIENT, exp: Math.floor(Date.now() / 1000) + 600, email_verified: true, ...claims });
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}
const sent: MailMessage[] = [];
const tokenIn = (m: MailMessage) => /link-account\?token=([A-Za-z0-9_-]+)/.exec(m.text ?? '')![1];

const details = {
  accountType: 'Individual' as const, firstName: 'Sharon', lastName: 'Beckford',
  addressLine1: '7 Grosvenor Terrace', city: 'Manor Park', parish: 'St Andrew',
};

let sharonId: string;
let oldLoginId: string;

before(async () => {
  f = await setupFixture();
  await loadSigningKey(f.db);
  process.env.GOOGLE_CLIENT_ID = CLIENT;
  setGoogleKeysForTests(async () => [jwk as never]);
  setMailSinkForTests((m) => { sent.push(m); });
  await f.db.query(`INSERT INTO price_tiers (name) VALUES ('Retail') ON CONFLICT DO NOTHING`).catch(() => {});
  // On file from the October upload, invited at Yahoo: a login made by the invitation.
  sharonId = (await f.db.one<{ id: string }>(
    `INSERT INTO customers (name, phone, email, price_tier_id, payment_terms, account_type)
     VALUES ('Sharon Beckford','876-371-2202','shabeck1@yahoo.com',$1,'Due on receipt','Individual') RETURNING id`,
    [f.tierId])).id;
  oldLoginId = (await f.db.one<{ id: string }>(
    `INSERT INTO users (email, name, password_hash, role) VALUES ('shabeck1@yahoo.com','Sharon Beckford','!','customer') RETURNING id`)).id;
  await f.db.query(`UPDATE customers SET user_id = $2 WHERE id = $1`, [sharonId, oldLoginId]);
});
after(async () => {
  setMailSinkForTests(null); setGoogleKeysForTests(null); delete process.env.GOOGLE_CLIENT_ID; await f.close();
});

describe('signing up again with Google', () => {
  test('masked address', () => {
    assert.equal(maskEmail('shabeck1@yahoo.com'), 'sh*****1@yahoo.com');
    assert.equal(maskEmail('al@x.com'), 'a***@x.com');
  });

  test('her phone is on file: no new account, a link to the Yahoo address', async () => {
    const cred = googleToken({ sub: 'g-sharon', email: 'shabeck.sb@gmail.com', given_name: 'Sharon', family_name: 'Beckford' });
    const g = await googleSignIn(f.db, cred);
    assert.equal(g.kind, 'needsDetails');
    const before_ = await f.db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM customers`);
    const r = await signUp(f.db, { ...details, phone: '8763712202', method: 'google', credential: cred });
    assert.ok('linkSent' in r);
    assert.equal((r as { sentTo: string }).sentTo, 'sh*****1@yahoo.com');
    const after_ = await f.db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM customers`);
    assert.equal(after_.n, before_.n, 'no second account');
    assert.equal(sent.at(-1)!.to, 'shabeck1@yahoo.com');
    assert.match(sent.at(-1)!.text ?? '', /shabeck\.sb@gmail\.com/);
  });

  test('a wrong or used link does nothing', async () => {
    assert.equal(await acceptLinkRequest(f.db, 'nonsense'), null);
  });

  test('opening the link: Google login on her account, old login off, signed in', async () => {
    const r = await acceptLinkRequest(f.db, tokenIn(sent.at(-1)!));
    assert.ok(r);
    assert.equal(r!.session.customerId, sharonId);
    const old = await f.db.one<{ active: boolean; email: string }>(`SELECT active, email FROM users WHERE id = $1`, [oldLoginId]);
    assert.equal(old.active, false);
    assert.notEqual(old.email, 'shabeck1@yahoo.com');
    // Next time, Continue with Google goes straight in.
    const g = await googleSignIn(f.db, googleToken({ sub: 'g-sharon', email: 'shabeck.sb@gmail.com' }));
    assert.equal(g.kind, 'signedIn');
    assert.equal((g as { session: { customerId: string } }).session.customerId, sharonId);
    // The link works once.
    assert.equal(await acceptLinkRequest(f.db, tokenIn(sent.at(-1)!)), null);
    const c = await f.db.one<{ email: string; cc_emails: string }>(`SELECT email, cc_emails FROM customers WHERE id = $1`, [sharonId]);
    assert.equal(c.email, 'shabeck1@yahoo.com', 'the email on file stays the main one');
    assert.equal(c.cc_emails, 'shabeck.sb@gmail.com', 'and the Gmail is kept as a copy address');
  });
});

describe('a company and its contact person', () => {
  test('a home sign-up with the company\'s phone: their own account, flagged, no link', async () => {
    const n = sent.length;
    const r = await signUp(f.db, {
      ...details, firstName: 'Marcia', lastName: 'Contact', phone: '876-555-9999',
      method: 'email', email: 'marcia.home@example.com', password: 'water1234',
    });
    assert.ok(!('linkSent' in r), 'Portmore Pharmacy is a business; she signed up as a home');
    assert.equal(sent.length, n, 'nothing emailed to the company');
    const dup = await f.db.one<{ possible_duplicates: string[] }>(
      `SELECT possible_duplicates FROM customers WHERE id = $1`, [(r as { customerId: string }).customerId]);
    assert.deepEqual(dup.possible_duplicates, [f.otherCustomerId]);
  });
});

describe('signing up again with an email and password', () => {
  test('the link puts that email and password on the account', async () => {
    const r = await signUp(f.db, {
      ...details, accountType: 'Corporate', businessName: 'Blue Mountain Offices',
      firstName: 'Blue', lastName: 'Mountain', phone: '876-555-1234',
      method: 'email', email: 'accounts@bluemountain.jm', password: 'water1234',
    });
    assert.ok('linkSent' in r);
    assert.equal(sent.at(-1)!.to, 'ap@bluemountain.jm');
    const ok = await acceptLinkRequest(f.db, tokenIn(sent.at(-1)!));
    assert.equal(ok!.session.customerId, f.customerId);
    assert.ok(await login(f.db, 'accounts@bluemountain.jm', 'water1234'), 'the password works');
  });

  test('"This is a different account": a new account, flagged for the office', async () => {
    const r = await signUp(f.db, {
      ...details, accountType: 'Corporate', businessName: 'Other Co',
      firstName: 'Sam', lastName: 'Other', phone: '876-555-1234',
      method: 'email', email: 'sam.other@example.com', password: 'water1234', notExisting: true,
    });
    assert.ok(!('linkSent' in r));
    const dup = await f.db.one<{ possible_duplicates: string[] }>(
      `SELECT possible_duplicates FROM customers WHERE id = $1`, [(r as { customerId: string }).customerId]);
    assert.ok(dup.possible_duplicates.includes(f.customerId));
  });
});

describe('merging a duplicate carries its login', () => {
  test('Yanik: the Gmail sign-up merged into the Yahoo account keeps signing in, with his order', async () => {
    const oldId = (await f.db.one<{ id: string }>(
      `INSERT INTO customers (name, phone, email, price_tier_id, payment_terms)
       VALUES ('Yanik Redway','876-422-2430','Yanikredway@yahoo.com',$1,'Due on receipt') RETURNING id`, [f.tierId])).id;
    const oldLogin = (await f.db.one<{ id: string }>(
      `INSERT INTO users (email, name, password_hash, role) VALUES ('yanikredway@yahoo.com','Yanik Redway',$1,'customer') RETURNING id`, [UNUSABLE_PASSWORD])).id;
    await f.db.query(`UPDATE customers SET user_id = $2 WHERE id = $1`, [oldId, oldLogin]);
    // Made before this change: a second account with its own Google login.
    const newLogin = (await f.db.one<{ id: string }>(
      `INSERT INTO users (email, name, password_hash, role, google_sub) VALUES ('yanik.a.redway@gmail.com','Yanik Redway','!','customer','g-yanik') RETURNING id`)).id;
    const newId = (await f.db.one<{ id: string }>(
      `INSERT INTO customers (name, phone, email, price_tier_id, payment_terms, user_id)
       VALUES ('Yanik Redway','8764222430','yanik.a.redway@gmail.com',$1,'Cash on delivery',$2) RETURNING id`, [f.tierId, newLogin])).id;
    const r = await mergeCustomers(f.db, f.admin, { survivorId: oldId, mergedId: newId, keepAddress: false });
    assert.equal(r.moved.login, 1);
    const c = await f.db.one<{ user_id: string }>(`SELECT user_id FROM customers WHERE id = $1`, [oldId]);
    assert.equal(c.user_id, newLogin);
    const gone = await f.db.one<{ user_id: string | null }>(`SELECT user_id FROM customers WHERE id = $1`, [newId]);
    assert.equal(gone.user_id, null);
    const old = await f.db.one<{ active: boolean }>(`SELECT active FROM users WHERE id = $1`, [oldLogin]);
    assert.equal(old.active, false);
    const kept = await f.db.one<{ email: string; cc_emails: string }>(`SELECT email, cc_emails FROM customers WHERE id = $1`, [oldId]);
    assert.deepEqual([kept.email, kept.cc_emails], ['Yanikredway@yahoo.com', 'yanik.a.redway@gmail.com']);
    const g = await googleSignIn(f.db, googleToken({ sub: 'g-yanik', email: 'yanik.a.redway@gmail.com' }));
    assert.equal((g as { session: { customerId: string } }).session.customerId, oldId);
  });

  test('merging customers with no logins is unchanged', async () => {
    const a = (await f.db.one<{ id: string }>(`INSERT INTO customers (name, phone, email, price_tier_id) VALUES ('A one','876-100-0001','a1@example.com',$1) RETURNING id`, [f.tierId])).id;
    const b = (await f.db.one<{ id: string }>(`INSERT INTO customers (name, phone, email, price_tier_id) VALUES ('A two','876-100-0002','a2@example.com',$1) RETURNING id`, [f.tierId])).id;
    const r = await mergeCustomers(f.db, f.admin, { survivorId: a, mergedId: b });
    assert.equal(r.moved.login, undefined);
  });
});

describe('a colleague at a company already on file (4 Dec 2026)', () => {
  test('business names that are the same company', async () => {
    const { sameBusiness } = await import('../src/services/signup.ts');
    assert.equal(sameBusiness('AtPoint', 'Atpoint'), true);
    assert.equal(sameBusiness('Rubis', 'Rubis Energy Jamaica Ltd'), true);
    assert.equal(sameBusiness('Complete Sourcing LTD.', 'Complete Sourcing'), true);
    assert.equal(sameBusiness('JMMB', 'JMMB Bank'), false, 'too short to match on the start');
    assert.equal(sameBusiness('Paper Boy', 'Broken Plate'), false);
  });

  test('a business sign-up named like a company on file is flagged, not linked', async () => {
    await f.db.query(`INSERT INTO customers (name, phone, email, price_tier_id, account_type) VALUES ('Atpoint','876-275-2235','chad.mullings@atpointbpo.com',$1,'Corporate')`, [f.tierId]);
    const n = sent.length;
    const r = await signUp(f.db, {
      ...details, accountType: 'Corporate', businessName: 'AtPoint', firstName: 'Cindy', lastName: 'Maresh',
      phone: '979-559-2908', method: 'email', email: 'cmaresh@mirandrs.com', password: 'water1234',
    });
    assert.ok(!('linkSent' in r));
    assert.equal(sent.length, n, 'nothing emailed: a name is not enough to link');
    const c = await f.db.one<{ possible_duplicates: string[] }>(`SELECT possible_duplicates FROM customers WHERE id = $1`, [(r as { customerId: string }).customerId]);
    const atpoint = (await f.db.one<{ id: string }>(`SELECT id FROM customers WHERE name = 'Atpoint'`)).id;
    assert.deepEqual(c.possible_duplicates, [atpoint]);
  });

  test('added as a colleague: the main contact stays; she signs in to the company account', async () => {
    const atpoint = (await f.db.one<{ id: string }>(`SELECT id FROM customers WHERE name = 'Atpoint'`)).id;
    const chad = (await f.db.one<{ id: string }>(
      `INSERT INTO users (email, name, password_hash, role, last_login_at) VALUES ('chad.mullings@atpointbpo.com','Chad','x','customer', now()) RETURNING id`)).id;
    await f.db.query(`UPDATE customers SET user_id = $2 WHERE id = $1`, [atpoint, chad]);
    const signup = (await f.db.one<{ id: string; user_id: string }>(`SELECT id, user_id FROM customers WHERE name = 'AtPoint'`));
    const r = await mergeCustomers(f.db, f.admin, { survivorId: atpoint, mergedId: signup.id, newLogin: 'colleague', colleagueLevel: 'Orders' });
    assert.equal(r.moved.login_colleague, 1);
    const main = await f.db.one<{ user_id: string; cc_emails: string | null }>(`SELECT user_id, cc_emails FROM customers WHERE id = $1`, [atpoint]);
    assert.equal(main.user_id, chad, 'Chad stays the main contact');
    assert.equal(main.cc_emails, null, 'a colleague is not copied on invoices');
    const acc = await f.db.query<{ user_id: string; level: string; is_main: boolean }>(
      `SELECT user_id, level, is_main FROM account_access WHERE customer_id = $1 AND removed_at IS NULL ORDER BY is_main DESC`, [atpoint]);
    assert.deepEqual(acc.map((a) => [a.user_id, a.level, a.is_main]), [[chad, 'Full', true], [signup.user_id, 'Orders', false]]);
    const ok = await login(f.db, 'cmaresh@mirandrs.com', 'water1234');
    assert.equal(ok!.session.customerId, atpoint);
  });

  test('auto: a used main login is kept, the newcomer joins as a colleague', async () => {
    const owner = (await f.db.one<{ id: string }>(
      `INSERT INTO users (email, name, password_hash, role, last_login_at) VALUES ('owner@shop.jm','Owner','x','customer', now()) RETURNING id`)).id;
    const shop = (await f.db.one<{ id: string }>(
      `INSERT INTO customers (name, phone, email, price_tier_id, user_id) VALUES ('Corner Shop','876-111-2222','owner@shop.jm',$1,$2) RETURNING id`, [f.tierId, owner])).id;
    const other = (await f.db.one<{ id: string }>(
      `INSERT INTO users (email, name, password_hash, role) VALUES ('clerk@shop.jm','Clerk','!','customer') RETURNING id`)).id;
    const dup = (await f.db.one<{ id: string }>(
      `INSERT INTO customers (name, phone, email, price_tier_id, user_id) VALUES ('Corner Shop 2','876-111-3333','clerk@shop.jm',$1,$2) RETURNING id`, [f.tierId, other])).id;
    const r = await mergeCustomers(f.db, f.admin, { survivorId: shop, mergedId: dup });
    assert.equal(r.moved.login_colleague, 1);
    const main = await f.db.one<{ user_id: string }>(`SELECT user_id FROM customers WHERE id = $1`, [shop]);
    assert.equal(main.user_id, owner);
    const lvl = await f.db.one<{ level: string }>(`SELECT level FROM account_access WHERE customer_id = $1 AND user_id = $2 AND removed_at IS NULL`, [shop, other]);
    assert.equal(lvl.level, 'Full');
  });
});
