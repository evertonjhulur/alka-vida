import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, openPdf } from '../lib/api';
import { money, todayInJamaica, when } from '../lib/format';
import { downloadCsv, dollars } from '../lib/csv';

/**
 * A customer's complimentary water (Everton, 24 Nov 2026).
 *
 * Allowances: so many cases/bottles of a product, or so much J$ value, per
 * calendar week (Mon-Sun) or calendar month, set by an administrator. Order
 * lines within it are complimentary automatically; anything over it is
 * charged at their price and whoever enters the order is told. Unused
 * allowance lapses at the end of the week or month.
 *
 * Below it, the complimentary water they have had, line by line.
 */

export interface Allowance {
  id: string;
  basis: 'Units' | 'Value';
  productId: string | null;
  productName: string | null;
  bottlesPerCase: number;
  quantity: number | null;
  valueCents: number | null;
  period: 'Week' | 'Month';
  reason: string;
  setBy: string | null;
  setOn: string | null;
  usedUnits: number;
  usedValueCents: number;
  periodFrom: string;
  periodTo: string;
}

interface Item {
  date: string; orderId: string; orderNumber: string; invoiceNumber: string | null; product: string;
  bottlesPerCase: number; cases: number; bottles: number; valueCents: number; kind: string; reason: string;
  approvedBy: string | null;
}
interface Report { totals: { valueCents: number; items: number; waitingOrders: number; waitingValueCents: number }; items: Item[] }
interface PricedProduct { product_id: string; name: string; bottles_per_case: number; is_bottle_charge?: boolean }

const short = (n: string | null) => (n ?? '').replace(/^Alka Vida\s+/i, '');
const unitWord = (bpc: number, n: number) => (bpc > 0 ? (n === 1 ? 'case' : 'cases') : (n === 1 ? 'bottle' : 'bottles'));
export const qtyText = (bpc: number, cases: number, bottles: number) =>
  bpc > 0 ? `${cases} ${unitWord(bpc, cases)}` : `${bottles} ${unitWord(0, bottles)}`;

/** "6 of 10 cases of 500ml this week" / "J$600.00 of J$1,000.00 this month". */
export function allowanceWords(a: Allowance): string {
  const per = a.period === 'Week' ? 'this week' : 'this month';
  return a.basis === 'Units'
    ? `${a.usedUnits} of ${a.quantity} ${unitWord(a.bottlesPerCase, a.quantity ?? 0)} of ${short(a.productName)} ${per}`
    : `${money(a.usedValueCents)} of ${money(a.valueCents)} ${per}`;
}

const blank = { basis: 'Units' as 'Units' | 'Value', productId: '', quantity: '', value: '', period: 'Week' as 'Week' | 'Month', reason: '' };

export default function ComplimentaryPanel({ customerId, customerName, isAdmin }: {
  customerId: string; customerName: string; isAdmin: boolean;
}) {
  const [list, setList] = useState<Allowance[] | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [products, setProducts] = useState<PricedProduct[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [form, setForm] = useState({ ...blank });
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  async function load() {
    try {
      const [a, r] = await Promise.all([
        api.get<Allowance[]>(`/api/customers/${customerId}/allowances`),
        api.get<Report>(`/api/reports/complimentary?customerId=${customerId}`),
      ]);
      setList(a); setReport(r); setErr(null);
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not load complimentary water'); }
  }
  useEffect(() => {
    load();
    api.get<PricedProduct[]>(`/api/customers/${customerId}/prices`)
      .then((p) => setProducts(p.filter((x) => !x.is_bottle_charge))).catch(() => setProducts([]));
  }, [customerId]); // eslint-disable-line react-hooks/exhaustive-deps

  function start(a?: Allowance) {
    setMsg(null); setErr(null);
    if (a) {
      setForm({
        basis: a.basis, productId: a.productId ?? '', quantity: a.quantity ? String(a.quantity) : '',
        value: a.valueCents ? (a.valueCents / 100).toFixed(2) : '', period: a.period, reason: a.reason,
      });
      setEditing(a.id);
    } else { setForm({ ...blank }); setEditing('new'); }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const body = {
        basis: form.basis, period: form.period, reason: form.reason,
        productId: form.basis === 'Units' ? form.productId : null,
        quantity: form.basis === 'Units' ? Number(form.quantity) : null,
        valueCents: form.basis === 'Value' ? Math.round(Number(form.value) * 100) : null,
      };
      if (editing === 'new') await api.post(`/api/customers/${customerId}/allowances`, body);
      else await api.put(`/api/customers/${customerId}/allowances/${editing}`, body);
      setMsg(editing === 'new' ? 'Allowance added.' : 'Allowance changed.');
      setEditing(null);
      await load();
    } catch (e2) { setErr(e2 instanceof Error ? e2.message : 'Could not save the allowance'); } finally { setBusy(false); }
  }

  async function remove(id: string) {
    setBusy(true); setErr(null);
    try {
      await api.del(`/api/customers/${customerId}/allowances/${id}`);
      setRemoving(null); setMsg('Allowance removed. Orders that already used it keep their complimentary water.');
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not remove it'); } finally { setBusy(false); }
  }

  const chosen = products.find((p) => p.product_id === form.productId);

  function exportList() {
    if (!report) return;
    downloadCsv(`complimentary-${customerName.replace(/[^\w-]+/g, '-').toLowerCase()}-${todayInJamaica()}.csv`, [
      ['Date', 'Order', 'Invoice', 'Product', 'Quantity', 'Value (their price, before GCT)', 'Kind', 'Reason', 'Approved by'],
      ...report.items.map((i) => [i.date, i.orderNumber, i.invoiceNumber, i.product, qtyText(i.bottlesPerCase, i.cases, i.bottles),
        dollars(i.valueCents), i.kind, i.reason, i.approvedBy]),
    ]);
  }

  return (
    <div className="panel">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h2 style={{ margin: 0 }}>Complimentary water</h2>
        {isAdmin && editing === null && <button type="button" className="secondary" onClick={() => start()}>Add allowance</button>}
      </div>
      <p className="muted small" style={{ marginTop: 6 }}>
        Within an allowance their water is complimentary automatically. Anything over it is charged at their price,
        and whoever enters the order is told. Unused allowance lapses at the end of the calendar week (Monday to Sunday)
        or month.{!isAdmin && ' Only an administrator sets allowances.'}
      </p>
      {msg && <div className="notice ok">{msg}</div>}
      {err && <div className="notice error">{err}</div>}

      {editing !== null && (
        <form onSubmit={save} className="panel" style={{ marginTop: 8 }}>
          <div className="row">
            <div className="field">
              <label htmlFor="al-b">Allowance in</label>
              <select id="al-b" value={form.basis} onChange={(e) => setForm({ ...form, basis: e.target.value as 'Units' | 'Value' })}>
                <option value="Units">Units of a product</option>
                <option value="Value">J$ value</option>
              </select>
            </div>
            {form.basis === 'Units' ? (
              <>
                <div className="field" style={{ minWidth: 200 }}>
                  <label htmlFor="al-p">Product</label>
                  <select id="al-p" value={form.productId} required onChange={(e) => setForm({ ...form, productId: e.target.value })}>
                    <option value="">Choose…</option>
                    {products.map((p) => <option key={p.product_id} value={p.product_id}>{p.name}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="al-q">{chosen && Number(chosen.bottles_per_case) === 0 ? 'Bottles' : 'Cases'}</label>
                  <input id="al-q" type="number" min="1" step="1" style={{ width: 100 }} required value={form.quantity}
                         onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
                </div>
              </>
            ) : (
              <div className="field">
                <label htmlFor="al-v">J$ (their price, before GCT)</label>
                <input id="al-v" type="number" min="0.01" step="0.01" style={{ width: 140 }} required value={form.value}
                       onChange={(e) => setForm({ ...form, value: e.target.value })} />
              </div>
            )}
            <div className="field">
              <label htmlFor="al-per">Every</label>
              <select id="al-per" value={form.period} onChange={(e) => setForm({ ...form, period: e.target.value as 'Week' | 'Month' })}>
                <option value="Week">Week (Mon–Sun)</option>
                <option value="Month">Month</option>
              </select>
            </div>
            <div className="field" style={{ flex: 1, minWidth: 220 }}>
              <label htmlFor="al-r">Reason</label>
              <input id="al-r" value={form.reason} required placeholder="e.g. Church FOC arrangement"
                     onChange={(e) => setForm({ ...form, reason: e.target.value })} />
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="go" disabled={busy || !form.reason.trim()}>{editing === 'new' ? 'Add allowance' : 'Save changes'}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      {list === null && !err && <p className="muted small">Loading…</p>}
      {list && list.length === 0 && editing === null && <p className="muted small">No allowance on this account.</p>}
      {list && list.length > 0 && (
        <table style={{ marginTop: 8 }}>
          <thead><tr><th>Allowance</th><th>Used</th><th>Reason</th>{isAdmin && <th />}</tr></thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id}>
                <td>
                  {a.basis === 'Units'
                    ? <>{a.quantity} {unitWord(a.bottlesPerCase, a.quantity ?? 0)} of {short(a.productName)}</>
                    : <>{money(a.valueCents)} of water</>}
                  {' '}a {a.period === 'Week' ? 'week' : 'month'}
                  {a.setBy && <div className="muted small">set by {a.setBy}{a.setOn ? ` on ${when(a.setOn)}` : ''}</div>}
                </td>
                <td>
                  {a.basis === 'Units' ? `${a.usedUnits} of ${a.quantity}` : `${money(a.usedValueCents)} of ${money(a.valueCents)}`}
                  <div className="muted small">{when(a.periodFrom)} – {when(a.periodTo)}</div>
                </td>
                <td>{a.reason}</td>
                {isAdmin && (
                  <td className="num">
                    {removing === a.id ? (
                      <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                        <button type="button" className="danger" disabled={busy} onClick={() => remove(a.id)}>Remove it</button>
                        <button type="button" className="secondary" disabled={busy} onClick={() => setRemoving(null)}>Keep</button>
                      </span>
                    ) : (
                      <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                        <button type="button" className="secondary" onClick={() => start(a)}>Change</button>
                        <button type="button" className="danger-soft" onClick={() => setRemoving(a.id)}>Remove</button>
                      </span>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>Complimentary water they have had</h3>
        {report && report.items.length > 0 && (
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="secondary" onClick={exportList}>Export to Excel</button>
            <button type="button" className="secondary"
                    onClick={() => { openPdf(`/api/reports/complimentary.pdf?customerId=${customerId}`).catch((e) => setErr(e.message)); }}>
              PDF
            </button>
          </div>
        )}
      </div>
      {report && report.totals.waitingOrders > 0 && (
        <p className="small">Waiting for an administrator: {report.totals.waitingOrders} order{report.totals.waitingOrders === 1 ? '' : 's'}
          {' '}({money(report.totals.waitingValueCents)}). <Link to="/decisions">Needs a decision</Link></p>
      )}
      {report && report.items.length === 0 && <p className="muted small">None yet.</p>}
      {report && report.items.length > 0 && (
        <table style={{ marginTop: 8 }} className="phone-cards">
          <thead>
            <tr><th>Date</th><th>Order</th><th>What</th><th>Kind / reason</th><th className="num">Value</th></tr>
          </thead>
          <tbody>
            {[...report.items].reverse().map((i, n) => (
              <tr key={`${i.orderId}-${n}`}>
                <td data-label="Date">{when(i.date)}</td>
                <td data-label="Order">{i.orderNumber}{i.invoiceNumber && <div className="muted small">{i.invoiceNumber}</div>}</td>
                <td data-label="What">{qtyText(i.bottlesPerCase, i.cases, i.bottles)} {short(i.product)}</td>
                <td data-label="Kind / reason">
                  {i.kind === 'Allowance' ? 'Allowance' : 'One-off'}{i.reason ? `: ${i.reason}` : ''}
                  {i.approvedBy && <div className="muted small">approved by {i.approvedBy}</div>}
                </td>
                <td data-label="Value" className="num">{money(i.valueCents)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td colSpan={4}><strong>Total, at their price before GCT</strong></td><td className="num"><strong>{money(report.totals.valueCents)}</strong></td></tr>
          </tfoot>
        </table>
      )}
    </div>
  );
}
