import { useEffect, useState } from 'react';
import { api, openPdf } from '../lib/api';
import { money, date, when } from '../lib/format';
import { MultiStatusSelect, SortTh, useSort } from '../components/ListTools';

interface Entry {
  date: string;
  type: string;
  description: string;
  reference: string;
  amountCents: number;
  runningBalanceCents: number;
}

/** The 5-gallon bottles this customer is holding, over the same window. */
interface BottleAccount {
  openingHolding: number; delivered: number; returned: number;
  lost: number; closingHolding: number; adjusted?: number;
  /** Bought outright (fewer empties than full bottles): theirs now. */
  sold?: number;
}

interface Section {
  key: string; name: string; address: string | null;
  openingBalanceCents: number; closingBalanceCents: number; entries: Entry[];
}
interface PlaceRef { key: string; name: string; address: string | null; email: string | null }

interface StatementData {
  customerId: string;
  customerName: string;
  openingBalanceCents: number;
  closingBalanceCents: number;
  entries: Entry[];
  /** Statements by location (7 Dec 2026). */
  byLocation?: boolean;
  placeName?: string | null;
  sections?: Section[] | null;
  places?: PlaceRef[];
}

interface Customer { id: string; name: string }

/** Filters deliberately omit any "credit" category: an unattached payment is
 *  simply a payment, and a credit note is a line within Invoices. */
const FILTERS = ['All', 'Invoices', 'Payments'] as const;
/**
 * Invoices in one state (Everton, 7 Oct 2026, point 11): the statement then
 * lists those invoices and the payments against them, and every balance on
 * it - opening, running, closing - is worked out over just those.
 */
const STATES = ['', 'Open', 'Paid', 'Partially paid', 'Overdue'] as const;

/** One line of the statement. */
function EntryRow({ e }: { e: Entry }) {
  return (
    <tr>
      <td>{when(e.date)}</td>
      <td>
        <span className={`chip ${
          e.type === 'Invoice' ? 'neutral'
          : e.type === 'Payment' ? 'ok'
          : e.type === 'Reversal' ? 'bad' : 'info'}`}>
          {e.type}
        </span>
      </td>
      <td>{e.description}</td>
      <td className="small muted">{e.reference}</td>
      <td className="num">{money(e.amountCents)}</td>
      <td className="num">{money(e.runningBalanceCents)}</td>
    </tr>
  );
}

export function StatementView(
  { customerId, showPicker }: { customerId?: string; showPicker?: boolean },
) {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [selected, setSelected] = useState(customerId ?? '');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('All');
  const [state, setState] = useState<string[]>([]);
  /** '' = the whole account; else one location (statements by location, 7 Dec 2026). */
  const [place, setPlace] = useState('');
  const [places, setPlaces] = useState<PlaceRef[]>([]);
  const [data, setData] = useState<StatementData | null>(null);
  const [bottles, setBottles] = useState<BottleAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Sort by a heading (11 Oct 2026). The balance on each line stays the
  // balance after that entry in date order, so it is not itself sortable.
  const { sorted: entries, sort, onSort } = useSort(data?.entries ?? [], {
    date: (e) => date(e.date), type: (e) => e.type, description: (e) => e.description,
    reference: (e) => e.reference, amount: (e) => e.amountCents,
  });

  useEffect(() => {
    if (showPicker) api.get<Customer[]>('/api/customers').then(setCustomers).catch(() => {});
  }, [showPicker]);

  useEffect(() => {
    if (!selected) { setData(null); return; }
    const q = new URLSearchParams({ filter });
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    if (state.length) q.set('status', state.join(','));
    if (place) q.set('place', place);
    api.get<StatementData>(`/api/customers/${selected}/statement?${q}`)
      .then((d) => {
        setData(d); setError(null);
        if (d.byLocation && d.places?.length) setPlaces(d.places.filter((x) => x.key !== 'several' && x.key !== 'account'));
        else if (!place) setPlaces([]);
      })
      .catch((e) => setError(e.message));

    // The bottles they are holding, over the same window. Not fatal if it
    // fails - the money statement is the point of the screen.
    const bq = new URLSearchParams();
    if (from) bq.set('from', from);
    if (to) bq.set('to', to);
    api.get<BottleAccount>(`/api/customers/${selected}/bottles?${bq}`)
      .then(setBottles).catch(() => setBottles(null));
  }, [selected, from, to, filter, state, place]);

  // Another customer: back to the whole account.
  useEffect(() => { setPlace(''); setPlaces([]); }, [selected]);

  /**
   * The statement as a document, built on the server.
   *
   * Fetched rather than linked, because the PDF route needs the session token
   * and a plain <a href> carries no Authorization header.
   */
  /** Opens in a new tab (Everton, 23 Oct 2026); its viewer prints or saves it. */
  function downloadPdf() {
    if (!selected) return;
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (filter !== 'All') params.set('filter', filter);
    if (state.length) params.set('status', state.join(','));
    if (place) params.set('place', place);
    openPdf(`/api/customers/${selected}/statement.pdf?${params.toString()}`)
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not open the statement'));
  }

  function exportCsv() {
    if (!data) return;
    // Plain data for accountant reconciliation.
    const row = (e: Entry, where?: string) => [
      ...(where !== undefined ? [where] : []),
      e.date, e.type, e.description, e.reference,
      (e.amountCents / 100).toFixed(2),
      (e.runningBalanceCents / 100).toFixed(2),
    ];
    // Kept by location: a Location column, each location's own running balance.
    const rows = data.sections?.length
      ? [['Location', 'Date', 'Type', 'Description', 'Reference', 'Amount', 'Running balance'],
         ...data.sections.flatMap((sec) => sec.entries.map((e) => row(e, sec.name)))]
      : [['Date', 'Type', 'Description', 'Reference', 'Amount', 'Running balance'],
         ...data.entries.map((e) => row(e))];
    const csv = rows
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `statement-${`${data.customerName}${data.placeName ? `-${data.placeName}` : ''}`.replace(/\W+/g, '-')}${state.length ? `-${state.join('-').replace(/\W+/g, '-')}` : ''}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <div className="panel">
        <div className="row">
          {showPicker && (
            <div className="field" style={{ flex: '1 1 240px' }}>
              <label htmlFor="cust">Customer</label>
              <select id="cust" value={selected} style={{ width: '100%' }}
                      onChange={(e) => setSelected(e.target.value)}>
                <option value="">Select a customer…</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="from">From</label>
            <input id="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="to">To</label>
            <input id="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="filter">Show</label>
            <select id="filter" value={filter}
                    onChange={(e) => setFilter(e.target.value as typeof filter)}>
              {FILTERS.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </div>
          <MultiStatusSelect id="state" label="Invoices" value={state} onChange={setState}
                             options={STATES.map((s) => [s, s || 'Any state'] as const)} />
          {places.length > 0 && (
            <div className="field">
              <label htmlFor="place">Location</label>
              <select id="place" value={place} onChange={(e) => setPlace(e.target.value)}>
                <option value="">All locations</option>
                {places.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
              </select>
            </div>
          )}
          <div className="field">
            <button className="secondary" disabled={!data} onClick={exportCsv}>
              Export to Excel
            </button>
          </div>
          <div className="field">
            {/* The real document: letterhead, age analysis, the lot. Browser
                print is kept beside it because it costs nothing and someone
                always wants the screen exactly as it looks. */}
            <button disabled={!data || busy} onClick={downloadPdf}>
              {busy ? 'Building…' : 'View PDF'}
            </button>
          </div>
          <div className="field">
            <button className="secondary" disabled={!data} onClick={() => window.print()}>
              Print this screen
            </button>
          </div>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          A customer's periodic bill is simply this statement for a date range —
          nothing is batched or closed to produce one.
        </p>
      </div>

      {error && <div className="notice error">{error}</div>}

      {data && (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>
            {data.customerName}
            {data.placeName && <>, {data.placeName}</>}
            {state.length > 0 && <span className="chip info" style={{ marginLeft: 8, verticalAlign: 'middle' }}>{state.join(' or ')} invoices only</span>}
          </h2>
          {data.sections && data.sections.length > 0 && (
            <div className="table-scroll st-loc-summary">
              <table>
                <thead><tr><th>Location</th><th className="num">Balance</th></tr></thead>
                <tbody>
                  {data.sections.map((sec) => (
                    <tr key={sec.key}>
                      <td>
                        <button type="button" className="as-link" disabled={sec.key === 'several' || sec.key === 'account'}
                                title={sec.key === 'several' || sec.key === 'account' ? undefined : `Only ${sec.name}`}
                                onClick={() => setPlace(sec.key)}>{sec.name}</button>
                        {sec.address && <div className="muted small">{sec.address}</div>}
                      </td>
                      <td className="num">{sec.closingBalanceCents < 0
                        ? `${money(-sec.closingBalanceCents)} in credit` : money(sec.closingBalanceCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {/*
            * A statement stays a TABLE on a phone, unlike the order and
            * invoice lists. It is a running ledger - the balance column only
            * means anything read straight down the page - so breaking it into
            * one card per line would destroy the thing it exists for. It
            * scrolls sideways inside its own box instead, which keeps the
            * rest of the page still.
            */}
          {data.sections && data.sections.length > 0 ? data.sections.map((sec) => (
            <div key={sec.key}>
              <div className="st-section-head">
                <h3>{sec.name}{sec.address && <span className="muted small" style={{ fontWeight: 400 }}> · {sec.address}</span>}</h3>
                <span className="small">{sec.closingBalanceCents < 0 ? 'In credit' : 'Balance'}{' '}
                  <strong>{money(Math.abs(sec.closingBalanceCents))}</strong></span>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr><th>Date</th><th>Type</th><th>Description</th><th>Reference</th>
                      <th className="num">Amount</th><th className="num">Balance</th></tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td colSpan={5} className="muted">Opening balance</td>
                      <td className="num muted">{money(sec.openingBalanceCents)}</td>
                    </tr>
                    {sec.entries.map((e, i) => <EntryRow key={i} e={e} />)}
                  </tbody>
                </table>
              </div>
            </div>
          )) : (<>
          <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <SortTh label="Date" k="date" sort={sort} onSort={onSort} />
                <SortTh label="Type" k="type" sort={sort} onSort={onSort} />
                <SortTh label="Description" k="description" sort={sort} onSort={onSort} />
                <SortTh label="Reference" k="reference" sort={sort} onSort={onSort} />
                <SortTh label="Amount" k="amount" sort={sort} onSort={onSort} className="num" />
                <th className="num" title="The balance after each entry, in date order">Balance</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td colSpan={5} className="muted">Opening balance</td>
                <td className="num muted">{money(data.openingBalanceCents)}</td>
              </tr>
              {entries.map((e, i) => <EntryRow key={i} e={e} />)}
            </tbody>
          </table>
          </div>
          {data.entries.length === 0 && <p className="muted">No entries in this period.</p>}
          </>)}

          {/* A returnable bottle is an asset out on loan. Shown only for a
              customer who has ever had one - a case buyer should not read a
              row of zeroes and wonder what it means. */}
          {bottles && (bottles.delivered > 0 || bottles.closingHolding !== 0) && (
            <div className="aging" style={{ marginTop: 14 }}>
              <div className="age">
                <b>Bottles held at start</b><span>{bottles.openingHolding}</span>
              </div>
              <div className="age">
                <b>Delivered</b><span>+{bottles.delivered}</span>
              </div>
              <div className="age">
                <b>Collected</b><span>−{bottles.returned}</span>
              </div>
              {(bottles.sold ?? 0) > 0 && (
                <div className="age">
                  <b>Bought (theirs)</b><span>−{bottles.sold}</span>
                </div>
              )}
              {(bottles.adjusted ?? 0) !== 0 && (
                <div className="age">
                  <b>Adjusted</b><span>{bottles.adjusted! > 0 ? '+' : '−'}{Math.abs(bottles.adjusted!)}</span>
                </div>
              )}
              <div className="age">
                <b>Held now</b><span>{bottles.closingHolding}</span>
              </div>
            </div>
          )}

          <div className="total-line grand">
            {/* Paid more than invoiced is IN CREDIT. "Balance due -$275" is a
                sentence nobody should have to decode, and the printed
                statement says it the same way. */}
            <span>{data.closingBalanceCents < 0 ? 'In credit' : state.length ? `Balance on ${state.join(' or ').toLowerCase()} invoices` : data.placeName ? `Balance due, ${data.placeName}` : 'Balance due'}</span>
            <span>{money(Math.abs(data.closingBalanceCents))}</span>
          </div>
        </div>
      )}
    </>
  );
}

export default function Statement() {
  return (
    <>
      <h1>Customer statements</h1>
      <p className="subtitle">
        One running balance per customer — every payment counts, whether or not it
        is attached to a specific invoice.
      </p>
      <StatementView showPicker />
    </>
  );
}
