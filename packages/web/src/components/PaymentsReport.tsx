/**
 * Reports › Payments (Everton, 8 Dec 2026): what money came in, when and
 * how. Every payment one line each, totals by day and method, totals by
 * method, and where it came in (driver on a round, office / counter, bank
 * transfer). Driver cash counts on the day of the delivery. See
 * services/paymentsreport.ts for what is left out and why.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { money, day } from '../lib/format';

type Source = 'Driver' | 'Office' | 'Transfer';
export interface PaymentsReportData {
  from: string | null; to: string | null;
  methods: string[];
  lines: Array<{
    day: string; recordedDay: string; receiptNumber: string | null; customerId: string; customer: string;
    method: string; source: Source; round: string | null; reference: string | null; against: string[];
    amountCents: number; isReversal: boolean;
  }>;
  byDay: Array<{ day: string; byMethod: Record<string, number>; moneyCents: number; count: number }>;
  byMethod: Array<{ method: string; count: number; cents: number; money: boolean }>;
  bySource: Array<{ source: Source; label: string; count: number; cents: number; byMethod: Record<string, number> }>;
  totals: { count: number; moneyCents: number; notMoneyCents: number; customers: number };
  unsettled: Array<{ sheetId: string; round: string; day: string; stops: number; cents: number }>;
}

const how = (m: string) => (m === 'Bank Transfer' ? 'Bank transfer' : m);
const WHERE: Record<Source, string> = { Driver: 'Driver', Office: 'Office / counter', Transfer: 'Bank transfer' };
const where = (l: PaymentsReportData['lines'][number]) => (l.source === 'Driver' ? `Driver${l.round ? `, ${l.round} round` : ''}` : WHERE[l.source]);
const dollars = (c: number) => (c / 100).toFixed(2);

/** The CSV for Export to Excel: every payment, then the totals. */
export function paymentsCsv(r: PaymentsReportData, label: string): Array<Array<string | number>> {
  const moneyMethods = r.byMethod.filter((m) => m.money).map((m) => m.method);
  const rows: Array<Array<string | number>> = [
    [`Payments received, ${label}`], [],
    ['Day', 'Recorded', 'Receipt', 'Customer', 'How', 'Where it came in', 'Round', 'Reference', 'Against', 'Amount'],
    ...r.lines.map((l) => [l.day, l.recordedDay, l.receiptNumber ?? '', l.customer + (l.isReversal ? ' (reversal)' : ''), how(l.method),
      WHERE[l.source], l.round ?? '', l.reference ?? '', l.against.length ? l.against.join(' ') : 'On account', dollars(l.amountCents)]),
    [], ['By day'],
    ['Day', 'Payments', ...r.methods.map(how), 'Money in'],
    ...r.byDay.map((d) => [d.day, d.count, ...r.methods.map((m) => dollars(d.byMethod[m] ?? 0)), dollars(d.moneyCents)]),
    ['Total', r.totals.count, ...r.methods.map((m) => dollars(r.byMethod.find((x) => x.method === m)?.cents ?? 0)), dollars(r.totals.moneyCents)],
    [], ['By where it came in'],
    ['Where', 'Payments', ...moneyMethods.map(how), 'Total'],
    ...r.bySource.map((s) => [s.label, s.count, ...moneyMethods.map((m) => dollars(s.byMethod[m] ?? 0)), dollars(s.cents)]),
  ];
  if (r.unsettled.length) {
    rows.push([], ['Still with drivers: rounds not settled yet, not in the figures'], ['Round', 'Day', 'Stops', 'Collected']);
    for (const u of r.unsettled) rows.push([u.round, u.day, u.stops, dollars(u.cents)]);
  }
  return rows;
}

export default function PaymentsReport({ data: r, label }: { data: PaymentsReportData | null; label: string }) {
  const [howPick, setHow] = useState('');
  const [wherePick, setWhere] = useState('');
  const [find, setFind] = useState('');
  if (!r) return <p className="muted">Loading…</p>;
  const t = r.totals;
  const moneyMethods = r.byMethod.filter((m) => m.money);
  const notMoney = r.byMethod.filter((m) => !m.money);
  const stillOut = r.unsettled.reduce((a, u) => a + u.cents, 0);
  const needle = find.trim().toLowerCase();
  const shown = r.lines.filter((l) => (!howPick || l.method === howPick) && (!wherePick || l.source === wherePick)
    && (!needle || l.customer.toLowerCase().includes(needle) || (l.reference ?? '').toLowerCase().includes(needle)
      || (l.receiptNumber ?? '').toLowerCase().includes(needle) || l.against.some((a) => a.toLowerCase().includes(needle))));
  const shownTotal = shown.reduce((a, l) => a + l.amountCents, 0);

  return (
    <>
      <div className="stat-row">
        <div className="stat"><div className="stat-label">Money received</div><div className="stat-value">{money(t.moneyCents)}</div>
          <div className="stat-note">{t.count} payment{t.count === 1 ? '' : 's'} · {t.customers} customer{t.customers === 1 ? '' : 's'}</div></div>
        {moneyMethods.slice(0, 3).map((m) => (
          <div key={m.method} className="stat"><div className="stat-label">{how(m.method)}</div><div className="stat-value">{money(m.cents)}</div>
            <div className="stat-note">{m.count} payment{m.count === 1 ? '' : 's'}</div></div>
        ))}
      </div>
      {moneyMethods.length > 3 && (
        <div className="row" style={{ gap: 24, margin: '4px 0 12px' }}>
          {moneyMethods.slice(3).map((m) => <div key={m.method}><div className="muted small">{how(m.method)} ({m.count})</div><strong>{money(m.cents)}</strong></div>)}
        </div>
      )}
      {notMoney.length > 0 && (
        <p className="muted small">{notMoney.map((m) => `${how(m.method)}: ${money(m.cents)} (${m.count})`).join(' · ')}, not money, so not in the totals.</p>
      )}
      {r.unsettled.length > 0 && (
        <div className="notice warn">
          Still with drivers: {money(stillOut)} collected on {r.unsettled.length === 1 ? 'a round' : `${r.unsettled.length} rounds`} not settled yet, so not in these figures:{' '}
          {r.unsettled.map((u, i) => (
            <span key={u.sheetId}>{i ? '; ' : ''}<Link to={`/delivery/${u.sheetId}`}>{u.round}, {day(u.day)}</Link> {money(u.cents)}</span>
          ))}.
        </div>
      )}

      {r.bySource.length > 0 && (
        <section className="panel">
          <h2 className="side-h" style={{ marginTop: 0 }}>Where it came in</h2>
          <div className="table-scroll">
            <table className="phone-cards">
              <thead><tr><th>Where</th><th className="num">Payments</th>{moneyMethods.map((m) => <th key={m.method} className="num">{how(m.method)}</th>)}<th className="num">Total</th></tr></thead>
              <tbody>
                {r.bySource.map((s) => (
                  <tr key={s.source}>
                    <td data-label="Where">{s.label}</td>
                    <td data-label="Payments" className="num">{s.count}</td>
                    {moneyMethods.map((m) => <td key={m.method} data-label={how(m.method)} className="num">{s.byMethod[m.method] ? money(s.byMethod[m.method]) : '—'}</td>)}
                    <td data-label="Total" className="num"><strong>{money(s.cents)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel">
        <h2 className="side-h" style={{ marginTop: 0 }}>By day</h2>
        {r.byDay.length === 0 ? <p className="muted" style={{ margin: 0 }}>No payments in {label}.</p> : (
          <div className="table-scroll">
            <table className="phone-cards">
              <thead><tr><th>Day</th><th className="num">Payments</th>{r.methods.map((m) => <th key={m} className="num">{how(m)}</th>)}<th className="num">Money in</th></tr></thead>
              <tbody>
                {r.byDay.map((d) => (
                  <tr key={d.day}>
                    <td data-label="Day">{day(d.day)}</td>
                    <td data-label="Payments" className="num">{d.count}</td>
                    {r.methods.map((m) => <td key={m} data-label={how(m)} className="num">{d.byMethod[m] ? money(d.byMethod[m]) : '—'}</td>)}
                    <td data-label="Money in" className="num"><strong>{money(d.moneyCents)}</strong></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td><strong>Total</strong></td><td className="num"><strong>{t.count}</strong></td>
                {r.methods.map((m) => <td key={m} className="num"><strong>{money(r.byMethod.find((x) => x.method === m)?.cents ?? 0)}</strong></td>)}
                <td className="num"><strong>{money(t.moneyCents)}</strong></td></tr></tfoot>
            </table>
          </div>
        )}
      </section>

      {r.lines.length > 0 && (
        <section className="panel" style={{ padding: 0 }}>
          <div className="panel-pad">
            <h2 className="side-h" style={{ margin: 0 }}>Every payment</h2>
          </div>
          <div className="list-filters">
            <div className="field">
              <label htmlFor="rp-find">Find</label>
              <input id="rp-find" type="search" placeholder="Customer, reference, receipt or invoice" value={find} onChange={(e) => setFind(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="rp-how">How</label>
              <select id="rp-how" value={howPick} onChange={(e) => setHow(e.target.value)}>
                <option value="">Any way</option>
                {r.methods.map((m) => <option key={m} value={m}>{how(m)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="rp-where">Where</label>
              <select id="rp-where" value={wherePick} onChange={(e) => setWhere(e.target.value)}>
                <option value="">Anywhere</option>
                {r.bySource.map((s) => <option key={s.source} value={s.source}>{s.label}</option>)}
              </select>
            </div>
          </div>
          <div className="table-scroll">
            <table className="orders-table">
              <thead><tr><th>Day</th><th>Receipt</th><th>Customer</th><th>How</th><th>Where</th><th>Reference</th><th>Against</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {shown.map((l, i) => (
                  <tr key={`${l.receiptNumber ?? ''}-${i}`}>
                    <td data-label="Day">{day(l.day)}
                      {l.recordedDay !== l.day && <div className="muted small">recorded {day(l.recordedDay)}</div>}</td>
                    <td data-label="Receipt" className="small">{l.receiptNumber ?? '—'}</td>
                    <td data-label="Customer"><Link to={`/customers/${l.customerId}?tab=transactions`}>{l.customer}</Link>
                      {l.isReversal && <> <span className="chip bad">reversal</span></>}</td>
                    <td data-label="How" className="small">{how(l.method)}</td>
                    <td data-label="Where" className="small">{where(l)}</td>
                    <td data-label="Reference" className="small muted">{l.reference ?? '—'}</td>
                    <td data-label="Against" className="small">{l.against.length ? l.against.join(', ') : <span className="muted">on account</span>}</td>
                    <td data-label="Amount" className="num">{money(l.amountCents)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={7}><strong>{shown.length === r.lines.length ? 'Total' : `Shown (${shown.length} of ${r.lines.length})`}</strong></td>
                <td className="num"><strong>{money(shownTotal)}</strong></td></tr></tfoot>
            </table>
          </div>
          {shown.length === 0 && <p className="muted" style={{ padding: 16, margin: 0 }}>Nothing matches.</p>}
        </section>
      )}
      <p className="muted small">
        By the day the money came in. Cash a driver collects counts on the day of the delivery; "recorded" shows the day the round was settled.
        A payment over several invoices is one line. Reversed payments, opening balances from QuickBooks and rounding adjustments are left out.
      </p>
    </>
  );
}
