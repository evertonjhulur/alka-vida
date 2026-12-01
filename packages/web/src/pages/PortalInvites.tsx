import { useEffect, useMemo, useState } from 'react';
import { api, type Session } from '../lib/api';
import { money, when, time } from '../lib/format';

/**
 * Online invitations (Everton, 30 Nov 2026): invite existing customers to
 * their accounts at alkavidaja.com. Tick who, choose when, and the app sends
 * each customer their own email at that time. Customers who owe are ticked to
 * start, the first wave he chose.
 */

interface Row {
  customerId: string; name: string; email: string; usableEmail: boolean; google: boolean;
  balanceCents: number; status: 'Signed in' | 'Scheduled' | 'Invited' | 'Failed' | 'Not invited';
  statusAt: string | null; detail: string | null; scheduledId: string | null;
}

type Show = 'Can invite' | 'Owes money' | 'Scheduled' | 'Invited' | 'Signed in' | 'Failed' | 'No email' | 'All';
const SHOWS: Show[] = ['Can invite', 'Owes money', 'Scheduled', 'Invited', 'Signed in', 'Failed', 'No email', 'All'];

/** Tomorrow 9:00 Jamaica time, as the date-time box wants it. */
function nineTomorrow(): string {
  const now = new Date(Date.now() - 5 * 3600 * 1000); // Jamaica is UTC-5 all year
  now.setUTCDate(now.getUTCDate() + 1);
  return `${now.toISOString().slice(0, 10)}T09:00`;
}

export default function PortalInvites({ session }: { session: Session }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [show, setShow] = useState<Show>('Owes money');
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [sendAt, setSendAt] = useState(nineTomorrow());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const isAdmin = session.role === 'admin';

  const load = () => api.get<Row[]>('/api/portal-invites').then((r) => {
    setRows(r);
    setTicked(new Set(r.filter((x) => x.usableEmail && x.balanceCents > 0 && x.status === 'Not invited').map((x) => x.customerId)));
  }).catch((e) => setErr(e.message));
  useEffect(() => { if (isAdmin) void load(); }, [isAdmin]);

  const canInvite = (r: Row) => r.usableEmail && (r.status === 'Not invited' || r.status === 'Invited' || r.status === 'Failed');
  const shown = useMemo(() => (rows ?? []).filter((r) => {
    switch (show) {
      case 'Can invite': return canInvite(r);
      case 'Owes money': return r.balanceCents > 0;
      case 'No email': return !r.usableEmail;
      case 'All': return true;
      default: return r.status === show;
    }
  }), [rows, show]);

  if (!isAdmin) return <div className="notice">Only administrators can invite customers.</div>;
  if (!rows) return err ? <div className="notice error">{err}</div> : <p className="muted">Loading…</p>;

  const count = (s: Row['status']) => rows.filter((r) => r.status === s).length;
  const tickedRows = rows.filter((r) => ticked.has(r.customerId));
  const toggle = (id: string) => setTicked((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allShownTickable = shown.filter(canInvite);
  const allTicked = allShownTickable.length > 0 && allShownTickable.every((r) => ticked.has(r.customerId));

  const schedule = async () => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const at = new Date(`${sendAt}:00-05:00`).toISOString();
      const r = await api.post<{ scheduled: number; skipped: Array<{ name: string; reason: string }> }>(
        '/api/portal-invites', { customerIds: [...ticked], sendAt: at });
      setMsg(`${r.scheduled} invitation${r.scheduled === 1 ? '' : 's'} will go out ${when(sendAt.slice(0, 10))} at ${sendAt.slice(11)}.`
        + (r.skipped.length ? ` Left out: ${r.skipped.map((s) => `${s.name} (${s.reason})`).join(', ')}.` : ''));
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const cancel = async (ids: string[]) => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api.post<{ cancelled: number }>('/api/portal-invites/cancel', { inviteIds: ids });
      setMsg(`${r.cancelled} scheduled invitation${r.cancelled === 1 ? '' : 's'} cancelled.`);
      await load();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const preview = (id: string) => window.open(`/api/portal-invites/preview/${id}`, '_blank', 'noopener');
  const scheduledIds = rows.filter((r) => r.scheduledId).map((r) => r.scheduledId!) ;

  return (
    <>
      <h1>Online invitations</h1>
      <p className="subtitle">Invite customers to see their account and order at alkavidaja.com. Each gets their own email with a one-click Google sign-in and a personal link to set a password (good for 14 days).</p>
      {err && <div className="notice error">{err}</div>}
      {msg && <div className="notice ok">{msg}</div>}

      <div className="row" style={{ gap: 16, flexWrap: 'wrap', margin: '8px 0 14px' }}>
        <span className="pill">Not invited {count('Not invited')}</span>
        <span className="pill">Scheduled {count('Scheduled')}</span>
        <span className="pill">Invited {count('Invited')}</span>
        <span className="pill">Signed in {count('Signed in')}</span>
        {count('Failed') > 0 && <span className="pill">Failed {count('Failed')}</span>}
      </div>

      <div className="panel" style={{ marginBottom: 14 }}>
        <div className="row" style={{ alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          <div className="field">
            <label htmlFor="pi-at">Send at (Jamaica time)</label>
            <input id="pi-at" type="datetime-local" value={sendAt} onChange={(e) => setSendAt(e.target.value)} />
          </div>
          <button type="button" className="go" disabled={busy || ticked.size === 0} onClick={schedule}>
            Schedule {ticked.size} invitation{ticked.size === 1 ? '' : 's'}
          </button>
          {tickedRows[0] && <button type="button" className="secondary" onClick={() => preview(tickedRows[0].customerId)}>
            Preview ({tickedRows[0].name})</button>}
          {scheduledIds.length > 0 && <button type="button" className="danger-soft" disabled={busy} onClick={() => cancel(scheduledIds)}>
            Cancel all {scheduledIds.length} scheduled</button>}
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>Gmail addresses lead with "Sign in with Google"; other addresses lead with "Set my password". Customers who already sign in are never invited again.</p>
      </div>

      <div className="row" style={{ alignItems: 'center', gap: 10, marginBottom: 8 }}>
        <label htmlFor="pi-show">Show</label>
        <select id="pi-show" value={show} onChange={(e) => setShow(e.target.value as Show)}>
          {SHOWS.map((s) => <option key={s}>{s}</option>)}
        </select>
        <span className="muted small">{shown.length} customer{shown.length === 1 ? '' : 's'} · {ticked.size} ticked</span>
      </div>

      <table>
        <thead><tr>
          <th style={{ width: 32 }}>
            <input type="checkbox" aria-label="Tick all shown" checked={allTicked} onChange={() => setTicked((t) => {
              const n = new Set(t);
              for (const r of allShownTickable) { if (allTicked) n.delete(r.customerId); else n.add(r.customerId); }
              return n;
            })} />
          </th>
          <th>Customer</th><th>Email</th><th className="num">Owes</th><th>Status</th><th />
        </tr></thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.customerId}>
              <td><input type="checkbox" aria-label={`Invite ${r.name}`} disabled={!canInvite(r)}
                         checked={ticked.has(r.customerId)} onChange={() => toggle(r.customerId)} /></td>
              <td>{r.name}</td>
              <td>{r.email || <span className="muted">none</span>}
                {r.email && !r.usableEmail && <div className="muted small">not a usable address</div>}
                {r.google && <div className="muted small">Gmail: Google sign-in</div>}</td>
              <td className="num">{r.balanceCents > 0 ? money(r.balanceCents) : '—'}</td>
              <td>{r.status}{r.statusAt && <div className="muted small">{when(r.statusAt)} {time(r.statusAt)}</div>}
                {r.detail && <div className="muted small">{r.detail}</div>}</td>
              <td>{r.scheduledId
                ? <button type="button" className="link" disabled={busy} onClick={() => cancel([r.scheduledId!])}>Cancel</button>
                : r.usableEmail ? <button type="button" className="link" onClick={() => preview(r.customerId)}>Preview</button> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
