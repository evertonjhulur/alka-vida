import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { date as isoDate, day, time, todayInJamaica, when } from '../lib/format';

/**
 * Reminders history (Everton, 30 Nov 2026).
 *
 * For a delivery day (or a stretch of days): every customer due that day,
 * every reminder sent to them - WhatsApp or email, when, and by whom - and
 * whether an order came in. Customers due but never reminded stand out.
 *
 * For WhatsApp the time is when "Send on WhatsApp" was pressed in the app:
 * the app cannot see whether send was then pressed inside WhatsApp.
 *
 * ?customer=<id> shows one customer over the last two months (the link from
 * their page). Office side only: customers never see this.
 */

export interface HistorySend {
  channel: 'WhatsApp' | 'Email'; at: string; by: string | null; byId: string | null; ok: boolean; detail: string | null;
}
export type Outcome = 'OrderedAfter' | 'AlreadyOrdered' | 'NoOrder' | 'NoReminderNeeded' | 'NotReminded' | 'NotYet';
export interface HistoryRow {
  customerId: string; name: string; zone: string | null; forDate: string; due: boolean;
  sends: HistorySend[];
  order: { id: string; number: string; placedAt: string; status: string } | null;
  outcome: Outcome;
}
interface Data {
  from: string; to: string; today: string; rows: HistoryRow[]; senders: Array<{ id: string | null; name: string }>;
}

export const OUTCOME: Record<Outcome, [string, string]> = {
  OrderedAfter: ['Ordered after the reminder', 'ok'],
  AlreadyOrdered: ['Had already ordered', 'neutral'],
  NoOrder: ['Reminded, no order', 'warn'],
  NoReminderNeeded: ['Ordered without a reminder', 'muted'],
  NotReminded: ['Not reminded', 'bad'],
  NotYet: ['Not reminded yet', 'neutral'],
};

/** The words and colour for a result; a day still to come has no order "yet". */
export function outcomeOf(r: HistoryRow, today: string = todayInJamaica()): [string, string] {
  if (r.outcome === 'NoOrder' && r.forDate >= today) return ['Reminded, no order yet', 'neutral'];
  return OUTCOME[r.outcome];
}

export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "Sun 29 Nov, 4:12 pm", or just "4:12 pm" today. */
export function stamp(at: string): string {
  return isoDate(at) === todayInJamaica() ? `today, ${time(at)}` : `${day(at)}, ${time(at)}`;
}

/** One line per reminder: "WhatsApp · Sun 29 Nov, 4:12 pm · Shanice Brown". */
export function SendLines({ sends }: { sends: HistorySend[] }) {
  if (sends.length === 0) return <span className="muted">—</span>;
  return (
    <>
      {sends.map((s, i) => (
        <div key={i} className={s.ok ? undefined : 'small'} style={s.ok ? undefined : { color: 'var(--bad)' }}>
          <strong>{s.channel}{s.ok ? '' : ' failed'}</strong> · {stamp(s.at)}{s.by ? ` · ${s.by}` : ''}
          {!s.ok && s.detail ? ` (${s.detail})` : ''}
        </div>
      ))}
    </>
  );
}

const SHOW = [
  ['all', 'Everyone'],
  ['reminded', 'Reminded'],
  ['missed', 'Due, not reminded'],
  ['ordered', 'Ordered'],
  ['noorder', 'Reminded, no order'],
] as const;
type Show = (typeof SHOW)[number][0];

export default function ReminderHistory() {
  const [params, setParams] = useSearchParams();
  const customer = params.get('customer');
  const today = todayInJamaica();
  const from = params.get('from') || (customer ? addDays(today, -60) : today);
  const to = params.get('to') || (customer ? addDays(today, 1) : from);

  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sender, setSender] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [search, setSearch] = useState('');
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    setLoading(true); setError(null);
    const q = new URLSearchParams({ from, to });
    if (customer) q.set('customer', customer);
    api.get<Data>(`/api/reminders/history?${q}`)
      .then((r) => { if (mine === seq.current) setData(r); })
      .catch((e) => { if (mine === seq.current) { setData(null); setError(e.message); } })
      .finally(() => { if (mine === seq.current) setLoading(false); });
  }, [from, to, customer]);

  function setRange(f: string, t: string) {
    const next = new URLSearchParams(params);
    next.set('from', f); next.set('to', t < f ? f : t);
    setParams(next, { replace: true });
  }
  const span = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;
  const oneDay = from === to;

  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (data?.rows ?? []).filter((r) => {
      if (s && !r.name.toLowerCase().includes(s)) return false;
      if (sender && !r.sends.some((x) => (x.byId ?? x.by) === sender)) return false;
      switch (show) {
        case 'reminded': return r.sends.some((x) => x.ok);
        case 'missed': return r.outcome === 'NotReminded' || r.outcome === 'NotYet';
        case 'ordered': return !!r.order;
        case 'noorder': return r.outcome === 'NoOrder';
        default: return true;
      }
    });
  }, [data, search, sender, show]);

  const all = data?.rows ?? [];
  const reminded = all.filter((r) => r.sends.some((x) => x.ok));
  const byWa = reminded.filter((r) => r.sends.some((x) => x.ok && x.channel === 'WhatsApp')).length;
  const byEmail = reminded.filter((r) => r.sends.some((x) => x.ok && x.channel === 'Email')).length;
  const missed = all.filter((r) => r.outcome === 'NotReminded').length;
  const notYet = all.filter((r) => r.outcome === 'NotYet').length;
  const orderedAfter = all.filter((r) => r.outcome === 'OrderedAfter').length;
  const customerName = customer ? all[0]?.name : null;

  return (
    <>
      <h1>{customer ? `Order reminders${customerName ? `: ${customerName}` : ''}` : 'Order reminders: history'}</h1>
      <p className="subtitle">
        Who was reminded to order, when, how and by whom, and whether an order came in. For WhatsApp the time is
        when <strong>Send on WhatsApp</strong> was pressed in the app.
        {customer && <> <Link to="/reminders/history">Show everyone</Link> · <Link to={`/customers/${customer}`}>Their page</Link></>}
      </p>

      {error && <div className="notice error">{error}</div>}

      <div className="panel">
        <div className="filter-row">
          <div className="field">
            <label htmlFor="rh-from">{oneDay ? 'Delivery day' : 'From'}</label>
            <input id="rh-from" type="date" value={from} onChange={(e) => e.target.value && setRange(e.target.value, oneDay ? e.target.value : to)} />
          </div>
          {!oneDay && (
            <div className="field">
              <label htmlFor="rh-to">To</label>
              <input id="rh-to" type="date" value={to} min={from} onChange={(e) => e.target.value && setRange(from, e.target.value)} />
            </div>
          )}
          <button type="button" className="secondary" aria-label="Earlier" onClick={() => setRange(addDays(from, -span), addDays(to, -span))}>‹ Earlier</button>
          <button type="button" className="secondary" aria-label="Later" onClick={() => setRange(addDays(from, span), addDays(to, span))}>Later ›</button>
          <button type="button" className="secondary" onClick={() => setRange(today, today)}>Today</button>
          <button type="button" className="secondary" onClick={() => setRange(addDays(today, 1), addDays(today, 1))}>Tomorrow</button>
          <button type="button" className="secondary" onClick={() => setRange(addDays(today, -6), today)}>Last 7 days</button>
        </div>
        <div className="filter-row" style={{ marginTop: 10 }}>
          <div className="field">
            <label htmlFor="rh-show">Show</label>
            <select id="rh-show" value={show} onChange={(e) => setShow(e.target.value as Show)}>
              {SHOW.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="rh-by">Sent by</label>
            <select id="rh-by" value={sender} onChange={(e) => setSender(e.target.value)}>
              <option value="">Anyone</option>
              {(data?.senders ?? []).map((s) => <option key={s.id ?? s.name} value={s.id ?? s.name}>{s.name}</option>)}
            </select>
          </div>
          {!customer && (
            <div className="field">
              <label htmlFor="rh-q">Customer</label>
              <input id="rh-q" type="search" placeholder="Type a name" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          )}
        </div>
        {data && (
          <p className="small" style={{ marginBottom: 0 }}>
            {!customer && <><strong>{all.filter((r) => r.due).length}</strong> due · </>}
            <strong>{reminded.length}</strong> reminded ({byWa} WhatsApp, {byEmail} email) ·{' '}
            <strong>{orderedAfter}</strong> ordered after the reminder
            {missed > 0 && <> · <strong style={{ color: 'var(--bad)' }}>{missed}</strong> due and not reminded</>}
            {notYet > 0 && <> · <strong>{notYet}</strong> not reminded yet</>}
            <span className="muted"> · {oneDay ? `for ${when(from)}` : `${when(from)} to ${when(to)}`}</span>
          </p>
        )}
      </div>

      {loading && !data && <p className="muted">Loading…</p>}
      {data && rows.length === 0 && (
        <p className="muted">{all.length === 0 ? 'No one was due or reminded on these days.' : 'Nobody matches these filters.'}</p>
      )}

      {rows.length > 0 && (
        <div className="panel phone-cards">
          <table>
            <thead>
              <tr>
                {!oneDay && <th>Delivery day</th>}
                {!customer && <th>Customer</th>}
                <th>Reminder sent</th>
                <th>Order for that day</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const [label, tone] = outcomeOf(r, data?.today);
                return (
                  <tr key={`${r.customerId}|${r.forDate}`}>
                    {!oneDay && <td data-label="Day" className={customer ? 'lead' : undefined}>{when(r.forDate)}</td>}
                    {!customer && (
                      <td className="lead">
                        <Link to={`/customers/${r.customerId}`}><strong>{r.name}</strong></Link>
                        {r.zone && <span className="muted small"> · {r.zone}</span>}
                        {!r.due && <div className="muted small">Not due that day by their delivery days now</div>}
                      </td>
                    )}
                    <td data-label="Sent"><SendLines sends={r.sends} /></td>
                    <td data-label="Order">
                      {r.order
                        ? <>{r.order.number} <span className="muted small">· placed {stamp(r.order.placedAt)} · {r.order.status}</span></>
                        : <span className="muted">None</span>}
                    </td>
                    <td data-label="Result"><span className={`chip ${tone}`} style={{ whiteSpace: 'nowrap' }}>{label}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="muted small">
        "Due" goes by each customer's delivery days (or their zone's) as they are set now. A reminder ticked off with
        undo does not show, because it was never sent.
      </p>
    </>
  );
}

/**
 * On the customer's page (office side): their latest order reminders, and
 * any delivery day they were due but not reminded, with a link to the rest.
 */
export function CustomerReminders({ customerId }: { customerId: string }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  useEffect(() => {
    const today = todayInJamaica();
    const q = new URLSearchParams({ from: addDays(today, -30), to: addDays(today, 1), customer: customerId });
    api.get<Data>(`/api/reminders/history?${q}`).then((r) => setRows(r.rows)).catch(() => setRows([]));
  }, [customerId]);
  if (!rows) return null;
  const sent = rows.filter((r) => r.sends.length > 0).slice(0, 4);
  const missed = rows.filter((r) => r.outcome === 'NotReminded').length;
  return (
    <div className="panel">
      <div className="panel-head">
        <h2 style={{ marginTop: 0, fontSize: 15 }}>Order reminders</h2>
        <Link className="small" to={`/reminders/history?customer=${customerId}`}>See all</Link>
      </div>
      {sent.length === 0 && <p className="muted small" style={{ margin: 0 }}>None sent in the last 30 days.</p>}
      {sent.map((r) => (
        <div key={r.forDate} className="small" style={{ marginBottom: 6 }}>
          <div>For {when(r.forDate)} <span className={`chip ${outcomeOf(r)[1]}`}>{outcomeOf(r)[0]}</span></div>
          <SendLines sends={r.sends} />
        </div>
      ))}
      {missed > 0 && (
        <p className="small" style={{ margin: '6px 0 0', color: 'var(--bad)' }}>
          {missed} delivery day{missed === 1 ? '' : 's'} in the last 30 days with no reminder and no order.
        </p>
      )}
    </div>
  );
}
