import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type Session } from '../lib/api';
import { money } from '../lib/format';
import { downloadCsv, dollars } from '../lib/csv';
import { SortTh, useSort } from '../components/ListTools';
import CustomerForm, { BLANK_CUSTOMER, formToPayload, type CustomerFormValues } from '../components/CustomerForm';

interface Customer {
  id: string; name: string; phone: string; email: string; active?: boolean;
  delivery_zone: string | null; route_sequence: number;
  delivery_address: string | null; price_tier: string | null;
  balance_cents: number | null;
  account_type?: string | null; delivery_days?: string[] | null;
  invoice_cycle?: string | null; payment_terms?: string | null;
  gct_exempt?: boolean | null; zone_run_days?: string[] | string | null;
}

/** The days they are delivered: their own, else their zone's. */
function deliveryDays(c: Customer): string {
  if (Array.isArray(c.delivery_days) && c.delivery_days.length) return c.delivery_days.join(', ');
  if (Array.isArray(c.zone_run_days)) return c.zone_run_days.join(', ');
  return c.zone_run_days ?? '';
}

const BILLING: Record<string, string> = { PerDelivery: 'Per delivery', Weekly: 'Weekly', Monthly: 'Monthly' };

/* Sorting by any heading (Everton, 11 Oct and 20 Nov 2026). Contact sorts by phone. */
const SORT_ON = {
  name: (c: Customer) => c.name,
  contact: (c: Customer) => c.phone || c.email,
  zone: (c: Customer) => c.delivery_zone,
  route: (c: Customer) => c.route_sequence,
  tier: (c: Customer) => c.price_tier,
  balance: (c: Customer) => Number(c.balance_cents ?? 0),
};
export default function Customers({ session }: { session: Session }) {
  const [rows, setRows] = useState<Customer[]>([]);
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [showForm, setShowForm] = useState(false);
  const [blank] = useState<CustomerFormValues>({ ...BLANK_CUSTOMER });

  const [survivor, setSurvivor] = useState('');
  const [merged, setMerged] = useState('');
  /** Keep the merged customer's address as a delivery address (20 Nov 2026). */
  const [keepAddress, setKeepAddress] = useState(true);
  const [confirmMerge, setConfirmMerge] = useState(false);

  const [search, setSearch] = useState('');
  /** Show inactive accounts too (2 Dec 2026), to find one and make it active again. */
  const [showInactive, setShowInactive] = useState(false);

  /*
   * Matched across every field somebody might have to hand: a customer rings
   * up and gives a phone number, or the driver knows only the street.
   */
  const needle = search.trim().toLowerCase();
  const found = needle === '' ? rows : rows.filter((c) => [
    c.name, c.phone, c.email, c.delivery_zone, c.delivery_address, c.price_tier,
  ].some((f) => (f ?? '').toLowerCase().includes(needle)));
  const { sorted, sort, onSort } = useSort(found, SORT_ON);

  /** The list as found and sorted on screen, for Excel (20 Nov 2026). */
  function exportList() {
    const today = new Date().toLocaleDateString('en-CA');
    downloadCsv(`customers-${today}`, [
      ['Name', 'Phone', 'Email', 'Delivery address', 'Zone', 'Delivery days', 'Route #',
        'Customer type', 'Price tier', 'Billing', 'Payment terms', 'GCT exempt', 'Balance'],
      ...sorted.map((c) => [
        c.name, c.phone, c.email, c.delivery_address, c.delivery_zone, deliveryDays(c), c.route_sequence,
        c.account_type, c.price_tier ?? 'List price', BILLING[c.invoice_cycle ?? ''] ?? c.invoice_cycle,
        c.payment_terms, c.gct_exempt ? 'Yes' : 'No', dollars(c.balance_cents ?? 0),
      ]),
    ]);
  }

  async function load() {
    setRows(await api.get<Customer[]>(showInactive ? '/api/customers?inactive=1' : '/api/customers'));
  }
  useEffect(() => { load().catch((e) => setError(e.message)); }, [showInactive]); // eslint-disable-line react-hooks/exhaustive-deps

  // "+ New > Customer" in the top bar lands here with ?new=1.
  const [params] = useSearchParams();
  useEffect(() => { if (params.get('new') === '1') startNew(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function startNew() {
    setShowForm(true);
    setMsg(null);
  }

  /** Editing happens on the customer's own page, Details tab. */
  const startEdit = (id: string) => navigate(`/customers/${id}?tab=details`);

  async function save(v: CustomerFormValues) {
    setBusy(true);
    setError(null);
    try {
      const result = await api.post<{ id: string; warnings: string[] }>('/api/customers', formToPayload(v));
      // The pin from an accepted address search (10 Dec 2026).
      if (v.pickedPin) {
        await api.put(`/api/customers/${result.id}/pin`, { lat: v.pickedPin.lat, lng: v.pickedPin.lng, keepPersonPin: true }).catch(() => {});
      }
      setMsg(`${v.name} added.` + (result.warnings?.length ? ` ${result.warnings.join(' ')}` : ''));
      setShowForm(false);
      await load();
      navigate(`/customers/${result.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the customer');
    } finally { setBusy(false); }
  }

  async function merge() {
    setBusy(true);
    setError(null);
    try {
      const keepName = rows.find((c) => c.id === survivor)?.name ?? 'the surviving record';
      const goneName = rows.find((c) => c.id === merged)?.name ?? 'the other record';
      const r = await api.post<{ addressId: string | null; moved: Record<string, number> }>(
        '/api/customers/merge', { survivorId: survivor, mergedId: merged, keepAddress });
      const bottles = r.moved.opening_bottles_added
        ? ` Their opening bottle balance of ${r.moved.opening_bottles_added} was added to ${keepName}'s.` : '';
      setMsg(`Merged ${goneName} into ${keepName}. Their orders, invoices, payments and bottles moved across`
        + (r.addressId
          ? `, and their address is now a delivery address on ${keepName}'s account named "${goneName}"`
            + (r.moved.orders_to_their_address ? ` (${r.moved.orders_to_their_address} of their orders go there)` : '')
          : '')
        + `. ${goneName} was deactivated, not deleted.${bottles}`
        + (r.moved.login ? ` Their login moved across too: they now sign in to ${keepName}'s account.` : ''));
      setSurvivor(''); setMerged(''); setConfirmMerge(false); setKeepAddress(true);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not merge');
    } finally { setBusy(false); }
  }


  return (
    <>
      <h1>Customers</h1>
      <p className="subtitle">
        Every sale is tied to a customer record, so a receipt can always be issued —
        including cash walk-ins.
      </p>
      {error && <div className="notice error">{error}</div>}
      {msg && <div className="notice ok">{msg}</div>}

      <div className="panel">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ marginTop: 0 }}>{showForm ? 'New customer' : 'All customers'}</h2>
          <div className="row" style={{ gap: 8 }}>
            {!showForm && (
              <Link to="/customers/import" className="button-link secondary">Upload customers</Link>
            )}
            <button className={showForm ? 'secondary' : ''}
                    onClick={() => (showForm ? setShowForm(false) : startNew())}>
              {showForm ? 'Cancel' : 'Add customer'}
            </button>
          </div>
        </div>

        {showForm && (
          <CustomerForm initial={blank} isNew busy={busy} onSubmit={save}
                        onCancel={() => setShowForm(false)} />
        )}

        {!showForm && (
          <>
            {/* Finding one customer among hundreds by reading down the page is
                the sort of thing that quietly stops people using a screen. */}
            <div className="row" style={{ marginBottom: 12 }}>
              <div className="field" style={{ flex: '1 1 320px', marginBottom: 0 }}>
                <label htmlFor="csearch">Find a customer</label>
                <input id="csearch" style={{ width: '100%' }} value={search}
                       placeholder="name, phone, email, zone or address"
                       onChange={(e) => setSearch(e.target.value)} />
              </div>
              {search && (
                <div className="field" style={{ marginBottom: 0 }}>
                  <button className="secondary" onClick={() => setSearch('')}>Clear</button>
                </div>
              )}
              <div className="field" style={{ marginBottom: 0 }}>
                <div className="muted small">
                  {search
                    ? `${found.length} of ${rows.length}`
                    : `${rows.length} customer${rows.length === 1 ? '' : 's'}`}
                </div>
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center', margin: 0 }}>
                  <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
                  Show inactive
                </label>
              </div>
              <div className="field" style={{ marginBottom: 0, marginLeft: 'auto' }}>
                <button type="button" className="secondary" disabled={sorted.length === 0}
                        title="Downloads the customers shown, in the order shown"
                        onClick={exportList}>
                  Export to Excel ({sorted.length})
                </button>
              </div>
            </div>

            <table>
              <thead>
                <tr>
                  <SortTh label="Name" k="name" sort={sort} onSort={onSort} />
                  <SortTh label="Contact" k="contact" sort={sort} onSort={onSort} />
                  <SortTh label="Zone" k="zone" sort={sort} onSort={onSort} />
                  <SortTh label="Route #" k="route" sort={sort} onSort={onSort} />
                  <SortTh label="Tier" k="tier" sort={sort} onSort={onSort} />
                  <SortTh label="Balance" k="balance" sort={sort} onSort={onSort} className="num" />
                  <th />
                </tr>
              </thead>
              <tbody>
                {sorted.map((c) => (
                  <tr key={c.id}>
                    <td>
                      {/* The name opens the record. A customer is something you
                          look INTO - their orders, invoices, payments and
                          bottles - not just a row to edit. */}
                      <Link to={`/customers/${c.id}`}><strong>{c.name}</strong></Link>
                      {c.active === false && <span className="chip neutral" style={{ marginLeft: 6 }}>Inactive</span>}
                      {c.delivery_address && (
                        <div className="muted small">{c.delivery_address}</div>
                      )}
                    </td>
                    <td className="small muted">{c.phone}<br />{c.email}</td>
                    <td>{c.delivery_zone ?? <span className="chip warn">none set</span>}</td>
                    <td>{c.route_sequence}</td>
                    <td>{c.price_tier ?? <span className="muted">list price</span>}</td>
                    <td className="num">{money(Number(c.balance_cents ?? 0))}</td>
                    <td className="num">
                      <Link to={`/customers/${c.id}`}>Open</Link>{' '}
                      <button className="secondary" onClick={() => startEdit(c.id)}>Edit</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {!showForm && rows.length === 0 && <p className="muted">No customers yet.</p>}
        {!showForm && rows.length > 0 && found.length === 0 && (
          <p className="muted">Nobody matches “{search}”.</p>
        )}
      </div>

      {session.role === 'admin' && !showForm && (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Merge duplicate customers</h2>
          <p className="muted small">
            All orders (standing orders too), invoices, payments, credit and 5-gallon bottles move to the
            survivor. The other record is deactivated so its history stays intact. Use it for duplicates, or
            to bring one person's deliveries under the account of whoever pays.
          </p>
          <div className="row">
            <div className="field" style={{ flex: '1 1 240px' }}>
              <label htmlFor="surv">Keep this record</label>
              <select id="surv" value={survivor} style={{ width: '100%' }}
                      onChange={(e) => { setSurvivor(e.target.value); setConfirmMerge(false); }}>
                <option value="">Select…</option>
                {rows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div className="field" style={{ flex: '1 1 240px' }}>
              <label htmlFor="merg">Merge away this one</label>
              <select id="merg" value={merged} style={{ width: '100%' }}
                      onChange={(e) => { setMerged(e.target.value); setConfirmMerge(false); }}>
                <option value="">Select…</option>
                {rows.filter((c) => c.id !== survivor)
                     .map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div className="field">
              <button className="danger-soft" disabled={busy || !survivor || !merged}
                      onClick={() => setConfirmMerge(true)}>Merge</button>
            </div>
          </div>
          {merged && (
            <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 4 }}>
              <input type="checkbox" checked={keepAddress} onChange={(e) => setKeepAddress(e.target.checked)} />
              <span>
                Keep {rows.find((c) => c.id === merged)?.name}'s address on the account as a delivery address,
                with their zone, pin and phone; their orders keep going there on its own round.
                <span className="muted"> Untick for a true duplicate at the same address.</span>
              </span>
            </label>
          )}
          {confirmMerge && survivor && merged && (
            <div className="notice" style={{ marginTop: 10 }}>
              <p style={{ marginTop: 0 }}>
                Merge <strong>{rows.find((c) => c.id === merged)?.name}</strong> into{' '}
                <strong>{rows.find((c) => c.id === survivor)?.name}</strong>? This can't be undone from the screen.
              </p>
              <div className="row" style={{ gap: 8 }}>
                <button className="danger-soft" disabled={busy} onClick={merge}>Yes, merge</button>
                <button className="secondary" disabled={busy} onClick={() => setConfirmMerge(false)}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
