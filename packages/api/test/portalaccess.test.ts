/**
 * Getting existing customers into their accounts (Everton, 30 Nov 2026):
 * Forgot password makes the login for a customer brought across from
 * QuickBooks, and email wording greets by first name ({name}).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { requestPasswordReset, acceptInvitation, inviteeFor } from '../src/services/invitations.ts';
import { setMailSinkForTests, type MailMessage } from '../src/services/documents.ts';
import { fillBlanks, filledWording, setWording } from '../src/services/emailwording.ts';
import { verifyPassword } from '../src/lib/auth.ts';

let f: Fixture;
const sent: MailMessage[] = [];

before(async () => {
  f = await setupFixture();
  setMailSinkForTests((m) => { sent.push(m); });
});
after(async () => { setMailSinkForTests(null); await f.close(); });

const customer = (name: string, email: string | null, extra: { contact?: string; type?: string; active?: boolean } = {}) =>
  f.db.one<{ id: string }>(
    `INSERT INTO customers (name, email, phone, contact_person, account_type, active)
     VALUES ($1,$2,'876-555-1111',$3,$4,$5) RETURNING id`,
    [name, email, extra.contact ?? null, extra.type ?? 'Individual', extra.active ?? true],
  );

describe('Forgot password for a customer with no login yet', () => {
  test('makes the login, links it, and the link sets their password', async () => {
    const c = await customer('Jacqueline Stewart', ' Jacque_Jay@Hotmail.com ');
    const n = sent.length;
    const r = await requestPasswordReset(f.db, 'jacque_jay@hotmail.com');
    assert.equal(r.sent, true);
    assert.equal(sent.length, n + 1);
    const mail = sent.at(-1)!;
    assert.equal(mail.subject, 'Set your Alka Vida password');
    assert.match(mail.text, /Good day Jacqueline,/);

    const row = await f.db.one<{ user_id: string }>(`SELECT user_id FROM customers WHERE id = $1`, [c.id]);
    assert.ok(row.user_id, 'customer now has a login');
    const u = await f.db.one<{ role: string; email: string; password_hash: string }>(
      `SELECT role, email, password_hash FROM users WHERE id = $1`, [row.user_id]);
    assert.equal(u.role, 'customer');
    assert.equal(u.email, 'jacque_jay@hotmail.com');
    // Nobody can sign in until the link is used.
    assert.equal(await verifyPassword('anything', u.password_hash), false);

    const token = /token=([A-Za-z0-9_-]+)/.exec(mail.text)![1];
    assert.equal((await inviteeFor(f.db, token))?.purpose, 'invite');
    await acceptInvitation(f.db, token, 'my-own-password');
    const after = await f.db.one<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = $1`, [row.user_id]);
    assert.equal(await verifyPassword('my-own-password', after.password_hash), true);

    // Asking again later is an ordinary reset of that same login, not a second login.
    await f.db.query(`UPDATE user_invitations SET created_at = now() - interval '5 minutes'`);
    const again = await requestPasswordReset(f.db, 'JACQUE_JAY@hotmail.com');
    assert.equal(again.sent, true);
    assert.equal(sent.at(-1)!.subject, 'Reset your Alka Vida password');
    const logins = await f.db.one<{ n: number }>(`SELECT COUNT(*)::int AS n FROM users WHERE lower(email) = 'jacque_jay@hotmail.com'`);
    assert.equal(logins.n, 1);
  });

  test('a business is greeted by its contact person, or by nobody', async () => {
    await customer('Lightfire Partners', 'facilities@lightfire.example', { type: 'Corporate', contact: 'Ms. Andrea Fullwood' });
    await customer('Paper Boy', 'accounts@paperboy.example', { type: 'Corporate' });
    await requestPasswordReset(f.db, 'facilities@lightfire.example');
    assert.match(sent.at(-1)!.text, /Good day Andrea,/);
    await requestPasswordReset(f.db, 'accounts@paperboy.example');
    assert.match(sent.at(-1)!.text, /Good day,/);
  });

  test('sends nothing when the email is on two accounts, an inactive one, or none', async () => {
    await customer('Imperial Optical Spanish Town', 'io@shared.example', { type: 'Corporate' });
    await customer('Imperial Optical Caledonia', 'io@shared.example', { type: 'Corporate' });
    await customer('Gone Away', 'gone@away.example', { active: false });
    const n = sent.length;
    assert.equal((await requestPasswordReset(f.db, 'io@shared.example')).sent, false);
    assert.equal((await requestPasswordReset(f.db, 'gone@away.example')).sent, false);
    assert.equal((await requestPasswordReset(f.db, 'nobody@nowhere.example')).sent, false);
    assert.equal(sent.length, n);
    const made = await f.db.one<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM users WHERE email IN ('io@shared.example','gone@away.example')`);
    assert.equal(made.n, 0);
  });
});

describe('{name} in email wording', () => {
  test('empty name drops cleanly', () => {
    assert.equal(fillBlanks('Good day {name},', { '{name}': '' }), 'Good day,');
    assert.equal(fillBlanks('Good day {name},', { '{name}': 'Maureen' }), 'Good day Maureen,');
    assert.equal(fillBlanks('Keep {unknown} as typed', {}), 'Keep {unknown} as typed');
  });

  test('the statement greets the first name', async () => {
    await setWording(f.db, f.admin, 'statement', {
      subject: 'Your Alka Vida statement of account',
      message: 'Good day {name},\n\nYour balance is {balance}.',
    });
    const m = await customer('Maureen Williams/Rose Green', 'maureen@example.com');
    const w = await filledWording(f.db, 'statement', [m.id]);
    assert.match(w.message, /^Good day Maureen,/);
    const b = await customer('Broken Plate Jamaica', 'bp@example.com', { type: 'Corporate' });
    assert.match((await filledWording(f.db, 'statement', [b.id])).message, /^Good day,/);
  });
});

describe('Portal invitations', () => {
  test('scheduled invites go at their time, make the login, and the link works for 14 days', async () => {
    const { scheduleInvites, sendDueInvites, inviteBoard, cancelInvites } = await import('../src/services/portalinvites.ts');
    const g = await customer('Gloria Gmail/Second Person', 'gloria@gmail.com');
    const o = await customer('Office Co', 'accounts@officeco.example', { type: 'Corporate', contact: 'Mr. Owen Brown' });
    const none = await customer('No Mail', '');
    const later = await customer('Later Person', 'later@example.com');

    const at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const r = await scheduleInvites(f.db, f.admin, [g.id, o.id, none.id], at);
    assert.equal(r.scheduled, 2);
    assert.deepEqual(r.skipped.map((s) => s.reason), ['no usable email on file']);
    const again = await scheduleInvites(f.db, f.admin, [g.id], at);
    assert.equal(again.scheduled, 0, 'not scheduled twice');

    // Not yet due.
    const n = sent.length;
    assert.deepEqual(await sendDueInvites(f.db), { sent: 0, failed: 0 });
    assert.equal(sent.length, n);

    // A cancelled one never goes.
    const l = await scheduleInvites(f.db, f.admin, [later.id], at);
    assert.equal(l.scheduled, 1);
    const board0 = await inviteBoard(f.db, f.admin);
    const laterRow = board0.find((b) => b.customerId === later.id)!;
    assert.equal(laterRow.status, 'Scheduled');
    assert.equal(await cancelInvites(f.db, f.admin, [laterRow.scheduledId!]), 1);

    const res = await sendDueInvites(f.db, new Date(Date.now() + 2 * 60 * 60 * 1000));
    assert.deepEqual(res, { sent: 2, failed: 0 });
    const mails = sent.slice(n);
    assert.equal(mails.length, 2);
    const gm = mails.find((m) => m.to === 'gloria@gmail.com')!;
    assert.equal(gm.subject, 'Online ordering is here, Gloria!');
    assert.match(gm.html!, /Online ordering<br>is/);
    assert.match(gm.html!, /1-click sign in/);
    assert.ok(gm.html!.indexOf('Sign in with Google') < gm.html!.indexOf('Set my password'), 'Gmail leads with Google');
    const om = mails.find((m) => m.to === 'accounts@officeco.example')!;
    assert.equal(om.subject, 'Online ordering is here, Owen!');
    assert.ok(om.html!.indexOf('Set my password') < om.html!.indexOf('Sign in with Google'), 'others lead with the password');

    // The link sets their password and lasts 14 days.
    const token = /token=([A-Za-z0-9_-]+)/.exec(gm.text)![1];
    const inv = await f.db.one<{ days: number }>(
      `SELECT round(extract(epoch FROM expires_at - now()) / 86400)::int AS days FROM user_invitations
       WHERE used_at IS NULL AND user_id = (SELECT user_id FROM customers WHERE id = $1)`, [g.id]);
    assert.equal(inv.days, 14);
    await acceptInvitation(f.db, token, 'gloria-password');

    const board = new Map((await inviteBoard(f.db, f.admin)).map((b) => [b.customerId, b]));
    assert.equal(board.get(g.id)!.status, 'Signed in');
    assert.equal(board.get(o.id)!.status, 'Invited');
    assert.equal(board.get(later.id)!.status, 'Not invited');
    // Once they sign in themselves, they are not invited again.
    const r2 = await scheduleInvites(f.db, f.admin, [g.id], at);
    assert.deepEqual(r2.skipped.map((s) => s.reason), ['already signs in']);
  });
});
