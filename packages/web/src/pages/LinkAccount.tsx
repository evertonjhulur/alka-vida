import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, type Session } from '../lib/api';
import Logo from '../components/Logo';
import { startedSession } from './Login';

/**
 * The link emailed to an existing customer who tried to open a second
 * account under another email (2 Dec 2026). Opening it puts that login on
 * their account and signs them in.
 */
export default function LinkAccount({ onSignedIn }: { onSignedIn: (s: Session) => void }) {
  const token = new URLSearchParams(useLocation().search).get('token') ?? '';
  const navigate = useNavigate();
  const [state, setState] = useState<'checking' | 'ok' | 'bad'>('checking');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    api.post<{ linked: boolean; session?: Session; customerName?: string }>('/api/auth/link-account', { token })
      .then((r) => {
        if (!r.linked || !r.session) { setState('bad'); return; }
        startedSession(r.session, onSignedIn);
        setName(r.session.name.split(' ')[0]);
        setState('ok');
      })
      .catch((e) => { setError(e instanceof Error ? e.message : null); setState('bad'); });
  }, [token, onSignedIn]);
  return (
    <div className="auth-page">
      <div className="auth-top"><Link to="/">‹ Back to alkavidaja.com</Link></div>
      <main className="auth-col">
        <Link to="/" className="auth-logo" aria-label="Alka Vida home"><Logo height={84} /></Link>
        <div className="auth-card center">
          {state === 'checking' && <p>Linking your account…</p>}
          {state === 'ok' && <>
            <h1 className="auth-h1">Welcome back{name ? `, ${name}` : ''}</h1>
            <p>You're signed in to your account, with your orders, invoices and bottles. Next time, sign in the same way.</p>
            <div className="auth-actions">
              <button type="button" className="auth-submit" onClick={() => navigate('/portal/order')}>Order water</button>
              <button type="button" className="auth-submit outline" onClick={() => navigate('/')}>Go to my account</button>
            </div>
          </>}
          {state === 'bad' && <>
            <h1 className="auth-h1">This link can't be used</h1>
            <p>{error ?? 'It may have been used already, or be more than 3 days old.'} If you've already opened it, just sign in.
              Otherwise call us on 876-528-6112.</p>
            <Link to="/sign-in" className="auth-submit">Sign in</Link>
          </>}
        </div>
      </main>
    </div>
  );
}
