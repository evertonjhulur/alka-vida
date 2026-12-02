import { useEffect, useState } from 'react';
import { api, setSession, type Session } from '../lib/api';

/**
 * One person, several accounts (sub-accounts, 2 Dec 2026): a contact person's
 * company account and their own, or one email shared by several accounts.
 * Shows which account they are in and switches to another. Nothing shows
 * for a login with one account.
 */
interface Choice { customerId: string; name: string; level: 'Full' | 'Orders'; isMain: boolean }

export default function AccountSwitcher({ session }: { session: Session }) {
  const [accounts, setAccounts] = useState<Choice[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const many = (session.accountCount ?? 1) > 1;
  useEffect(() => {
    if (!many) return;
    api.get<{ accounts: Choice[] }>('/api/portal/accounts').then((r) => setAccounts(r.accounts)).catch(() => {});
  }, [many, session.customerId]);
  if (!many || accounts.length < 2) return null;

  async function switchTo(customerId: string) {
    if (customerId === session.customerId) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ session: Session }>('/api/portal/switch', { customerId });
      setSession({ ...session, ...r.session });
      // A clean start in the other account: every screen re-reads its data.
      window.location.hash = '#/portal/home';
      window.location.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not switch');
      setBusy(false);
    }
  }

  return (
    <div className="panel" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '10px 14px', marginBottom: 14 }}>
      <label htmlFor="account-switch" className="small muted" style={{ margin: 0 }}>You're in the account for</label>
      <select id="account-switch" value={session.customerId ?? ''} disabled={busy}
              onChange={(e) => switchTo(e.target.value)} style={{ minWidth: 220 }}>
        {accounts.map((a) => (
          <option key={a.customerId} value={a.customerId}>
            {a.name}{a.level === 'Orders' ? ' (ordering only)' : ''}
          </option>
        ))}
      </select>
      {error && <span className="small" style={{ color: 'var(--bad)' }}>{error}</span>}
    </div>
  );
}
