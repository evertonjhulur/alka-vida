import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, download, openPdf, seesMoney, type Session } from '../lib/api';
import AccountSwitcher from '../components/AccountSwitcher';
import PeoplePanel from '../components/PeoplePanel';
import { money, statusTone, todayInJamaica, when } from '../lib/format';
import { StatementView } from './Statement';
import { ask } from '../components/Dialog';
import { PARISHES } from '../components/CustomerForm';
import { OrderHistory, PATTERNS as REPEATS } from './PortalOrders';

interface Row {
  invoice_id: string; invoice_number: string; invoice_date: string; due_date: string | null;
  grand_total_cents: number; balance_cents: number; status: string; is_credit_note: boolean;
}

/** A product at THIS customer's own rate, from /api/customers/:id/prices. */
interface Priced {
  product_id: string; name: string; bottles_per_case: number;
  price_per_case_cents: number; price_per_bottle_cents: number;
  price_tier: string | null;
  is_returnable?: boolean; is_bottle_charge?: boolean; is_charge?: boolean;
}

interface Address {
  id: string; label: string; address_line1: string | null; address_line2: string | null;
  city: string | null; parish: string | null; is_billing: boolean; is_delivery: boolean;
  contact_person: string | null; phone: string | null; delivery_instructions: string | null;
}

interface Position {
  balanceCents: number; overdueCents: number; overdueInvoices: number;
  nextDueDate: string | null; nextDueCents: number;
}

interface Profile {
  id: string; name: string; account_type: string; contact_person: string | null;
  phone: string | null; email: string | null; whatsapp: string | null;
  address_line1: string | null; address_line2: string | null; city: string | null; parish: string | null;
  delivery_address: string | null; delivery_instructions: string | null; delivery_zone: string | null;
  delivery_days: string[] | null; payment_terms: string | null; invoice_cycle: string | null;
  marketing_opt_out: boolean; order_emails: boolean; auto_statements: boolean; gct_exempt: boolean;
  cancel_emails?: boolean; service_emails?: boolean;
  addresses: Address[]; position: Position;
}

interface News {
  id: string; kind: string; title: string; body: string; starts_on: string; ends_on: string | null; pinned: boolean;
  images?: Array<{ id: string; url: string }>;
}

interface Home {
  position: Position; news: News[]; cutoff: string;
  whatsapp: { number: string; link: string | null };
  nextOrder: { order_number: string; requested_delivery_date: string | null; delivery_mode: string; needs_review: boolean } | null;
}

interface MyQuote {
  id: string; quote_number: string; quote_date: string; valid_until: string | null;
  status: string; grand_total_cents: number; lines_summary: string | null; expired: boolean;
}

import { gctTotal } from '../lib/gct';
import OrderLines, { type OrderGroupsView } from '../components/OrderLines';
const TABS = ['home', 'order', 'orders', 'repeats', 'account', 'quotes', 'profile'] as const;
type Tab = (typeof TABS)[number];

const KIND_TONE: Record<string, string> = { Promotion: 'ok', Closure: 'warn', Update: 'info', News: 'neutral' };
const addrLine = (a: { address_line1: string | null; address_line2: string | null; city: string | null; parish: string | null }) =>
  [a.address_line1, a.address_line2, a.city, a.parish].filter(Boolean).join(', ');

const BLANK_ADDR = { label: '', addressLine1: '', addressLine2: '', city: '', parish: '', contactPerson: '', phone: '', deliveryInstructions: '' };

export default function Portal({ session }: { session: Session }) {
  /*
   * Which module this is comes from the address, not from state: each one is
   * its own item in the sidebar, so it has to survive a reload and a
   * bookmark, and the highlighted nav item has to agree with what is on
   * screen.
   */
  const { tab: fromUrl } = useParams();
  const navigate = useNavigate();
  const tab: Tab = (TABS as readonly string[]).includes(fromUrl ?? '') ? (fromUrl as Tab) : 'home';
  // Standing orders live in Order History now (15 Oct 2026); the old address still works.
  const [search] = useSearchParams();
  const historyStart = tab === 'repeats' || search.get('show') === 'standing' ? 'standing' : 'all';
  const setTab = (t: Tab) => navigate(`/portal/${t}`);

  const [rows, setRows] = useState<Row[]>([]);
  const [prices, setPrices] = useState<Priced[]>([]);
  /** "Make this a standing order" on Place an order (15 Oct 2026): '' = just this once. */
  const [repeat, setRepeat] = useState<'' | 'Weekly' | 'Biweekly' | 'Monthly'>('');
  const [quotes, setQuotes] = useState<MyQuote[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [home, setHome] = useState<Home | null>(null);

  // How many of each product, keyed by product: every product is on the
  // screen with − / +, rather than a line to add and a product to choose.
  const [qty, setQty] = useState<Record<string, number>>({});
  const [mode, setMode] = useState<'Delivery' | 'Pickup'>('Delivery');
  const [wanted, setWanted] = useState('');
  const [notes, setNotes] = useState('');
  const [po, setPo] = useState('');
  const [addressId, setAddressId] = useState('');
  const [bottle, setBottle] = useState<Priced | null>(null);
  /** Their delivery days for the chosen address, and the next dates on them (15 Oct 2026). */
  const [dd, setDd] = useState<{ days: string[]; next: string[] } | null>(null);
  /** "Another day": a date that is not theirs, sent for approval. */
  const [otherDay, setOtherDay] = useState(false);

  const [pf, setPf] = useState<Record<string, string | boolean>>({});
  const [addrEdit, setAddrEdit] = useState<{ id: string | null; v: typeof BLANK_ADDR } | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const customerId = session.customerId;

  async function load() {
    if (!customerId) return;
    const [h, p] = await Promise.all([
      api.get<Home>('/api/portal/home'),
      api.get<Profile>('/api/portal/profile'),
    ]);
    setHome(h); setProfile(p);
    setPf({
      contactPerson: p.contact_person ?? '', phone: p.phone ?? '', whatsapp: p.whatsapp ?? '',
      // Before addresses came in parts the whole line sat in one field; it
      // opens in Street so nothing is lost.
      addressLine1: (p.address_line1 || p.city || p.parish) ? (p.address_line1 ?? '') : (p.delivery_address ?? ''),
      addressLine2: p.address_line2 ?? '', city: p.city ?? '',
      parish: p.parish ?? '', deliveryInstructions: p.delivery_instructions ?? '',
      orderEmails: p.order_emails !== false, autoStatements: p.auto_statements !== false,
      offers: !p.marketing_opt_out,
      cancelEmails: p.cancel_emails !== false, serviceEmails: p.service_emails !== false,
    });
    setRows(await api.get<Row[]>('/api/invoices'));
    // The 5-gallon bottle itself is not chosen here: it is added for any
    // shortfall in empties (7 Oct 2026, point 13).
    const all = await api.get<Priced[]>(`/api/customers/${customerId}/prices`);
    setBottle(all.find((p) => p.is_bottle_charge) ?? null);
    setPrices(all.filter((p) => !p.is_bottle_charge && !p.is_charge));
    setQuotes(await api.get<MyQuote[]>('/api/quotations').catch(() => []));
  }

  /** Accept or decline a quote sent to them (Everton, 30 Sep 2026). */
  async function answerQuote(q: MyQuote, decision: 'Accepted' | 'Declined') {
    if (decision === 'Declined' && !await ask(`Decline quotation ${q.quote_number}?`,
      { confirmLabel: 'Decline it', cancelLabel: 'Keep it', danger: true })) return;
    await act(async () => {
      await api.post(`/api/portal/quotations/${q.id}/answer`, { decision });
      setPlaced(decision === 'Accepted'
        ? `Thank you. Quotation ${q.quote_number} is accepted; we will be in touch to arrange it.`
        : `Quotation ${q.quote_number} declined.`);
    }, 'Could not send your answer');
  }

  async function act(what: () => Promise<void>, fallback: string) {
    setBusy(true); setError(null); setPlaced(null);
    try {
      await what();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally { setBusy(false); }
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    await act(async () => {
      await api.patch('/api/portal/profile', {
        contactPerson: pf.contactPerson, phone: pf.phone, whatsapp: pf.whatsapp,
        addressLine1: pf.addressLine1, addressLine2: pf.addressLine2, city: pf.city, parish: pf.parish,
        deliveryInstructions: pf.deliveryInstructions,
        orderEmails: pf.orderEmails, autoStatements: pf.autoStatements, marketingOptOut: !pf.offers,
        cancelEmails: pf.cancelEmails, serviceEmails: pf.serviceEmails,
      });
      setPlaced('Your details are saved.');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 'Could not save your details');
  }

  async function saveAddress(e: React.FormEvent) {
    e.preventDefault();
    if (!addrEdit) return;
    await act(async () => {
      if (addrEdit.id) await api.patch(`/api/portal/addresses/${addrEdit.id}`, addrEdit.v);
      else await api.post('/api/portal/addresses', addrEdit.v);
      setPlaced(`${addrEdit.v.label} saved. You can choose it when you place an order.`);
      setAddrEdit(null);
    }, 'Could not save the address');
  }

  async function removeAddress(a: Address) {
    if (!await ask(`Remove ${a.label}?`, { confirmLabel: 'Remove it', danger: true })) return;
    await act(async () => {
      await api.del(`/api/portal/addresses/${a.id}`);
      setPlaced(`${a.label} removed.`);
    }, 'Could not remove the address');
  }

  useEffect(() => { load().catch((e) => setError(e.message)); }, [customerId]);
  useEffect(() => {
    if (!customerId) return;
    api.get<{ days: string[]; next: string[] }>(`/api/portal/delivery-days${addressId ? `?addressId=${addressId}` : ''}`)
      .then(setDd).catch(() => setDd(null));
  }, [customerId, addressId]);

  const unitOf = (p: Priced) => (p.bottles_per_case > 0 ? 'case' : 'bottle');
  void unitOf;
  const rateOf = (p: Priced) => (p.bottles_per_case > 0
    ? Number(p.price_per_case_cents)
    : Number(p.price_per_bottle_cents));

  /**
   * The total this customer will actually be asked for, worked out the same
   * way the server does it: their own rate, then GCT (unless they are exempt).
   * Shown as subtotal, then GCT, then the total (team feedback, point 2).
   */
  const exempt = !!profile?.gct_exempt;
  // Full 5-gallon bottles on the order, and how many of them are short of an
  // empty in exchange: those are bought, at the bottle's price.
  const fullFives = prices.filter((p) => p.is_returnable)
    .reduce((n, p) => n + (qty[p.product_id] ?? 0) * (p.bottles_per_case > 0 ? p.bottles_per_case : 1), 0);
  // The order no longer asks how many empties will come back (27 Nov 2026):
  // the driver counts them at the door, and adds the bottle charge there
  // for any full bottle without an empty in exchange.
  const shortfall = 0;
  const totals = useMemo(() => {
    const items: Array<readonly [number, number]> = [];
    for (const p of prices) {
      const n = qty[p.product_id] ?? 0;
      if (n > 0) items.push([n, rateOf(p)]);
    }
    if (bottle && shortfall > 0) items.push([shortfall, Number(bottle.price_per_bottle_cents)]);
    return gctTotal(items, 0, !exempt);
  }, [qty, prices, exempt, bottle, shortfall]);

  const bump = (id: string, by: number) =>
    setQty((q) => ({ ...q, [id]: Math.max(0, Math.min(9999, (q[id] ?? 0) + by)) }));

  const deliveryAddresses = (profile?.addresses ?? []).filter((a) => a.is_delivery);
  const cutoff = home?.cutoff ?? '10:00';
  const nowHm = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Jamaica', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  const lateToday = mode === 'Delivery' && wanted === todayInJamaica() && nowHm >= cutoff;

  async function place(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null); setPlaced(null);

    // Whether a quantity means cases or loose bottles is the product's rule,
    // not the customer's.
    const payload = prices
      .filter((p) => (qty[p.product_id] ?? 0) > 0)
      .map((p) => (p.bottles_per_case > 0
        ? { productId: p.product_id, cases: qty[p.product_id] }
        : { productId: p.product_id, looseBottles: qty[p.product_id] }));

    if (payload.length === 0) {
      setError('Choose at least one product and say how many you want.');
      setBusy(false);
      return;
    }
    if (repeat && mode === 'Pickup' && !wanted) {
      setError('Choose the day of your first collection, so the standing order can count from it.');
      setBusy(false);
      return;
    }

    try {
      const order = await api.post<{
        orderNumber: string; grandTotalCents: number; deliveryDate?: string | null; needsReview?: boolean;
        standing?: { pattern: string; nextDeliveryDate: string }; standingError?: string;
      }>(
        '/api/orders',
        {
          lines: payload,
          deliveryMode: mode,
          requestedDeliveryDate: wanted || null,
          notes: notes || null,
          customerPo: po || null,
          addressId: mode === 'Delivery' ? (addressId || null) : null,
          emptiesExpected: null,
          repeat: repeat || undefined,
        },
      );
      setPlaced(
        `Thank you — order ${order.orderNumber} for ${money(order.grandTotalCents)} is in. `
        + (mode === 'Pickup'
          ? 'We will have it ready for you to collect.'
          : order.needsReview
            ? (otherDay && wanted && dd && !dd.days.includes(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${wanted}T12:00:00Z`).getUTCDay()])
              ? `You asked for ${when(wanted)}, which is not one of your delivery days, so we will check and confirm the day with you shortly.`
              : `It came in after our ${cutoff} cut-off for same-day delivery, so we will check it and confirm the day with you shortly.`)
            : order.deliveryDate ? `It is booked for delivery on ${when(order.deliveryDate)}.`
              : 'It will go out on the next round for your area.')
        + (order.standing ? ` It is now a standing order, ${REPEATS.find(([k]) => k === order.standing!.pattern)?.[1].toLowerCase()}; the next is on ${when(order.standing.nextDeliveryDate)}.` : '')
        + (order.standingError ? ` We could not make it a standing order: ${order.standingError}` : ''),
      );
      setQty({});
      setWanted(''); setNotes(''); setPo(''); setRepeat(''); setOtherDay(false);
      await load();
      setTab('orders');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not place the order');
    } finally { setBusy(false); }
  }

  if (!customerId) {
    return <div className="notice error">This login is not linked to a customer account.</div>;
  }

  const pos = home?.position ?? profile?.position;
  const positionFigures = () => (
    <div className="figures portal-figures">
      <div className="fig">
        <div className="fig-label">{(pos?.balanceCents ?? 0) < 0 ? 'In credit' : 'Balance'}</div>
        <div className="fig-value">{money(Math.abs(pos?.balanceCents ?? 0))}</div>
        <div className="fig-sub">{(pos?.balanceCents ?? 0) > 0 ? 'what you owe in total' : 'nothing owed'}</div>
      </div>
      <div className={`fig${(pos?.overdueCents ?? 0) > 0 ? ' attention' : ''}`}>
        <div className="fig-label">Overdue</div>
        <div className="fig-value">{money(pos?.overdueCents ?? 0)}</div>
        <div className={`fig-sub${(pos?.overdueCents ?? 0) > 0 ? ' bad' : ''}`}>
          {(pos?.overdueInvoices ?? 0) > 0
            ? `${pos!.overdueInvoices} invoice${pos!.overdueInvoices === 1 ? '' : 's'} past due` : 'nothing late'}
        </div>
      </div>
      <div className="fig">
        <div className="fig-label">Next due</div>
        <div className="fig-value" style={{ fontSize: pos?.nextDueDate ? 22 : 17 }}>
          {pos?.nextDueDate ? money(pos.nextDueCents) : '—'}
        </div>
        <div className="fig-sub">{pos?.nextDueDate ? `on ${when(pos.nextDueDate)}` : 'nothing coming due'}</div>
      </div>
    </div>
  );

  /**
   * Plain functions returning JSX, NOT nested components: a component
   * declared inside another gets a new type on every render, so the inputs
   * unmount and lose focus on every keystroke.
   */
  const pfInput = (key: string, label: string, opts: { placeholder?: string; type?: string; wide?: boolean } = {}) => (
    <div className={`field${opts.wide ? ' grow' : ''}`}>
      <label htmlFor={`pf-${key}`}>{label}</label>
      <input id={`pf-${key}`} type={opts.type ?? 'text'} value={String(pf[key] ?? '')} placeholder={opts.placeholder}
             onChange={(e) => setPf({ ...pf, [key]: e.target.value })} />
    </div>
  );
  const addrInput = (key: keyof typeof BLANK_ADDR, label: string, placeholder?: string) => (
    <div className="field grow">
      <label htmlFor={`ad-${key}`}>{label}</label>
      <input id={`ad-${key}`} value={addrEdit?.v[key] ?? ''} placeholder={placeholder}
             onChange={(e) => setAddrEdit(addrEdit && { ...addrEdit, v: { ...addrEdit.v, [key]: e.target.value } })} />
    </div>
  );

  return (
    <>
      {/* Order History heads itself, as a shop's order history does (15 Oct 2026). */}
      {tab !== 'orders' && tab !== 'repeats' && (
        <h1>{tab === 'home' && profile ? `Welcome, ${session.isMain === false ? session.name.split(' ')[0] : (profile.contact_person || profile.name)}` : 'My account'}</h1>
      )}
      {/* One person, several accounts (2 Dec 2026): which one they are in, and a switch. */}
      <AccountSwitcher session={session} />

      {error && <div className="notice error">{error}</div>}
      {placed && <div className="notice ok">{placed}</div>}

      {tab === 'home' && (
        <>
          {/*
            * Home, redone (Everton, 7 Oct 2026, point 2): News & offers first
            * and large, as picture cards; the account and the next delivery
            * underneath.
            */}
          <section className="news-hero" aria-labelledby="news-h">
            <h2 id="news-h">News &amp; offers</h2>
            {(home?.news ?? []).length === 0 ? (
              <div className="news-card news-empty">
                <div className="news-card-body">
                  <strong>Nothing new right now</strong>
                  <p className="muted" style={{ margin: '4px 0 0' }}>Our offers and news show up here first. Check back soon.</p>
                </div>
              </div>
            ) : (
              <div className="news-grid">
                {/* A post with a picture leads, large; the rest follow in order. */}
                {[...(home?.news ?? [])].sort((a, b) => Number(!!b.images?.length) - Number(!!a.images?.length)).map((n, i) => (
                  <article key={n.id} className={`news-card${i === 0 ? ' lead' : ''}${n.images?.length ? '' : ' no-pic'}`}>
                    {n.images?.[0] && (
                      <img className="news-pic" src={n.images[0].url} alt="" loading={i < 2 ? 'eager' : 'lazy'} />
                    )}
                    <div className="news-card-body">
                      <span className={`chip ${KIND_TONE[n.kind] ?? 'neutral'}`}>{n.kind === 'Promotion' ? 'Offer' : n.kind}</span>
                      <h3>{n.title}</h3>
                      {n.body && <p className="news-body">{n.body}</p>}
                      {(n.images?.length ?? 0) > 1 && (
                        <div className="news-thumbs">
                          {n.images!.slice(1).map((im) => <img key={im.id} src={im.url} alt="" loading="lazy" />)}
                        </div>
                      )}
                      {n.ends_on && <div className="muted small">Until {when(n.ends_on)}</div>}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <div className="home-actions">
            <button type="button" className="big" onClick={() => setTab('order')}>Place an order</button>
            {home?.whatsapp.link && (
              <a className="button-link whatsapp big" href={home.whatsapp.link} target="_blank" rel="noreferrer">
                Order on WhatsApp
              </a>
            )}
            <button type="button" className="secondary big" onClick={() => setTab('account')}>Invoices &amp; statement</button>
          </div>

          <div className="portal-home">
            <section className="panel">
              <h2 style={{ marginTop: 0 }}>Your next delivery</h2>
              {home?.nextOrder ? (
                <p style={{ margin: '0 0 8px' }}>
                  <strong>{home.nextOrder.order_number}</strong>{' '}
                  {home.nextOrder.needs_review ? 'is waiting for us to confirm the day.'
                    : home.nextOrder.delivery_mode === 'Pickup'
                      ? `is for you to collect${home.nextOrder.requested_delivery_date ? ` on ${when(home.nextOrder.requested_delivery_date)}` : ''}.`
                      : home.nextOrder.requested_delivery_date
                        ? `is coming on ${when(home.nextOrder.requested_delivery_date)}.`
                        : 'is going out on the next round for your area.'}
                </p>
              ) : <p className="muted" style={{ margin: '0 0 8px' }}>Nothing on order at the moment.</p>}
              <p className="muted small" style={{ margin: 0 }}>
                Same-day delivery: order by {cutoff}. After that we check with you before it goes out.
              </p>
            </section>
            {seesMoney(session) && (
              <section className="panel">
                <h2 style={{ marginTop: 0 }}>Your account</h2>
                {positionFigures()}
              </section>
            )}
          </div>
        </>
      )}

      {tab === 'order' && (
        <form onSubmit={place} className="portal-order">
          <div className="portal-order-head">
            <div>
              <h2 style={{ margin: 0 }}>Order water</h2>
              <p className="muted small" style={{ margin: '4px 0 0' }}>
                Your {prices[0]?.price_tier ? `${prices[0].price_tier} ` : ''}prices. We confirm the amount
                from what is actually delivered.
              </p>
            </div>
            {/* Make it a standing order from the start (15 Oct 2026), as on the office's New order. */}
            <div className="portal-repeat">
              <span className="ns-repeat">
                <span className="small">Make this a standing order</span>
                <button type="button" role="switch" aria-checked={!!repeat} aria-label="Make this a standing order"
                        className={`switch${repeat ? ' on' : ''}`} onClick={() => setRepeat(repeat ? '' : 'Weekly')}><span /></button>
              </span>
              {repeat && (
                <div className="seg" role="group" aria-label="How often">
                  {REPEATS.map(([k, w]) => (
                    <button key={k} type="button" className={repeat === k ? 'active' : ''} aria-pressed={repeat === k}
                            title={w} onClick={() => setRepeat(k)}>{k === 'Biweekly' ? 'Every 2 weeks' : k}</button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <section className="panel">
            {prices.map((p) => {
              const n = qty[p.product_id] ?? 0;
              const cased = p.bottles_per_case > 0;
              return (
                <div key={p.product_id} className={`drop-row${n > 0 ? ' picked' : ''}`}>
                  <div>
                    <strong>{p.name.replace(/^Alka Vida\s+/i, '')}</strong>
                    <div className="muted small">
                      {money(rateOf(p))} {cased ? `a case of ${p.bottles_per_case}` : 'a bottle'}
                      {n > 0 ? ` · ${money(n * rateOf(p))}` : ''}
                    </div>
                  </div>
                  <div className="stepper big">
                    <button type="button" className="secondary" disabled={n === 0}
                            aria-label={`Fewer ${p.name}${cased ? ' cases' : ''}`} onClick={() => bump(p.product_id, -1)}>−</button>
                    <input type="number" min="0" inputMode="numeric" aria-label={`How many ${p.name}${cased ? ' cases' : ' bottles'}`}
                           value={n || ''} placeholder="0"
                           onChange={(e) => setQty((q) => ({ ...q, [p.product_id]: Math.max(0, Math.round(Number(e.target.value) || 0)) }))} />
                    <button type="button" className="secondary"
                            aria-label={`More ${p.name}${cased ? ' cases' : ''}`} onClick={() => bump(p.product_id, 1)}>+</button>
                  </div>
                </div>
              );
            })}
          </section>

          {fullFives > 0 && (
            <section className="panel bottle-box">
              <p className="small" style={{ margin: 0 }}>
                Each full 5-gallon bottle is swapped for an empty one at the door.{' '}
                {`If you have fewer empties than full bottles, the driver adds the extra bottles${bottle ? ` at ${money(Number(bottle.price_per_bottle_cents))} each` : ''}; they are then yours to keep and swap next time.`}
              </p>
            </section>
          )}

          <section className="panel">
            <div className="seg seg-even" role="group" aria-label="Delivery or collection">
              <button type="button" className={mode === 'Delivery' ? 'active' : ''} aria-pressed={mode === 'Delivery'}
                      onClick={() => setMode('Delivery')}>Deliver to me</button>
              <button type="button" className={mode === 'Pickup' ? 'active' : ''} aria-pressed={mode === 'Pickup'}
                      onClick={() => setMode('Pickup')}>I&rsquo;ll collect</button>
            </div>
            {mode === 'Delivery' && (
              <div className="field" style={{ marginTop: 10 }}>
                <label htmlFor="addr">Deliver to</label>
                <select id="addr" value={addressId} style={{ width: '100%', minHeight: 44 }}
                        onChange={(e) => setAddressId(e.target.value)}>
                  <option value="">{profile?.delivery_address ? `Main address: ${profile.delivery_address}` : 'My main address'}</option>
                  {deliveryAddresses.map((a) => (
                    <option key={a.id} value={a.id}>{a.label}: {addrLine(a)}</option>
                  ))}
                </select>
                <div className="small" style={{ marginTop: 4 }}>
                  <button type="button" className="as-link small" onClick={() => { setTab('profile'); setAddrEdit({ id: null, v: { ...BLANK_ADDR } }); }}>
                    + Add a different delivery address
                  </button>
                </div>
              </div>
            )}
            {mode === 'Delivery' && dd && dd.days.length > 0 && (
              // Only their own delivery days (Everton, 15 Oct 2026). Another
              // day can be asked for; it waits for the office to agree.
              <div className="field" style={{ marginTop: 10 }}>
                <span className="label">Delivery day <span className="muted">· you are delivered on {dd.days.join(', ')}</span></span>
                <div className="day-choices" role="radiogroup" aria-label="Delivery day">
                  <button type="button" role="radio" aria-checked={!wanted && !otherDay}
                          className={!wanted && !otherDay ? 'active' : ''}
                          onClick={() => { setWanted(''); setOtherDay(false); }}>
                    Next delivery day<span className="small">{dd.next[0] ? when(dd.next[0]) : ''}</span>
                  </button>
                  {dd.next.slice(1, 5).map((d) => (
                    <button key={d} type="button" role="radio" aria-checked={wanted === d && !otherDay}
                            className={wanted === d && !otherDay ? 'active' : ''}
                            onClick={() => { setWanted(d); setOtherDay(false); }}>
                      {when(d)}
                    </button>
                  ))}
                  <button type="button" role="radio" aria-checked={otherDay} className={`other${otherDay ? ' active' : ''}`}
                          onClick={() => { setOtherDay(true); setWanted(''); }}>
                    Another day…<span className="small">needs our OK</span>
                  </button>
                </div>
                {otherDay && (
                  <div style={{ marginTop: 8 }}>
                    <label htmlFor="wd-other">Which day?</label>
                    <input id="wd-other" type="date" value={wanted} min={todayInJamaica()} style={{ maxWidth: 220 }}
                           onChange={(e) => setWanted(e.target.value)} />
                    {wanted && !dd.days.includes(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${wanted}T12:00:00Z`).getUTCDay()]) && (
                      <div className="notice warn" style={{ margin: '8px 0 0' }}>
                        {when(wanted)} is not one of your delivery days. We will check whether we can come then
                        and confirm with you; until then the order waits with us.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            <div className="two" style={{ marginTop: 10 }}>
              {(mode === 'Pickup' || !dd || dd.days.length === 0) ? (
                <div className="field">
                  <label htmlFor="wd">{mode === 'Pickup' ? 'When will you collect?' : 'Delivery date (optional)'}</label>
                  <input id="wd" type="date" value={wanted} min={todayInJamaica()} onChange={(e) => setWanted(e.target.value)} />
                </div>
              ) : <div />}
              <div className="field">
                <label htmlFor="po">Your PO number (optional)</label>
                <input id="po" value={po} placeholder="if your accounts team needs one"
                       onChange={(e) => setPo(e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="nt">Anything we should know?</label>
              <input id="nt" value={notes} placeholder="e.g. leave at the back gate"
                     onChange={(e) => setNotes(e.target.value)} />
            </div>
            {lateToday ? (
              <div className="notice warn" style={{ margin: 0 }}>
                It is past {cutoff}, our cut-off for same-day delivery. You can still place it: we will check
                whether it can go today and confirm with you.
              </div>
            ) : (
              <p className="muted small" style={{ margin: 0 }}>
                {mode === 'Pickup' ? 'We will have it ready for you.'
                  : dd && dd.days.length ? `Same-day orders by ${cutoff}.`
                    : `Left blank, it goes on your next delivery day. Same-day orders by ${cutoff}.`}
              </p>
            )}
          </section>

          <section className="panel portal-sum">
            {shortfall > 0 && bottle && (
              <div className="total-line muted"><span>incl. {shortfall} × 5-gallon bottle</span><span>{money(shortfall * Number(bottle.price_per_bottle_cents))}</span></div>
            )}
            <div className="total-line"><span>Subtotal</span><span>{money(totals.subtotal)}</span></div>
            <div className="total-line"><span>{exempt ? 'GCT (exempt)' : 'GCT 15%'}</span><span>{money(totals.gct)}</span></div>
            <div className="total-line grand"><span>Total</span><span>{money(totals.grandTotal)}</span></div>
          </section>
          {repeat && (
            <p className="small" style={{ margin: 0 }}>
              <strong>Standing order:</strong> we will send this {REPEATS.find(([k]) => k === repeat)?.[1].toLowerCase()},
              counting from {wanted ? when(wanted) : 'its first delivery'}. Change, pause or cancel it any time in Order History.
            </p>
          )}
          <button className="wide big" disabled={busy || totals.grandTotal === 0}>
            {busy ? 'Placing…' : repeat ? 'Place standing order' : 'Place order'}
          </button>
        </form>
      )}

      {(tab === 'orders' || tab === 'repeats') && <OrderHistory start={historyStart} />}

      {(tab === 'account' || tab === 'quotes') && !seesMoney(session) && (
        <div className="notice">Your access to this account is for ordering only. Ask the main contact if you need to see invoices, statements or quotes.</div>
      )}
      {tab === 'quotes' && seesMoney(session) && (
        <div className="panel phone-cards">
          <h2 style={{ marginTop: 0 }}>Quotes from us</h2>
          <table>
            <thead><tr><th>Quote</th><th>What</th><th>Valid until</th><th className="num">Total</th><th /></tr></thead>
            <tbody>
              {quotes.map((q) => (
                <tr key={q.id}>
                  <td className="lead"><span>{q.quote_number}</span><span className="muted small">{when(q.quote_date)}</span></td>
                  <td data-label="What" className="small">{q.lines_summary}</td>
                  <td data-label="Valid until">{q.valid_until ? when(q.valid_until) : '—'}</td>
                  <td data-label="Total" className="num money">{money(Number(q.grand_total_cents))}</td>
                  <td className="num">
                    <span className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                      <button type="button" className="secondary" disabled={busy}
                              onClick={() => openPdf(`/api/quotations/${q.id}/pdf`).catch((e) => setError(e.message))}>PDF</button>
                      {q.status === 'Sent' && !q.expired ? (
                        <>
                          <button type="button" className="approve-soft" disabled={busy} onClick={() => answerQuote(q, 'Accepted')}>Accept</button>
                          <button type="button" className="danger-soft" disabled={busy} onClick={() => answerQuote(q, 'Declined')}>Decline</button>
                        </>
                      ) : (
                        <span className="chip neutral">{q.expired ? 'Expired' : q.status === 'Converted' ? 'Accepted, ordered' : q.status}</span>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {quotes.length === 0 && <p className="muted">No quotes yet.</p>}
        </div>
      )}

      {tab === 'account' && seesMoney(session) && (
        <>
          {positionFigures()}
          <div className="panel phone-cards">
            <h2 style={{ marginTop: 0 }}>Invoices</h2>
            <p className="muted small" style={{ marginTop: 0 }}>Tap an invoice number to see it, print it or save it as a PDF.</p>
            <table>
              <thead>
                <tr>
                  <th>Invoice</th><th>Date</th><th>Due</th><th className="num">Total</th>
                  <th className="num">Balance</th><th>Status</th><th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.invoice_id}>
                    <td className="lead">
                      <Link to={`/portal/invoices/${r.invoice_id}`}>{r.invoice_number}</Link>
                      <span className={`chip ${statusTone(r.status)} phone-only`}>
                        {r.status}
                      </span>
                    </td>
                    <td data-label="Date">{when(r.invoice_date)}</td>
                    <td data-label="Due" className={r.due_date ? undefined : 'empty'}>
                      {r.is_credit_note ? '—' : r.due_date ? when(r.due_date) : '—'}
                    </td>
                    <td data-label="Total" className="num">
                      {money(Number(r.grand_total_cents))}
                    </td>
                    {/* What they still owe is the number that matters here. */}
                    <td data-label="Balance" className="num money">
                      {money(Number(r.balance_cents))}
                    </td>
                    <td className="on-desktop">
                      <span className={`chip ${statusTone(r.status)}`}>{r.status}</span>
                    </td>
                    <td className="num actions">
                      <button type="button" className="secondary" disabled={busy}
                              onClick={() => openPdf(`/api/portal/invoices/${r.invoice_id}/pdf`)
                                .catch((e) => setError(e.message))}>PDF</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length === 0 && <p className="muted">No invoices yet.</p>}
          </div>

          <h2>Statement</h2>
          <StatementView customerId={customerId} />
        </>
      )}

      {tab === 'profile' && profile && (
        <>
          <form className="panel" onSubmit={saveProfile}>
            <h2 style={{ marginTop: 0 }}>My details</h2>
            {!seesMoney(session) && <p className="notice small">Your access is for ordering only, so only the main contact can change these details.</p>}
            <p className="muted small" style={{ marginTop: 0 }}>
              {profile.name} · {profile.email}. To change the account name or email, please call us.
            </p>
            <div className="row">
              {pfInput('contactPerson', 'Contact person', { wide: true })}
              {pfInput('phone', 'Phone', { type: 'tel' })}
              {pfInput('whatsapp', 'WhatsApp (if different)', { type: 'tel' })}
            </div>
            <fieldset className="form-block">
              <legend>Main delivery address</legend>
              <div className="row">
                {pfInput('addressLine1', 'Street', { wide: true })}
                {pfInput('addressLine2', 'Apartment, building (optional)', { wide: true })}
              </div>
              <div className="row">
                {pfInput('city', 'Town or district', { wide: true })}
                <div className="field grow">
                  <label htmlFor="pf-parish">Parish</label>
                  <select id="pf-parish" value={String(pf.parish ?? '')} onChange={(e) => setPf({ ...pf, parish: e.target.value })}>
                    <option value="">Choose…</option>
                    {PARISHES.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                </div>
              </div>
            </fieldset>
            <div className="field">
              <label htmlFor="pf-di">Delivery notes for the driver</label>
              <textarea id="pf-di" rows={2} style={{ width: '100%', boxSizing: 'border-box' }}
                        placeholder="Gate code, where to leave it, who to ask for…"
                        value={String(pf.deliveryInstructions ?? '')}
                        onChange={(e) => setPf({ ...pf, deliveryInstructions: e.target.value })} />
            </div>
            <fieldset className="form-block">
              <legend>Emails from us</legend>
              <label className="check"><input type="checkbox" checked={!!pf.orderEmails}
                onChange={(e) => setPf({ ...pf, orderEmails: e.target.checked })} /> Order confirmations (placed, delivered, moved to another day)</label>
              <label className="check"><input type="checkbox" checked={!!pf.cancelEmails}
                onChange={(e) => setPf({ ...pf, cancelEmails: e.target.checked })} /> Order cancelled</label>
              <label className="check"><input type="checkbox" checked={!!pf.autoStatements}
                onChange={(e) => setPf({ ...pf, autoStatements: e.target.checked })} /> A monthly statement</label>
              <label className="check"><input type="checkbox" checked={!!pf.serviceEmails}
                onChange={(e) => setPf({ ...pf, serviceEmails: e.target.checked })} /> Service announcements (closures, holidays, changes to delivery days)</label>
              <label className="check"><input type="checkbox" checked={!!pf.offers}
                onChange={(e) => setPf({ ...pf, offers: e.target.checked })} /> News and special offers</label>
              <p className="muted small" style={{ margin: '4px 0 0' }}>
                Invoices, receipts and statements we send you always come. Every other email has an Unsubscribe link at the bottom.
              </p>
            </fieldset>
            <button disabled={busy}>{busy ? 'Saving…' : 'Save my details'}</button>
          </form>

          <div className="panel">
            <div className="panel-head">
              <h2>Other delivery addresses</h2>
              {!addrEdit && (
                <button type="button" className="secondary" onClick={() => setAddrEdit({ id: null, v: { ...BLANK_ADDR } })}>
                  + Add an address
                </button>
              )}
            </div>
            {addrEdit && (
              <form onSubmit={saveAddress} className="sub-panel" style={{ marginBottom: 12 }}>
                <div className="row">
                  {addrInput('label', 'Name it', 'e.g. Warehouse, Home')}
                  {addrInput('addressLine1', 'Street')}
                </div>
                <div className="row">
                  {addrInput('addressLine2', 'Apartment, building (optional)')}
                  {addrInput('city', 'Town or district')}
                  <div className="field grow">
                    <label htmlFor="ad-parish">Parish</label>
                    <select id="ad-parish" value={addrEdit.v.parish}
                            onChange={(e) => setAddrEdit({ ...addrEdit, v: { ...addrEdit.v, parish: e.target.value } })}>
                      <option value="">Choose…</option>
                      {PARISHES.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </div>
                </div>
                <div className="row">
                  {addrInput('contactPerson', 'Who to ask for (optional)')}
                  {addrInput('phone', 'Phone there (optional)')}
                </div>
                {addrInput('deliveryInstructions', 'Delivery notes (optional)', 'Gate code, where to leave it…')}
                <div className="row" style={{ gap: 8 }}>
                  <button disabled={busy}>Save address</button>
                  <button type="button" className="secondary" onClick={() => setAddrEdit(null)}>Cancel</button>
                </div>
              </form>
            )}
            {profile.addresses.filter((a) => a.is_delivery).length === 0 && !addrEdit && (
              <p className="muted" style={{ margin: 0 }}>None yet. Add one to have an order delivered somewhere other than your main address.</p>
            )}
            {profile.addresses.filter((a) => a.is_delivery).map((a) => (
              <div key={a.id} className="addr-row">
                <div>
                  <strong>{a.label}</strong>
                  <div className="small">{addrLine(a)}</div>
                  {a.delivery_instructions && <div className="muted small">{a.delivery_instructions}</div>}
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="secondary" onClick={() => setAddrEdit({
                    id: a.id,
                    v: {
                      label: a.label, addressLine1: a.address_line1 ?? '', addressLine2: a.address_line2 ?? '',
                      city: a.city ?? '', parish: a.parish ?? '', contactPerson: a.contact_person ?? '',
                      phone: a.phone ?? '', deliveryInstructions: a.delivery_instructions ?? '',
                    },
                  })}>Change</button>
                  <button type="button" className="danger-soft" onClick={() => removeAddress(a)}>Remove</button>
                </div>
              </div>
            ))}
          </div>
          {/* Sub-accounts (2 Dec 2026): who else signs in to this account. */}
          <PeoplePanel base="/api/portal/people"
                       canManage={!!session.isMain && session.accountType === 'Corporate'}
                       note={session.isMain && session.accountType === 'Corporate'
                         ? 'Add colleagues who order for the company, and choose what each can see.'
                         : session.isMain ? 'To add someone to a home account, please call us.' : undefined} />
        </>
      )}
    </>
  );
}

/** One invoice, for the customer: see it, print it, save it (point 6). */
export function PortalInvoice() {
  const { invoiceId } = useParams();
  const [inv, setInv] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.get<Record<string, unknown>>(`/api/invoices/${invoiceId}`).then(setInv).catch((e) => setError(e.message));
  }, [invoiceId]);
  if (error) return <div className="notice error">{error}</div>;
  if (!inv) return <p className="muted">Loading…</p>;
  const n = (k: string) => Number(inv[k] ?? 0);
  const lines = (inv.lines as Array<Record<string, unknown>>) ?? [];
  const orders = (inv.orders as Array<{ order_number: string; customer_po: string | null }>) ?? [];
  const isCN = !!inv.isCreditNote;
  // One row per order when it covers several (7 Dec 2026), as on the PDF.
  const grouped = (inv.orderGroups as OrderGroupsView | null | undefined) ?? null;
  const path = `/api/portal/invoices/${invoiceId}/pdf`;
  return (
    <>
      <p style={{ marginTop: 0 }}><Link to="/portal/account">← Statements &amp; invoices</Link></p>
      <div className="inv-title">
        <div>
          <h1 style={{ marginBottom: 2 }}>{isCN ? 'Credit note' : 'Invoice'} {String(inv.invoiceNumber)}</h1>
          {orders.length > 0 && (
            <div className="muted">Order {orders.map((o) => o.order_number).join(', ')}
              {orders.some((o) => o.customer_po) ? ` · your PO ${orders.map((o) => o.customer_po).filter(Boolean).join(', ')}` : ''}</div>
          )}
        </div>
        <span className={`chip ${statusTone(String(inv.status))}`}>{String(inv.status)}</span>
      </div>
      <div className="row" style={{ gap: 8, margin: '10px 0 14px' }}>
        <button type="button" onClick={() => openPdf(path).catch((e) => setError(e.message))}>Print</button>
        <button type="button" className="secondary"
                onClick={() => download(path, `${String(inv.invoiceNumber)}.pdf`).catch((e) => setError(e.message))}>
          Download PDF
        </button>
      </div>
      <div className="panel paper">
        <p className="small" style={{ marginTop: 0 }}>
          Dated {when(String(inv.invoiceDate))}
          {!isCN && inv.dueDate ? ` · due ${when(String(inv.dueDate))}` : ''}
          {inv.period_from && inv.period_to ? ` · deliveries ${when(String(inv.period_from))} to ${when(String(inv.period_to))}` : ''}
        </p>
        {grouped ? (
          <OrderLines grouped={grouped} lines={lines} dateText={(d) => when(d)} />
        ) : (
        <table className="paper-lines">
          <thead><tr>{lines.some((l) => l.delivered_on) && <th>Delivered</th>}<th>Item</th><th>Quantity</th><th className="num">Unit price</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {lines.map((l, i) => {
              const cased = Number(l.cases) > 0;
              return (
                <tr key={i}>
                  {lines.some((x) => x.delivered_on) && <td className="small">{l.delivered_on ? when(String(l.delivered_on)) : ''}</td>}
                  <td>{String(l.product_name ?? '')}</td>
                  <td>{cased ? `${l.cases} cs` : String(l.loose_bottles)}</td>
                  <td className="num">{money(Number(cased ? l.price_per_case_cents : l.price_per_bottle_cents))}</td>
                  <td className="num">{money(Number(l.line_total_cents))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        )}
        <div className="paper-totals">
          {grouped?.discountsOnOrders ? (
            <div className="total-line"><span>Subtotal<div className="muted small">after discounts of {money(n('discount_amount_cents'))}</div></span>
              <span>{money(n('subtotal_cents') - n('discount_amount_cents'))}</span></div>
          ) : (
            <div className="total-line"><span>Subtotal</span><span>{money(Math.abs(n('subtotal_cents')))}</span></div>
          )}
          {n('discount_amount_cents') > 0 && !grouped?.discountsOnOrders && <div className="total-line"><span>Discount</span><span>−{money(n('discount_amount_cents'))}</span></div>}
          <div className="total-line"><span>{inv.gct_exempt ? 'GCT (exempt)' : 'GCT 15%'}</span><span>{money(Math.abs(n('gct_cents')))}</span></div>
          <div className="total-line grand"><span>{isCN ? 'Credit' : 'Total'}</span><span>{money(Math.abs(n('grandTotalCents')))}</span></div>
          {!isCN && (
            <>
              <div className="total-line"><span>Paid</span><span>{money(n('amountPaidCents'))}</span></div>
              <div className="total-line grand"><span>Balance due</span><span>{money(n('balanceCents'))}</span></div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
