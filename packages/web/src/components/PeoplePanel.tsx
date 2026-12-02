import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { when } from '../lib/format';
import { ask } from './Dialog';

/**
 * The people who can sign in to a customer's account (sub-accounts,
 * 2 Dec 2026). Used on the office's customer page (any account) and in the
 * portal (anyone there sees who is on it; the main contact of a company
 * account adds, changes and removes).
 *
 *   Full   - orders, invoices, statements, payments and the account's details;
 *   Orders - place orders and follow them; no money matters.
 */
interface Person {
  accessId: string; userId: string; name: string; email: string; level: 'Full' | 'Orders'; isMain: boolean;
  addedAt: string; addedBy: string | null; lastLoginAt: string | null; waitingForPassword: boolean;
}

const LEVEL_WORDS: Record<Person['level'], string> = {
  Full: 'Full: orders, invoices, statements and payments',
  Orders: 'Orders only: place and follow orders',
};

export default function PeoplePanel({ base, canManage, note }: { base: string; canManage: boolean; note?: string }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [form, setForm] = useState({ name: '', email: '', level: 'Orders' as Person['level'] });
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => api.get<Person[]>(base).then(setPeople).catch((e) => setError(e instanceof Error ? e.message : 'Could not load'));
  useEffect(() => { void load(); }, [base]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(what: () => Promise<string>, fallback: string) {
    setBusy(true); setError(null); setMsg(null);
    try { setMsg(await what()); await load(); } catch (e) { setError(e instanceof Error ? e.message : fallback); } finally { setBusy(false); }
  }

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    void act(async () => {
      const r = await api.post<{ name: string; email: string; newLogin: boolean; emailed: boolean }>(base, form);
      setForm({ name: '', email: '', level: 'Orders' }); setAdding(false);
      return r.newLogin
        ? `${r.name} added. ${r.emailed ? `We emailed ${r.email} a link to choose a password` : 'Their email could not be sent; they can use "Forgot password?" on the sign-in page'} (or they can use Continue with Google with that email).`
        : `${r.name} added. They already sign in to Alka Vida, so they'll find this account at the top of their page.`;
    }, 'Could not add them');
  };
  const change = (p: Person, level: Person['level']) => act(async () => {
    await api.patch(`${base}/${p.accessId}`, { level });
    return `${p.name} now has ${level === 'Full' ? 'full access' : 'ordering only'}.`;
  }, 'Could not change it');
  const remove = async (p: Person) => {
    if (!(await ask(`Remove ${p.name}? They will no longer be able to sign in to this account. Orders they placed stay on it.`,
      { confirmLabel: 'Remove', danger: true }))) return;
    void act(async () => { await api.del(`${base}/${p.accessId}`); return `${p.name} removed.`; }, 'Could not remove them');
  };

  return (
    <section className="panel">
      <h2 style={{ marginTop: 0 }}>People on this account</h2>
      {note && <p className="small muted" style={{ marginTop: 0 }}>{note}</p>}
      {error && <div className="notice error" role="alert">{error}</div>}
      {msg && <div className="notice ok">{msg}</div>}
      {people === null ? <p className="muted">Loading…</p> : people.length === 0 ? (
        <p className="muted">Nobody signs in to this account yet.</p>
      ) : (
        <table className="table">
          <thead><tr><th>Name</th><th>Email</th><th>Can</th><th>Last signed in</th>{canManage && <th />}</tr></thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.accessId}>
                <td>{p.name}{p.isMain && <span className="chip ok" style={{ marginLeft: 6 }}>Main contact</span>}</td>
                <td>{p.email}</td>
                <td>
                  {canManage && !p.isMain ? (
                    <select aria-label={`Access for ${p.name}`} value={p.level} disabled={busy}
                            onChange={(e) => change(p, e.target.value as Person['level'])}>
                      <option value="Full">{LEVEL_WORDS.Full}</option>
                      <option value="Orders">{LEVEL_WORDS.Orders}</option>
                    </select>
                  ) : LEVEL_WORDS[p.level]}
                </td>
                <td>{p.waitingForPassword ? <span className="muted">Not yet: invitation sent</span> : p.lastLoginAt ? when(p.lastLoginAt) : <span className="muted">Never</span>}</td>
                {canManage && <td>{!p.isMain && <button type="button" className="danger-soft" disabled={busy} onClick={() => remove(p)}>Remove</button>}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canManage && (adding ? (
        <form onSubmit={add} className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10 }}>
          <label>Name<input value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
          <label>Email<input type="email" value={form.email} maxLength={254} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
          <label>Can
            <select value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value as Person['level'] })}>
              <option value="Orders">{LEVEL_WORDS.Orders}</option>
              <option value="Full">{LEVEL_WORDS.Full}</option>
            </select>
          </label>
          <button type="submit" className="approve-soft" disabled={busy}>Add and email them</button>
          <button type="button" className="secondary" onClick={() => setAdding(false)}>Cancel</button>
        </form>
      ) : (
        <button type="button" className="secondary" style={{ marginTop: 10 }} onClick={() => { setMsg(null); setAdding(true); }}>+ Add a person</button>
      ))}
    </section>
  );
}
