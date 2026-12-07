import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type Session } from '../lib/api';
import { money, date, todayInJamaica, when } from '../lib/format';
import { askText } from '../components/Dialog';
import WebsiteOrderRow, { type WebsiteOrder } from '../components/WebsiteOrderRow';
import type { PickerCustomer } from '../components/CustomerPicker';

/**
 * Needs a decision: everything waiting on an administrator, in one list.
 *
 * Replaces the separate Approvals and Account requests screens (UX review
 * mockups, approved 29 Sep 2026). Money changes raised by office staff -
 * discounts, credit notes, stop corrections - and requests to open an
 * account. Nothing here holds up a sale or a delivery; the amount owed
 * simply stays as it is until someone decides.
 */

interface Approval {
  id: string; requestType: string; entityLabel: string | null; entityType?: string;
  customerName: string | null; amountCents: number;
  discountPercent: number | null; reason: string | null;
  payload: Record<string, number | string> | null;
  requestedByName: string | null; requestedDate: string;
  order?: { status: string; standing: boolean; confirmationSent: boolean } | null;
}
interface Application {
  id: string; account_type: 'Corporate' | 'Individual';
  business_name: string | null; contact_person: string | null;
  first_name: string | null; last_name: string | null;
  email: string; phone: string; delivery_address: string | null;
  address_line1: string | null; address_line2: string | null;
  city: string | null; parish: string | null;
  notes: string | null; status: string; created_at: string;
  customer_name: string | null; decided_by_name: string | null;
  lat?: number | null; lng?: number | null; location_accuracy_m?: number | null;
}
/** A customer who opened their own account (31 Oct 2026): the office looks them over. */
interface Signup {
  id: string; name: string; account_type: string; contact_person: string | null; email: string | null;
  phone: string | null; delivery_address: string | null; delivery_zone: string | null; delivery_days: string[];
  tier_name: string | null; signup_method: string; signed_up_at: string; email_confirmed: boolean;
  lat: number | null; lng: number | null; duplicates: Array<{ id: string; name: string; phone: string | null; account_type?: string; same_phone?: boolean }> | null;
}
interface Tier { id: string; name: string }
interface Zone { id: string; name: string; covers: string | null; retired_at: string | null }

type Filter = 'all' | 'money' | 'accounts';

const TYPE_LABEL: Record<string, string> = {
  Discount: 'Discount', CreditNote: 'Credit note', StopCorrection: 'Stop correction',
  SameDayOrder: 'Same-day order', PaymentChange: 'Payment change', SpecialDayOrder: 'Delivery day request',
  Complimentary: 'Complimentary',
};
const TYPE_TONE: Record<string, string> = {
  Discount: 'warn', CreditNote: 'info', StopCorrection: 'neutral', SameDayOrder: 'info', PaymentChange: 'warn', SpecialDayOrder: 'info',
  Complimentary: 'warn',
};
/** Complimentary water already gone (counter, recorded later): reviewed after the fact (24 Nov 2026). */
const afterTheFact = (r: { payload: Record<string, unknown> | null }) => !!(r.payload as { afterTheFact?: boolean } | null)?.afterTheFact;
/** An order waiting for its day: decided by date, or cancelled (15 Oct 2026). */
const isDayRequest = (t: string) => t === 'SameDayOrder' || t === 'SpecialDayOrder';
const METHOD_OK = (v: unknown) => String(v);
/** A payment change, in words: "amount 450.00, dated 2026-09-30, to another customer". */
function describeChange(p: Record<string, unknown> | null): string {
  if (!p) return '';
  // The payment ⋯ menu (4 Nov 2026) says what will happen in words.
  if (typeof p.summary === 'string') return p.summary;
  const bits: string[] = [];
  if (p.amountCents !== undefined) bits.push(`amount ${money(Number(p.amountCents))}`);
  if (p.paymentDate) bits.push(`dated ${when(String(p.paymentDate))}`);
  if (p.method) bits.push(`by ${METHOD_OK(p.method).toLowerCase()}`);
  if (p.reference !== undefined) bits.push(`reference "${p.reference ?? ''}"`);
  if (p.customerId) bits.push('moved to another customer');
  if (p.invoiceId !== undefined) bits.push(p.invoiceId ? 'put against another invoice' : 'left on the account');
  return bits.join(', ');
}
const FIELD_LABEL: Record<string, string> = {
  paymentAmountCents: 'Cash collected',
  bottlesDeliveredFull: 'Bottles delivered',
  bottlesEmptiesPickedUp: 'Empties collected',
  bottlesLostDamaged: 'Lost or damaged',
  paymentMethod: 'Method',
  restOn: 'Rest goes out on',
  notes: 'Note',
};
const PAYMENT_TERMS = ['Cash on delivery', 'Net 15', 'Net 30', 'Net 60', 'Net 90'];

function describe(payload: Record<string, number | string> | null): string {
  if (!payload) return 'no changes recorded';
  // What was handed over (19 Nov 2026) arrives as lines; the server words them in quantitiesSummary.
  return Object.entries(payload)
    .filter(([k]) => k !== 'deliveredLines')
    .map(([k, v]) => (k === 'quantitiesSummary' ? String(v)
      : `${FIELD_LABEL[k] ?? k}: ${k === 'paymentAmountCents' ? money(Number(v)) : String(v)}`))
    .join(' · ');
}

const nameOf = (a: Application) => (a.account_type === 'Corporate'
  ? a.business_name ?? ''
  : [a.first_name, a.last_name].filter(Boolean).join(' '));

/** "St. Andrew" and "St Andrew" are the same parish. */
const norm = (s: string | null | undefined) =>
  (s ?? '').toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();

/** The zone whose "covers" names this parish (or town), if any. */
function zoneFor(a: Application, zones: Zone[]): Zone | null {
  const places = [a.parish, a.city].map(norm).filter(Boolean);
  return zones.find((z) => places.some((p) => norm(z.covers).includes(p) || norm(z.name) === p))
    ?? null;
}

export default function Decisions({ session }: { session: Session }) {
  const isAdmin = session.role === 'admin';
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [apps, setApps] = useState<Application[]>([]);
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  // Orders from the website by people without an account (21 Oct 2026).
  const [webOrders, setWebOrders] = useState<WebsiteOrder[]>([]);
  const [signups, setSignups] = useState<Signup[]>([]);
  const [customers, setCustomers] = useState<PickerCustomer[]>([]);
  const [params] = useSearchParams();
  const asked = params.get('show');
  const [filter, setFilter] = useState<Filter>(asked === 'money' || asked === 'accounts' ? asked : 'all');
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [emailed, setEmailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const [openFor, setOpenFor] = useState<string | null>(null);
  const [terms, setTerms] = useState({ priceTierId: '', deliveryZone: '', paymentTerms: '' });
  const [declineFor, setDeclineFor] = useState<string | null>(null);
  const [declineWhy, setDeclineWhy] = useState('');
  /** The order whose day is being changed, and to what. */
  const [dayFor, setDayFor] = useState<{ id: string; date: string } | null>(null);
  /** A zone picked for a sign-up "Not sure" of theirs (25 Nov 2026). */
  const [signupZone, setSignupZone] = useState<Record<string, string>>({});

  async function load() {
    const [a, b] = await Promise.all([
      api.get<Approval[]>('/api/approvals'),
      api.get<Application[]>('/api/applications'),
    ]);
    setApprovals(a);
    setApps(b);
    try { setTiers(await api.get<Tier[]>('/api/price-tiers')); } catch { /* not fatal */ }
    try { setZones((await api.get<Zone[]>('/api/zones')).filter((z) => !z.retired_at)); } catch { /* not fatal */ }
    try { setWebOrders(await api.get<WebsiteOrder[]>('/api/website-orders?status=Pending')); } catch { /* not fatal */ }
    try { setSignups(await api.get<Signup[]>('/api/signups')); } catch { /* not fatal */ }
    try { setCustomers(await api.get<PickerCustomer[]>('/api/customers')); } catch { /* not fatal */ }
  }
  useEffect(() => { load().catch((e) => setError(e.message)); }, []);

  async function act(what: () => Promise<string>, fallback: string) {
    setBusy(true); setError(null); setMsg(null);
    try { setMsg(await what()); await load(); } catch (e) {
      setError(e instanceof Error ? e.message : fallback);
    } finally { setBusy(false); }
  }

  const decideDay = (r: Approval, how: { deliveryDate?: string; cancel?: boolean }) => act(async () => {
    let notes: string | undefined;
    if (how.cancel) {
      const why = await askText(`Cancel ${r.entityLabel ?? 'this order'}${r.customerName ? ` for ${r.customerName}` : ''}?\n\nThe customer is emailed that it is cancelled.`,
        { label: 'Reason, for the customer (optional)', confirmLabel: 'Cancel the order' });
      if (why === null) return '';
      notes = why.trim() || undefined;
    }
    await api.post(`/api/approvals/${r.id}/review`, {
      decision: 'Approved', deliveryDate: how.deliveryDate ?? null, cancel: how.cancel === true, notes,
    });
    setDayFor(null);
    return how.cancel ? `${r.entityLabel} cancelled; the customer is told.`
      : `${r.entityLabel} booked for ${when(how.deliveryDate ?? null)}; the customer is told.`;
  }, 'Could not record the decision');

  const review = (r: Approval, decision: 'Approved' | 'Rejected') => act(async () => {
    await api.post(`/api/approvals/${r.id}/review`, { decision });
    return `${TYPE_LABEL[r.requestType] ?? r.requestType} for ${r.customerName ?? r.entityLabel ?? 'that record'} ${decision === 'Approved' ? 'approved' : 'rejected'}.`;
  }, 'Could not record the decision');

  const openApprove = (a: Application) => {
    setDeclineFor(null);
    if (openFor === a.id) { setOpenFor(null); return; }
    setOpenFor(a.id);
    setTerms({ priceTierId: '', deliveryZone: zoneFor(a, zones)?.name ?? '', paymentTerms: '' });
  };

  const approve = (a: Application) => act(async () => {
    setLink(null);
    const r = await api.post<{ invitation: { link: string } | null; emailed?: boolean; emailProblem?: string }>(
      `/api/applications/${a.id}/approve`,
      {
        priceTierId: terms.priceTierId || null,
        deliveryZone: terms.deliveryZone || null,
        paymentTerms: terms.paymentTerms || null,
      },
    );
    setLink(r.invitation?.link ?? null);
    setEmailed(!!r.emailed);
    setOpenFor(null);
    // Approving emails them at once (7 Oct 2026, point 1).
    return `${nameOf(a)} is now a customer. `
      + (r.emailed ? `We emailed ${a.email} that the account is approved, with the link to set a password.`
        : `The approval email did not go${r.emailProblem ? ` (${r.emailProblem})` : ''}: send them the link below.`);
  }, 'Could not approve');

  const decline = (a: Application) => act(async () => {
    await api.post(`/api/applications/${a.id}/decline`, { reason: declineWhy.trim() || undefined });
    setDeclineFor(null); setDeclineWhy('');
    return `${nameOf(a)} was declined.`;
  }, 'Could not decline');

  const pendingApps = apps.filter((a) => a.status === 'Pending');
  const decidedApps = apps.filter((a) => a.status !== 'Pending').slice(0, 10);
  const total = approvals.length + pendingApps.length + webOrders.length + signups.length;

  const setZoneFor = (c: Signup) => act(async () => {
    const zone = signupZone[c.id];
    const r = await api.post<{ placed: string[]; emailed: boolean }>(`/api/customers/${c.id}/zone`, { zone });
    return [`${c.name} is in ${zone}.`, r.placed.length ? `${r.placed.join(', ')} put on the round.` : '',
      r.emailed ? 'They were emailed their delivery day.' : ''].filter(Boolean).join(' ');
  }, 'Could not set the zone');

  // Same customer, signed up again under another email (2 Dec 2026): merged
  // into the account they already had; their new login comes with it.
  const linkTo = (c: Signup, d: { id: string; name: string }) => act(async () => {
    await api.post('/api/customers/merge', { survivorId: d.id, mergedId: c.id, keepAddress: true });
    return `${c.name}'s sign-up is now part of ${d.name}'s account. They sign in as they just did and see their history there.`;
  }, 'Could not link them');

  // A colleague at a company already on file (4 Dec 2026: Cindy Maresh signed
  // up as "AtPoint"): their sign-up folds into the company's account and they
  // are added as a person on it; the main contact stays.
  const [colleagueLevel, setColleagueLevel] = useState<Record<string, 'Orders' | 'Full'>>({});
  const addAsColleague = (c: Signup, d: { id: string; name: string }) => act(async () => {
    const level = colleagueLevel[c.id] ?? 'Orders';
    await api.post('/api/customers/merge', { survivorId: d.id, mergedId: c.id, keepAddress: true, newLogin: 'colleague', colleagueLevel: level });
    const who = c.contact_person || c.name;
    return `${who} is now a person on ${d.name}'s account (${level === 'Full' ? 'full access' : 'ordering only'}). They sign in as they just did and land in ${d.name}.`;
  }, 'Could not add them');

  const lookedAt = (c: Signup) => act(async () => {
    await api.post(`/api/signups/${c.id}/reviewed`);
    return `${c.name} marked as looked at.`;
  }, 'Could not mark it');

  const signupRow = (c: Signup) => (
    <div key={c.id} className="decision">
      <span className="chip ok decision-type">New customer</span>
      <div className="decision-body">
        <Link to={`/customers/${c.id}`}><strong>{c.name}</strong></Link>
        <span className="muted"> · {c.account_type === 'Corporate' ? `business${c.contact_person ? `, ask for ${c.contact_person}` : ''}` : 'home'}
          {' '}· signed up {c.signup_method === 'Google' ? 'with Google' : 'with email'} {when(c.signed_up_at)}</span>
        <div className="muted small">
          {[c.delivery_address, c.email, c.phone].filter(Boolean).join(' · ')}
        </div>
        <div className="small">
          {c.tier_name ? `${c.tier_name} prices` : 'Standard list prices'} · pay on delivery ·{' '}
          {c.delivery_zone
            ? <>{c.delivery_zone}{c.delivery_days.length ? ` (${c.delivery_days.join(', ')})` : ''}</>
            : <span style={{ color: 'var(--warn)' }}>not sure of their zone: place them</span>}
          {!c.delivery_zone && (
            <span className="row" style={{ gap: 6, marginTop: 6 }}>
              <select aria-label={`Delivery zone for ${c.name}`} value={signupZone[c.id] ?? ''}
                      onChange={(e) => setSignupZone({ ...signupZone, [c.id]: e.target.value })}>
                <option value="">Pick a zone…</option>
                {zones.filter((z) => !z.retired_at).map((z) => <option key={z.name} value={z.name}>{z.name}</option>)}
              </select>
              <button type="button" className="approve-soft" disabled={busy || !signupZone[c.id]}
                      onClick={() => setZoneFor(c)}>Set their zone</button>
            </span>
          )}
          {c.signup_method === 'Email' && !c.email_confirmed ? ' · email not confirmed yet' : ''}
        </div>
        {c.lat != null && (
          <div className="small">Pin dropped: <a href={`https://www.google.com/maps?q=${c.lat},${c.lng}`} target="_blank" rel="noopener">see it on the map</a></div>
        )}
        {(c.duplicates ?? []).some((d) => d.same_phone !== false) && (
          <div className="small" style={{ color: 'var(--warn)' }}>
            Same phone as {c.duplicates!.filter((d) => d.same_phone !== false).map((d, i) => <span key={d.id}>{i ? ', ' : ''}<Link to={`/customers/${d.id}`}>{d.name}</Link>
              {d.account_type && d.account_type !== c.account_type ? (d.account_type === 'Corporate' ? ' (a business)' : ' (a home)') : ''}</span>)}.
            {c.duplicates!.filter((d) => d.same_phone !== false).every((d) => d.account_type && d.account_type !== c.account_type)
              ? ` Probably ${c.account_type === 'Individual' ? "that business's contact person opening their own account" : 'someone from that home opening a business account'}: usually fine as it is.`
              : isAdmin ? ' If it is the same customer, link them: this sign-up and its login go onto that account.' : ' If it is the same customer, ask an administrator to link them.'}
            {isAdmin && (
              <span className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                {c.duplicates!.filter((d) => d.same_phone !== false).map((d) => (
                  <button key={d.id} type="button" className="approve-soft" disabled={busy} onClick={() => linkTo(c, d)}>
                    Same customer: link to {d.name}</button>
                ))}
              </span>
            )}
          </div>
        )}
        {(c.duplicates ?? []).some((d) => d.same_phone === false) && (
          <div className="small" style={{ color: 'var(--warn)', marginTop: 4 }}>
            A company called {c.duplicates!.filter((d) => d.same_phone === false).map((d, i) => <span key={d.id}>{i ? ', ' : ''}<Link to={`/customers/${d.id}`}>{d.name}</Link></span>)} is already a customer.
            {' '}{c.contact_person || 'This person'} is probably a colleague there.
            {isAdmin ? ' Add them to that account: the main contact stays, and this empty sign-up is folded in.' : ' Ask an administrator to add them to that account.'}
            {isAdmin && (
              <span className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <select aria-label={`Access for ${c.contact_person || c.name}`} value={colleagueLevel[c.id] ?? 'Orders'}
                        onChange={(e) => setColleagueLevel({ ...colleagueLevel, [c.id]: e.target.value as 'Orders' | 'Full' })}>
                  <option value="Orders">Orders only</option>
                  <option value="Full">Full: orders, invoices, statements and payments</option>
                </select>
                {c.duplicates!.filter((d) => d.same_phone === false).map((d) => (
                  <button key={d.id} type="button" className="approve-soft" disabled={busy} onClick={() => addAsColleague(c, d)}>
                    Same company: add {c.contact_person || 'them'} to {d.name}</button>
                ))}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="decision-actions">
        <Link className="button-link secondary" style={{ whiteSpace: 'nowrap' }} to={`/customers/${c.id}`}>Open to change</Link>
        <button className="approve-soft" disabled={busy || !c.delivery_zone}
                title={c.delivery_zone ? undefined : 'Set their delivery zone first'}
                onClick={() => lookedAt(c)}>Looks right</button>
      </div>
    </div>
  );
  const showMoney = filter !== 'accounts';
  const showAccounts = filter !== 'money';

  const pill = (key: Filter, label: string, n?: number) => (
    <button key={key} type="button" className={`pill${filter === key ? ' active' : ''}`}
            aria-pressed={filter === key} onClick={() => setFilter(key)}>
      {label}{n !== undefined ? ` · ${n}` : ''}
    </button>
  );

  const approvalRow = (r: Approval) => (
    <div key={r.id} className="decision">
      <span className={`chip ${TYPE_TONE[r.requestType] ?? 'neutral'} decision-type`}>
        {TYPE_LABEL[r.requestType] ?? r.requestType}
      </span>
      <div className="decision-body">
        <strong>{r.entityLabel ?? '—'}</strong>
        {r.customerName && <> for {r.customerName}</>}
        <div className="muted small">
          {r.reason ? `“${r.reason}” · ` : ''}asked by {r.requestedByName ?? 'someone'}, {when(r.requestedDate)}
        </div>
        {r.requestType === 'Discount' && r.entityType === 'CustomerOrder' && (
          <div className="small">A discount put on the order by office staff. Its invoice is for the full amount
            until it is approved; approving it applies it there (and to a standing order's runs). Or charge it
            at the normal price, or cancel the order.
            {r.order && !r.order.confirmationSent && !['Delivered', 'Partially Delivered', 'Cancelled'].includes(r.order.status)
              ? ' The customer has not been sent the order confirmation yet: it goes once you decide, and not at all if you cancel.'
              : ''}</div>
        )}
        {r.requestType === 'Complimentary' && (afterTheFact(r) ? (
          <div className="small">Complimentary water that has already gone (counter sale or recorded later). Approve it, or
            charge it: the customer is billed at their price.</div>
        ) : (
          <div className="small">Complimentary water entered by office staff. The order is held until you decide: approve it
            and it goes out complimentary; charge it and it goes out at their price; or cancel the order.</div>
        ))}
        {r.requestType === 'StopCorrection' && (
          <div className="small">Change to: {describe(r.payload)}</div>
        )}
        {r.requestType === 'PaymentChange' && (
          <div className="small">{(r.payload as { summary?: string } | null)?.summary ? '' : 'Change to: '}{describeChange(r.payload)}</div>
        )}
        {r.requestType === 'SameDayOrder' && (
          <div className="small">Deliver today puts it on today's round; Next delivery day moves it there. Or choose another date, or cancel it.</div>
        )}
        {r.requestType === 'SpecialDayOrder' && (
          <div className="small">
            They asked for {when(String((r.payload as { requestedDeliveryDate?: string } | null)?.requestedDeliveryDate ?? ''))}, which is not one of their delivery days.
            Approve that day, choose another date, or cancel the order.
          </div>
        )}
        {dayFor?.id === r.id && (
          <form className="row" style={{ gap: 8, marginTop: 8, alignItems: 'flex-end' }}
                onSubmit={(e) => { e.preventDefault(); if (dayFor.date) void decideDay(r, { deliveryDate: dayFor.date }); }}>
            <div className="field" style={{ margin: 0 }}>
              <label htmlFor={`day-${r.id}`}>Deliver on</label>
              <input id={`day-${r.id}`} type="date" required min={todayInJamaica()} value={dayFor.date}
                     onChange={(e) => setDayFor({ id: r.id, date: e.target.value })} />
            </div>
            <button className="approve-soft" disabled={busy || !dayFor.date}>Book it for that day</button>
            <button type="button" className="secondary" onClick={() => setDayFor(null)}>Close</button>
          </form>
        )}
      </div>
      <div className="decision-amount">
        {r.requestType === 'StopCorrection' ? (
          <span className="muted small">figures on the stop</span>
        ) : r.requestType === 'Complimentary' ? (
          <>
            <strong>{money(r.amountCents)}</strong>
            <div className="muted small">value, before GCT</div>
          </>
        ) : isDayRequest(r.requestType) || r.requestType === 'PaymentChange' ? (
          <strong>{money(r.amountCents)}</strong>
        ) : (
          <>
            <strong>−{money(r.amountCents)}</strong>
            {r.discountPercent ? <div className="muted small">{r.discountPercent}% off</div> : null}
          </>
        )}
      </div>
      <div className="decision-actions">
        {isAdmin && isDayRequest(r.requestType) ? (
          <>
            <button className="approve-soft" disabled={busy} onClick={() => review(r, 'Approved')}>
              {r.requestType === 'SameDayOrder' ? 'Deliver today' : 'Approve that day'}
            </button>
            {r.requestType === 'SameDayOrder' && (
              <button className="secondary" disabled={busy} onClick={() => review(r, 'Rejected')}>Next delivery day</button>
            )}
            <button className="secondary" disabled={busy}
                    onClick={() => setDayFor(dayFor?.id === r.id ? null : { id: r.id, date: '' })}>Change the date</button>
            <button className="danger-soft" disabled={busy} onClick={() => decideDay(r, { cancel: true })}>Cancel order</button>
          </>
        ) : isAdmin && r.requestType === 'Complimentary' ? (
          <>
            <button className="approve-soft" disabled={busy} onClick={() => review(r, 'Approved')}>
              {afterTheFact(r) ? 'Approve' : 'Approve: it goes out'}
            </button>
            <button className="secondary" disabled={busy} onClick={() => act(async () => {
              await api.post(`/api/approvals/${r.id}/review`, { decision: 'Rejected' });
              return `${r.entityLabel} is charged at ${r.customerName ?? 'the customer'}'s price${afterTheFact(r) ? '.' : ' and goes out.'}`;
            }, 'Could not record the decision')}>Charge it instead</button>
            {!afterTheFact(r) && (
              <button className="danger-soft" disabled={busy} onClick={() => act(async () => {
                await api.post(`/api/approvals/${r.id}/review`, { decision: 'Rejected', cancel: true });
                return `${r.entityLabel} cancelled.`;
              }, 'Could not record the decision')}>Cancel order</button>
            )}
          </>
        ) : isAdmin && r.requestType === 'Discount' && r.entityType === 'CustomerOrder' ? (
          <>
            <button className="approve-soft" disabled={busy} onClick={() => review(r, 'Approved')}>Approve</button>
            <button className="secondary" disabled={busy} onClick={() => act(async () => {
              await api.post(`/api/approvals/${r.id}/review`, { decision: 'Rejected' });
              return `${r.entityLabel} is charged at the normal price${r.order && !r.order.confirmationSent ? '; the customer is sent the confirmation' : ''}.`;
            }, 'Could not record the decision')}>Charge normal price</button>
            {r.order && r.order.status === 'Pending' && !r.order.standing && (
              <button className="danger-soft" disabled={busy} onClick={() => act(async () => {
                const why = await askText(
                  `Cancel ${r.entityLabel ?? 'this order'}${r.customerName ? ` for ${r.customerName}` : ''}?`
                  + (r.order?.confirmationSent
                    ? '\n\nThe customer already had the order confirmation, so they are emailed that it is cancelled.'
                    : '\n\nThe customer was never sent a confirmation, so nothing is sent to them.'),
                  { label: r.order?.confirmationSent ? 'Reason, for the customer (optional)' : 'Reason (optional)', confirmLabel: 'Cancel the order' });
                if (why === null) return '';
                await api.post(`/api/approvals/${r.id}/review`, { decision: 'Rejected', cancel: true, notes: why.trim() || undefined });
                return `${r.entityLabel} cancelled.`;
              }, 'Could not record the decision')}>Cancel order</button>
            )}
          </>
        ) : isAdmin ? (
          <>
            <button className="approve-soft" disabled={busy} onClick={() => review(r, 'Approved')}>Approve</button>
            <button className="danger-soft" disabled={busy} onClick={() => review(r, 'Rejected')}>Reject</button>
          </>
        ) : <span className="muted small">an administrator decides</span>}
      </div>
    </div>
  );

  const appRow = (a: Application) => {
    const match = zoneFor(a, zones);
    const where = [a.address_line1 ?? a.delivery_address, a.address_line2, a.city, a.parish]
      .filter(Boolean).join(', ');
    return (
      <div key={a.id} className={`decision${openFor === a.id ? ' open' : ''}`}>
        <span className="chip ok decision-type">New account</span>
        <div className="decision-body">
          <strong>{nameOf(a)}</strong>
          <span className="muted"> · {a.account_type === 'Corporate'
            ? `business${a.contact_person ? `, ask for ${a.contact_person}` : ''}` : 'home'}</span>
          <div className="muted small">
            {where || 'no address given'} · {a.email} · {a.phone} · asked {when(a.created_at)}
          </div>
          {a.notes && <div className="small">“{a.notes}”</div>}
          {a.lat != null && (
            <div className="small">
              They dropped a pin for the delivery address{a.location_accuracy_m != null ? ` (about ${a.location_accuracy_m} m)` : ''}:{' '}
              <a href={`https://www.google.com/maps?q=${a.lat},${a.lng}`} target="_blank" rel="noopener">see it on the map</a>
            </div>
          )}

          {openFor === a.id && (
            <div className="decision-terms">
              <div className="row" style={{ alignItems: 'flex-end' }}>
                <div className="field">
                  <label htmlFor={`tier-${a.id}`}>Price list</label>
                  <select id={`tier-${a.id}`} value={terms.priceTierId}
                          onChange={(e) => setTerms({ ...terms, priceTierId: e.target.value })}>
                    <option value="">Standard list prices</option>
                    {tiers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={`zone-${a.id}`}>Delivery zone</label>
                  <select id={`zone-${a.id}`} value={terms.deliveryZone}
                          onChange={(e) => setTerms({ ...terms, deliveryZone: e.target.value })}>
                    <option value="">No round yet (they collect)</option>
                    {zones.map((z) => (
                      <option key={z.id} value={z.name}>{z.name}{z.covers ? ` — ${z.covers}` : ''}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={`terms-${a.id}`}>Payment terms</label>
                  <select id={`terms-${a.id}`} value={terms.paymentTerms}
                          onChange={(e) => setTerms({ ...terms, paymentTerms: e.target.value })}>
                    <option value="">Not agreed yet</option>
                    {PAYMENT_TERMS.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div className="field">
                  <button className="approve-soft" disabled={busy} onClick={() => approve(a)}>
                    Approve and invite
                  </button>
                </div>
              </div>
              {!match && a.parish && (
                <p className="small" style={{ margin: 0, color: 'var(--bad)' }}>
                  No zone covers {a.parish} yet. Add one in <Link to="/zones">Delivery zones</Link>,
                  or leave it blank if they will collect.
                </p>
              )}
              {match && terms.deliveryZone === match.name && (
                <p className="muted small" style={{ margin: 0 }}>
                  {match.name} chosen because it covers {a.parish ?? a.city}.
                </p>
              )}
            </div>
          )}

          {declineFor === a.id && (
            <div className="decision-terms">
              <div className="row" style={{ alignItems: 'flex-end' }}>
                <div className="field" style={{ flex: '1 1 320px' }}>
                  <label htmlFor={`why-${a.id}`}>Why? (optional, kept on the record)</label>
                  <input id={`why-${a.id}`} style={{ width: '100%' }} value={declineWhy}
                         onChange={(e) => setDeclineWhy(e.target.value)} />
                </div>
                <div className="field">
                  <button className="danger-soft" disabled={busy} onClick={() => decline(a)}>
                    Decline {nameOf(a)}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
        <div className="decision-actions">
          {isAdmin ? (
            <>
              <button className={openFor === a.id ? 'secondary' : 'approve-soft'} disabled={busy}
                      onClick={() => openApprove(a)}>
                {openFor === a.id ? 'Close' : 'Approve…'}
              </button>
              <button className={declineFor === a.id ? 'secondary' : 'danger-soft'} disabled={busy}
                      onClick={() => {
                        setOpenFor(null);
                        setDeclineWhy('');
                        setDeclineFor(declineFor === a.id ? null : a.id);
                      }}>
                {declineFor === a.id ? 'Close' : 'Decline…'}
              </button>
            </>
          ) : <span className="muted small">an administrator decides</span>}
        </div>
      </div>
    );
  };

  const shown = [
    ...(showMoney ? approvals.map(approvalRow) : []),
    ...(showAccounts ? webOrders.map((w) => (
      <WebsiteOrderRow key={w.id} w={w} isAdmin={isAdmin} tiers={tiers} zones={zones} customers={customers}
                       busy={busy} act={act} onLink={(l, e) => { setLink(l); setEmailed(e); }} />
    )) : []),
    ...(showAccounts ? signups.map(signupRow) : []),
    ...(showAccounts ? pendingApps.map(appRow) : []),
  ];

  return (
    <>
      <h1>Needs a decision</h1>
      <p className="subtitle">
        Nothing here holds up a sale or a delivery. The amount owed stays as it is
        until you decide.
      </p>

      {error && <div className="notice error">{error}</div>}
      {msg && <div className="notice ok">{msg}</div>}
      {link && (
        <div className="notice info">
          <strong>{emailed ? 'The link to choose a password (already emailed to them).' : 'Send them this link so they can choose a password.'}</strong>
          <p className="small" style={{ margin: '6px 0' }}>
            It works once and expires in 7 days. {emailed ? 'Keep it here in case they ask for it on WhatsApp.' : 'Pass it on by WhatsApp or email.'}
          </p>
          <input readOnly value={link} style={{ width: '100%' }}
                 onFocus={(e) => e.currentTarget.select()} />
        </div>
      )}
      {!isAdmin && (
        <div className="notice info">
          You can see what is waiting, but only an administrator can decide.
        </div>
      )}

      <div className="pills" role="group" aria-label="Show">
        {pill('all', 'Everything', total)}
        {pill('money', 'Money changes', approvals.length)}
        {pill('accounts', 'New customers and website orders', signups.length + pendingApps.length + webOrders.length)}
      </div>

      <div className="panel" style={{ padding: 0 }}>
        {shown}
        {shown.length === 0 && (
          <p className="muted" style={{ padding: 18, margin: 0 }}>Nothing is waiting on you.</p>
        )}
      </div>

      {showAccounts && decidedApps.length > 0 && (
        <details className="panel">
          <summary style={{ cursor: 'pointer' }}><strong>Account requests already dealt with</strong></summary>
          <table style={{ marginTop: 10 }}>
            <thead><tr><th>Who</th><th>Asked</th><th>Decision</th><th>By</th></tr></thead>
            <tbody>
              {decidedApps.map((a) => (
                <tr key={a.id}>
                  <td>{nameOf(a)}{a.customer_name && a.customer_name !== nameOf(a)
                    ? <div className="muted small">now {a.customer_name}</div> : null}</td>
                  <td>{when(a.created_at)}</td>
                  <td><span className={`chip ${a.status === 'Approved' ? 'ok' : 'muted'}`}>{a.status}</span></td>
                  <td className="muted small">{a.decided_by_name ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </>
  );
}
