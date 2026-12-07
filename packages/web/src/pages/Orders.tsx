import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, getSession } from '../lib/api';
import { openSend } from '../lib/send';
import { ask, askText } from '../components/Dialog';
import { BatchBar, MultiStatusSelect, SortTh, TickAllTh, TickTd, passes, useSort, useTicks } from '../components/ListTools';
import { OPEN_STAGES, ORDER_STAGES, STAGE_WORDS, orderStage, type OrderStage } from '../lib/orderStatus';
import { downloadCsv, dollars } from '../lib/csv';
import { payMethods, useTakeCard } from '../lib/payments';
import { money, date, day, relDay, toCents, todayInJamaica } from '../lib/format';

/**
 * Orders: what is waiting, and what happened to the rest.
 *
 * Rebuilt from the approved mockup (29 Sep 2026). Each row says where the
 * order stands in words ("Collect today", "On a round", "Missed yesterday")
 * instead of the bare database status, what is on it, and the round it is
 * on. The everyday action sits on the row (Collected, for a collection);
 * the rest are under ⋯, with Cancel in red. Nothing uses browser pop-ups
 * any more: each action opens a small panel under its row.
 */

interface Order {
  id: string; order_number: string; customer_name: string; customer_id: string;
  order_date: string; requested_delivery_date: string | null;
  status: string; delivery_mode: string; grand_total_cents: number;
  discount_percent: number; source: string;
  discount_fixed_cents?: number; gct_exempt?: boolean;
  /** Approved, or waiting for an administrator (19 Nov 2026). */
  discount_status?: 'Approved' | 'Pending' | 'Rejected';
  comp_waiting?: boolean;
  has_complimentary?: boolean;
  comp_reason?: string | null;
  is_recurring: boolean; recurrence_pattern: string | null; parent_recurring_id: string | null;
  customer_zone: string | null; today: string; lines_summary: string | null;
  stop_id: string | null; stop_outcome: string | null; sheet_id: string | null;
  sheet_zone: string | null; sheet_date: string | null; sheet_status: string | null;
  sheet_started: boolean | null;
  customer_po?: string | null; address_id?: string | null; needs_review?: boolean;
  /** Where it goes (7 Dec 2026); null for collections and counter sales. */
  deliver_label?: string | null; deliver_address?: string | null; deliver_main?: boolean | null;
  /** Moves and part deliveries (7 Oct 2026, points 8 and 9). */
  events?: Array<{ kind: string; from: string; to: string; reason: string | null }>;
  remaining_summary?: string | null;
  /** Pending until the round's load is logged or it is marked ready (15 Oct 2026). */
  ready_at?: string | null; load_logged_at?: string | null; seen_at?: string | null;
  fulfilled_on?: string | null;
  /** Delivered but on no invoice yet: a weekly / monthly customer's order (3 Nov 2026). */
  awaiting_invoice?: boolean; customer_invoice_cycle?: string | null;
  /** For emailing the confirmation by hand (27 Oct 2026). */
  customer_email?: string | null;
  confirmation_email?: { at: string; to: string | null; ok: boolean; detail: string | null } | null;
  /** A delivery order with no round (25 Nov 2026), and why it came off one. */
  needs_round?: boolean; off_round_note?: string | null;
  /** Its invoice, once it has one (3 Dec 2026): the order number opens it. */
  invoice_id?: string | null;
}

/** Not on a round: waiting with none, or delivered / cancelled without ever being on one (25 Nov 2026). */
const notOnRound = (o: Order) => o.delivery_mode === 'Delivery' && (!!o.needs_round || !o.stop_id);
/** Why a waiting delivery order has no round, in words. */
function noRoundWhy(o: Order): string | null {
  if (!o.needs_round) return null;
  if (!o.customer_zone && !o.address_id) return 'No delivery zone on file';
  if (o.off_round_note) return o.off_round_note;
  return null;
}
interface Addr { id: string; label: string; address_line1: string | null; is_delivery: boolean }
interface Product {
  id: string; product_id?: string; name: string; bottles_per_case: number;
  price_per_case_cents: number; price_per_bottle_cents: number; is_bottle_charge?: boolean;
  is_charge?: boolean; charge_unit?: string | null;
}
interface OrderLine {
  id: string; product_id: string; product_name: string;
  bottles_per_case: number; cases: number; loose_bottles: number;
  price_per_case_cents: number; price_per_bottle_cents: number;
  complimentary?: boolean; comp_pending?: boolean;
}

/**
 * The Status drop-down (Everton, 11 Oct 2026: a drop-down, not buttons;
 * 15 Oct 2026: Ready, Out for Delivery, Partially Delivered, Delivered and
 * Cancelled, several at once). Nothing ticked is any status.
 */
const ORDER_SHOW: ReadonlyArray<readonly [string, string]> = [['', 'Any status'], ...ORDER_STAGES];
type When = 'any' | 'today' | 'week' | 'late' | 'range';
type Panel = 'collect' | 'repeat' | 'offround' | 'cancel' | 'undo' | 'comp';

/** Reasons offered, as on New order's Giveaway (24 Nov 2026). */
const MAKE_COMP_REASONS = ['Samples & promotion', 'Event/sponsorship', 'Donation', 'Goodwill'] as const;

/** What making a fully discounted order complimentary will do (7 Dec 2026). */
interface MakeCompPlan {
  orderNumber: string; customerName: string; valueCents: number;
  lines: Array<{ product: string; quantity: string; valueCents: number }>;
  invoices: Array<{ id: string; number: string; totalCents: number; discountBeforeCents: number; discountAfterCents: number }>;
  notInvoicedYet: boolean;
}

/** Discounted in full, decided: an administrator can make it complimentary instead. */
const discountedInFull = (o: { grand_total_cents: number; discount_percent: number;
  discount_fixed_cents?: number; discount_status?: string }) =>
  Number(o.grand_total_cents) === 0 && o.discount_status !== 'Pending' && o.discount_status !== 'Rejected'
  && (Number(o.discount_percent) >= 100 || Number(o.discount_fixed_cents ?? 0) > 0);

/** What undoing a delivery recorded in error will do (26 Oct 2026). */
interface UndoPlan {
  orderNumber: string; customerName: string;
  invoices: Array<{ id: string; number: string; totalCents: number }>;
  paymentsReversed: Array<{ id: string; receipt: string | null; method: string; amountCents: number }>;
  paymentsToCredit: Array<{ id: string; receipt: string | null; method: string; amountCents: number }>;
  cashAtStopRemovedCents: number;
  stockBack: Array<{ productId: string; name: string; bottles: number }>;
  stockStaysOnTruck: boolean;
  bottlesBack: { delivered: number; empties: number; lost: number; sold: number };
  roundsLeft: Array<{ zone: string; date: string }>;
}

import { gctTotal } from '../lib/gct';
import { unitWord } from '../lib/charges';

const STAGE_TONE: Record<OrderStage, string> = {
  pending: 'warn', ready: 'info', out: 'info', part: 'warn', delivered: 'ok', cancelled: 'muted',
};

const OUTCOME: Record<string, string> = {
  'Customer Not Home': 'not home', Refused: 'refused', Rescheduled: 'rescheduled', Other: 'not delivered',
  'Payment Only': 'paid, nothing delivered',
};

/** Where an order stands, in the words the office uses. */
function standing(o: Order, today: string): { label: string; tone: string } {
  if (o.status === 'Cancelled') return { label: 'Cancelled', tone: 'muted' };
  if (o.status === 'Delivered') {
    return {
      label: o.delivery_mode === 'Pickup' ? 'Collected'
        : o.delivery_mode === 'Counter' ? 'Sold' : 'Delivered',
      tone: 'ok',
    };
  }
  if (o.status === 'Partially Delivered') {
    return { label: o.requested_delivery_date ? `Part delivered · rest ${day(o.requested_delivery_date)}` : 'Part delivered', tone: 'warn' };
  }
  if (o.needs_review) return { label: 'Needs approval', tone: 'warn' };

  const forDay = o.requested_delivery_date ? date(o.requested_delivery_date) : null;
  if (o.delivery_mode === 'Pickup') {
    if (forDay === today) return { label: 'Collect today', tone: 'info' };
    if (forDay && forDay < today) return { label: 'Not collected yet', tone: 'warn' };
    return { label: 'To collect', tone: 'neutral' };
  }
  if (o.stop_outcome && OUTCOME[o.stop_outcome]) {
    return { label: `Missed ${relDay(o.sheet_date, today)}`, tone: 'bad' };
  }
  if (o.stop_id && o.sheet_status === 'Open') {
    if (o.sheet_started) return { label: 'Out for delivery', tone: 'info' };
    if (o.sheet_date && date(o.sheet_date) < today) return { label: 'Late', tone: 'bad' };
    return { label: 'On a round', tone: 'info' };
  }
  return { label: 'Needs a round', tone: 'warn' };
}

/** "5 x Alka Vida 5 Gallon" reads as "5 x 5 Gallon": every product is Alka Vida. */
const short = (summary: string | null) => (summary ?? '—').replace(/Alka Vida\s+/gi, '');

function howLabel(o: Order): string {
  if (o.delivery_mode === 'Pickup') return 'Collection';
  if (o.delivery_mode === 'Counter') return 'Counter sale';
  if (o.sheet_zone) return `${o.sheet_zone} round`;
  return o.customer_zone ? `Delivery · ${o.customer_zone}` : 'Delivery';
}

/** Where it goes, as one short name: "Alti", "Main address", "-" for a collection (7 Dec 2026). */
function deliverName(o: Order): string {
  if (o.delivery_mode !== 'Delivery') return '';
  return o.deliver_label || (o.deliver_main ? 'Main address' : o.deliver_address || 'Address removed');
}

function origin(o: Order): string {
  if (o.parent_recurring_id) return 'raised by standing order';
  if (o.is_recurring) return `repeats ${(o.recurrence_pattern ?? '').toLowerCase()}`.trim();
  return `${o.source === 'Portal' ? 'ordered online' : 'placed'} ${day(o.order_date)}`;
}

/**
 * The Orders screen, or (3 Dec 2026) one customer's orders on their page:
 * "in the customers order screen why is the additional step necessary to
 * perform tasks on the order?" The customer page shows this same list, with
 * the same ⋯ menu and panels, for that customer only.
 */
export default function Orders({ customerId, onChanged }: { customerId?: string; onChanged?: () => void } = {}) {
  const embedded = !!customerId;
  const takeCard = useTakeCard();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const editRef = useRef<HTMLDivElement | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [find, setFind] = useState(params.get('find') ?? '');
  const [show, setShow] = useState<string[]>(params.get('find') || customerId ? [] : [...OPEN_STAGES]);
  /** A date range (team feedback, point 10.1), on the delivery date or the day placed. */
  const [range, setRange] = useState({ from: '', to: '', by: 'delivery' as 'delivery' | 'placed' });
  const [poEdit, setPoEdit] = useState('');
  const [addrEdit, setAddrEdit] = useState('');
  /** Delivery or collection, changeable on a pending order (25 Nov 2026). */
  const [modeEdit, setModeEdit] = useState<'Delivery' | 'Pickup'>('Delivery');
  const [addrs, setAddrs] = useState<Addr[]>([]);
  const [empties, setEmpties] = useState('');
  const [how, setHow] = useState('');
  /** On a round, not on one, or either (25 Nov 2026). */
  const [round, setRound] = useState<'' | 'on' | 'none'>(params.get('round') === 'none' ? 'none' : params.get('round') === 'on' ? 'on' : '');
  const [when, setWhen] = useState<When>('any');
  const [limit, setLimit] = useState(50);

  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [open, setOpen] = useState<{ id: string; kind: Panel } | null>(null);
  const isAdmin = getSession()?.role === 'admin';
  const [undoPlan, setUndoPlan] = useState<UndoPlan | null>(null);
  const [undoWhy, setUndoWhy] = useState('');
  const [compPlan, setCompPlan] = useState<MakeCompPlan | null>(null);
  const [compPick, setCompPick] = useState('');
  const [compNote, setCompNote] = useState('');
  /** Cancelling: email the customer (27 Oct 2026: not for an order entered in error). */
  const [tellCustomer, setTellCustomer] = useState(true);
  const [paidNow, setPaidNow] = useState('');
  const [paidHow, setPaidHow] = useState('Cash');
  const [repeatEvery, setRepeatEvery] = useState('Weekly');

  const [editing, setEditing] = useState<Order | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  /** price: the unit price in dollars as typed, '' = their usual price. */
  const [lines, setLines] = useState<Array<{ productId: string; qty: string; price: string; comp?: boolean }>>([]);
  /** Why the complimentary water (24 Nov 2026); kept from the order unless changed. */
  const [compWhy, setCompWhy] = useState('');
  const [reqDate, setReqDate] = useState('');
  const [discount, setDiscount] = useState('0');
  const [discountAs, setDiscountAs] = useState<'%' | '$'>('%');
  const [chargeGct, setChargeGct] = useState(true);

  async function load() {
    // A date range asks the server, so orders older than the latest 500 are
    // found too; otherwise the latest 500 are filtered here.
    const q = when === 'range' && (range.from || range.to)
      ? `&from=${range.from}&to=${range.to}&dateBy=${range.by}` : '';
    const list = await api.get<Order[]>(`/api/orders?limit=500${q}${customerId ? `&customerId=${customerId}` : ''}`);
    setOrders(list);
    if (embedded) return list;
    // New online orders on screen now count as seen: the menu count clears.
    const unseen = list.filter((o) => o.source === 'Portal' && !o.seen_at && o.status !== 'Cancelled').map((o) => o.id);
    if (unseen.length) void api.post('/api/orders/seen', { ids: unseen }).catch(() => {});
    return list;
  }
  async function markReady(o: Order, ready: boolean) {
    setMenuFor(null); setBusy(true); setError(null); setMsg(null);
    try {
      await api.post(`/api/orders/${o.id}/ready`, { ready });
      setMsg(ready ? `${o.order_number} is marked Ready.` : `${o.order_number} is back to Pending.`);
      await load();
      onChanged?.();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not change it'); } finally { setBusy(false); }
  }
  // Delivered short, nothing more to come (27 Nov 2026).
  async function closeShort(o: Order) {
    setMenuFor(null); setBusy(true); setError(null); setMsg(null);
    try {
      const r = await api.post<{ orderNumber: string; stopsRemoved: number }>(`/api/orders/${o.id}/close-short`, {});
      setMsg(`${r.orderNumber} is closed as delivered: nothing more to come.`
        + (r.stopsRemoved ? ' The rest was taken off its round.' : ''));
      await load();
      onChanged?.();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not close it'); } finally { setBusy(false); }
  }
  useEffect(() => {
    load().then((list) => {
      // Arriving with ?order=<id> (the customer page's overview): open it at once.
      const want = params.get('order');
      const o = want ? list.find((x) => x.id === want) : null;
      if (o) {
        const p2 = new URLSearchParams(params); p2.delete('order'); setParams(p2, { replace: true });
        openOrder(o);
      }
    }).catch((e) => setError(e.message));
  }, [when, range.from, range.to, range.by]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * The order number (Everton, 3 Dec 2026: "the link to the order should take
   * us to the screen to change this order"): a waiting order opens Change the
   * order; one that is delivered opens its invoice; otherwise its ⋯ menu.
   */
  function openOrder(o: Order) {
    if (o.status === 'Pending') { void startEdit(o); return; }
    if (o.invoice_id) { navigate(`/invoices/${o.invoice_id}`); return; }
    setMenuFor(o.id);
  }

  // A click anywhere else closes the ⋯ menu.
  useEffect(() => {
    if (!menuFor) return;
    const close = () => setMenuFor(null);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [menuFor]);

  async function startEdit(o: Order) {
    setError(null); setMsg(null);
    try {
      // Price against this customer's own tier, so the edited total matches
      // what the server will save.
      const priced = await api.get<Product[]>(`/api/customers/${o.customer_id}/prices`);
      setProducts(priced.map((p) => ({ ...p, id: p.product_id ?? p.id })));

      const detail = await api.get<{ lines: OrderLine[] }>(`/api/orders/${o.id}`);
      // Each line keeps the price it was taken at (repricing never rewrites
      // an order), shown so it can be seen and changed.
      setLines(detail.lines.map((l) => {
        const cased = Number(l.bottles_per_case) > 0;
        const comp = !!(l.complimentary || l.comp_pending);
        return {
          productId: l.product_id,
          qty: String(cased ? l.cases : l.loose_bottles),
          price: comp ? '' : (Number(cased ? l.price_per_case_cents : l.price_per_bottle_cents) / 100).toFixed(2),
          comp,
        };
      }));
      setCompWhy((detail as { comp_reason?: string | null }).comp_reason ?? '');
      setReqDate(o.requested_delivery_date?.slice(0, 10) ?? '');
      const fixed = Number(o.discount_fixed_cents) || 0;
      setDiscountAs(fixed > 0 ? '$' : '%');
      setDiscount(fixed > 0 ? (fixed / 100).toFixed(2) : String(Number(o.discount_percent) || 0));
      setChargeGct(!o.gct_exempt);
      setPoEdit(o.customer_po ?? '');
      setAddrEdit(o.address_id ?? '');
      setModeEdit(o.delivery_mode === 'Pickup' ? 'Pickup' : 'Delivery');
      setAddrs(await api.get<Addr[]>(`/api/customers/${o.customer_id}/addresses`).catch(() => []));
      setEditing(o);
      if (embedded) setTimeout(() => editRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
      else window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open that order');
    }
  }

  const productOf = (id: string) => products.find((p) => p.id === id);
  const usualOf = (p: Product) => (Number(p.bottles_per_case) > 0
    ? Number(p.price_per_case_cents) : Number(p.price_per_bottle_cents));
  const unitOf = (l: { productId: string; price: string }) => {
    const p = productOf(l.productId);
    if (!p) return 0;
    return l.price.trim() === '' ? usualOf(p) : Math.max(0, Math.round(Number(l.price) * 100) || 0);
  };

  const totals = (() => {
    // Complimentary lines are at nothing; the server works allowances out again.
    const items = lines.map((l) => [Math.max(Math.round(Number(l.qty) || 0), 0), l.comp ? 0 : unitOf(l)] as const);
    const subtotal = items.reduce((a, [q, p]) => a + q * p, 0);
    const fixed = discountAs === '$' ? Math.max(0, Math.round((Number(discount) || 0) * 100)) : 0;
    const pct = discountAs === '%' ? Math.min(Math.max(Number(discount) || 0, 0), 100) : 0;
    const discountAmount = fixed > 0 ? Math.min(fixed, subtotal) : Math.round(subtotal * (pct / 100));
    const { gct, grandTotal } = gctTotal(items, discountAmount, chargeGct);
    return { subtotal, discountAmount, gct, grandTotal, fixed, pct };
  })();

  /** A delivery or a collection can switch; a counter sale cannot. */
  const canSwitch = !!editing && (editing.delivery_mode === 'Delivery' || editing.delivery_mode === 'Pickup');
  const editMode = canSwitch ? modeEdit : (editing?.delivery_mode ?? 'Delivery');

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setBusy(true); setError(null);
    try {
      const payload = lines
        .filter((l) => l.productId && Number(l.qty) > 0)
        .map((l) => {
          const p = productOf(l.productId)!;
          const qty = Math.round(Number(l.qty));
          const unit = unitOf(l);
          if (l.comp) {
            return Number(p.bottles_per_case) > 0
              ? { productId: l.productId, cases: qty, complimentary: true }
              : { productId: l.productId, looseBottles: qty, complimentary: true };
          }
          return Number(p.bottles_per_case) > 0
            ? { productId: l.productId, cases: qty, pricePerCaseCents: unit }
            : { productId: l.productId, looseBottles: qty, pricePerBottleCents: unit };
        });
      if (payload.length === 0) throw new Error('An order needs at least one line.');

      const r = await api.patch<{ grandTotalCents: number; warnings?: string[] }>(`/api/orders/${editing.id}`, {
        lines: payload,
        requestedDeliveryDate: reqDate || null,
        discountPercent: totals.pct,
        discountFixedCents: totals.fixed,
        gctExempt: !chargeGct,
        customerPo: poEdit,
        ...(canSwitch ? { deliveryMode: modeEdit } : {}),
        ...((canSwitch ? modeEdit : editing.delivery_mode) === 'Delivery' ? { addressId: addrEdit || null } : {}),
        compReason: compWhy.trim() || null,
      });
      const moved = reqDate && reqDate !== (editing.requested_delivery_date ?? '').slice(0, 10);
      const switched = canSwitch && modeEdit !== editing.delivery_mode;
      setMsg(`${editing.order_number} updated. New total ${money(r.grandTotalCents)}.`
        + (moved && !switched && editing.delivery_mode === 'Delivery' ? ` It is now on the round for ${day(reqDate)}.` : '')
        + (r.warnings?.length ? ` ${r.warnings.join(' ')}` : ''));
      setEditing(null);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the order');
    } finally { setBusy(false); }
  }

  /**
   * Hand a pickup order over: this is the moment it becomes a bill, exactly
   * as a delivery does when the stop is marked Delivered. Payment is optional
   * - collecting on account is normal for a corporate customer.
   */
  async function collect(o: Order) {
    await act(async () => {
      const out = await api.post<{ invoiceNumber: string | null; balanceCents: number }>(
        `/api/orders/${o.id}/collect`,
        { amountPaidCents: toCents(paidNow || '0'), method: paidHow, emptiesReturned: Number(empties) || 0 },
      );
      return out.invoiceNumber
        ? `${o.order_number} collected. Invoice ${out.invoiceNumber} raised, balance ${money(out.balanceCents)}.`
        : `${o.order_number} collected. It goes on their weekly/monthly invoice; `
          + `anything paid now is on their account.`;
    }, 'Could not record the collection');
  }

  /**
   * A weekly / monthly customer's delivered order, billed today on its own
   * invoice instead of waiting for the period to close (3 Nov 2026).
   */
  async function invoiceNow(o: Order) {
    await act(async () => {
      const r = await api.post<{ invoiceNumber: string; totalCents: number }>(`/api/orders/${o.id}/invoice-now`, {});
      return `${o.order_number} invoiced: ${r.invoiceNumber}, ${money(r.totalCents)}.`;
    }, 'Could not invoice the order');
  }

  /**
   * Turn this order into a standing order. It stays exactly as it is and
   * becomes the first delivery of the series; Alka Vida raises the ones after
   * it automatically.
   */
  async function makeStanding(o: Order) {
    await act(async () => {
      const r = await api.post<{ nextDeliveryDate: string }>(
        `/api/orders/${o.id}/recurring`, { pattern: repeatEvery },
      );
      return `${o.customer_name} now repeats ${repeatEvery.toLowerCase()}. ` +
        `The next one is for ${day(r.nextDeliveryDate)} and will be raised automatically.`;
    }, 'Could not set up the repeat');
  }

  async function cancel(o: Order) {
    await act(async () => {
      await api.post(`/api/orders/${o.id}/cancel`, { reason: 'cancelled by office', notify: tellCustomer });
      return `${o.order_number} cancelled.${tellCustomer ? '' : ' The customer was not emailed.'}`;
    }, 'Could not cancel');
  }

  /** Delivered in error (26 Oct 2026): admin only; the order is cancelled. */
  async function undo(o: Order) {
    await act(async () => {
      await api.post(`/api/orders/${o.id}/undo-delivery`, { reason: undoWhy.trim() });
      return `${o.order_number} undone: the order is cancelled and everything it moved is put back.`;
    }, 'Could not undo the delivery');
  }

  /** A fully discounted order made complimentary (7 Dec 2026): admin only. */
  async function makeComp(o: Order) {
    const reason = [compPick, compNote.trim()].filter(Boolean).join(': ');
    await act(async () => {
      await api.post(`/api/orders/${o.id}/make-complimentary`, { reason });
      return `${o.order_number} is now complimentary. It shows on the Complimentary report; any invoice it is on has no discount for it, and its total is unchanged.`;
    }, 'Could not make it complimentary');
  }

  /** Off the round, still waiting: it can go on another round or be collected. */
  async function offRound(o: Order) {
    await act(async () => {
      await api.del(`/api/stops/${o.stop_id}`);
      return `${o.order_number} taken off the ${o.sheet_zone} round. It is still waiting.`;
    }, 'Could not take it off the round');
  }

  async function act(what: () => Promise<string>, fallback: string) {
    setBusy(true); setError(null); setMsg(null);
    try {
      setMsg(await what());
      setOpen(null);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally { setBusy(false); }
  }

  const openPanel = (o: Order, kind: Panel) => {
    setMenuFor(null);
    setError(null);
    if (kind === 'undo') {
      setUndoPlan(null); setUndoWhy('');
      api.get<UndoPlan>(`/api/orders/${o.id}/undo-delivery`).then(setUndoPlan)
        .catch((e) => { setError(e instanceof Error ? e.message : 'Could not check the order'); setOpen(null); });
    }
    if (kind === 'comp') {
      setCompPlan(null); setCompPick(''); setCompNote('');
      api.get<MakeCompPlan>(`/api/orders/${o.id}/make-complimentary`).then(setCompPlan)
        .catch((e) => { setError(e instanceof Error ? e.message : 'Could not check the order'); setOpen(null); });
    }
    if (kind === 'collect') { setPaidNow(''); setPaidHow('Cash'); setEmpties(''); }
    if (kind === 'repeat') setRepeatEvery('Weekly');
    if (kind === 'cancel') setTellCustomer(true);
    setOpen(open?.id === o.id && open.kind === kind ? null : { id: o.id, kind });
  };

  // ---- what is shown ----
  const today = orders[0]?.today ? date(orders[0].today) : todayInJamaica();
  const waiting = (o: Order) => o.status === 'Pending' || o.status === 'Partially Delivered';
  const weekEnd = (() => {
    const d = new Date(`${today}T12:00:00Z`);
    const toSunday = (7 - d.getUTCDay()) % 7;
    d.setUTCDate(d.getUTCDate() + toSunday);
    return d.toISOString().slice(0, 10);
  })();
  const needle = find.trim().toLowerCase();
  const byStatus = (o: Order) => passes(show, (v) => orderStage(o) === v);
  const forDay = (o: Order) => (o.requested_delivery_date ? date(o.requested_delivery_date) : date(o.order_date));
  const byWhen = (o: Order) => {
    const d = forDay(o);
    if (when === 'today') return d === today;
    if (when === 'week') return d >= today && d <= weekEnd;
    if (when === 'late') return d < today && waiting(o);
    if (when === 'range') {
      const d2 = range.by === 'placed' ? date(o.order_date) : d;
      return (!range.from || d2 >= range.from) && (!range.to || d2 <= range.to);
    }
    return true;
  };
  const stageCount = (sg: OrderStage) => orders.filter((o) => orderStage(o) === sg).length;
  const deliveredToday = orders.filter((o) => o.status === 'Delivered'
    && date(o.fulfilled_on ?? o.requested_delivery_date ?? o.order_date) === today).length;
  const unseenOnline = orders.filter((o) => o.source === 'Portal' && !o.seen_at && o.status !== 'Cancelled').length;
  const only = (sg: OrderStage) => show.length === 1 && show[0] === sg;
  const tiles: Array<{ key: string; stage: OrderStage; n: number; label: string; sub?: string; on: boolean }> = [
    { key: 'pending', stage: 'pending', n: stageCount('pending'), label: 'New orders',
      sub: unseenOnline ? `${unseenOnline} new online` : 'not prepared yet', on: only('pending') },
    { key: 'ready', stage: 'ready', n: stageCount('ready'), label: 'Ready', sub: 'load logged or marked ready', on: only('ready') },
    { key: 'out', stage: 'out', n: stageCount('out'), label: 'Out for Delivery', sub: 'on the road', on: only('out') },
    { key: 'delivered', stage: 'delivered', n: deliveredToday, label: 'Delivered', sub: 'today', on: only('delivered') && when === 'today' },
  ];
  // Only unfinished orders ticked: soonest first, as the old Waiting list was.
  const openOnly = show.length > 0 && show.every((v) => (OPEN_STAGES as string[]).includes(v));
  const shown = orders
    .filter((o) => byStatus(o) && byWhen(o)
      && (how === '' || o.delivery_mode === how)
      && (round === '' || (round === 'none' ? notOnRound(o) : o.delivery_mode === 'Delivery' && !notOnRound(o)))
      && (!needle || o.order_number.toLowerCase().includes(needle)
        || o.customer_name.toLowerCase().includes(needle)))
    .sort((a, b) => (openOnly
      ? forDay(a).localeCompare(forDay(b)) || a.order_number.localeCompare(b.order_number)
      : 0));
  // Sorting by a heading (11 Oct 2026); until one is clicked, the order above.
  const { sorted, sort, onSort } = useSort(shown, {
    number: (o) => o.order_number, customer: (o) => o.customer_name,
    date: (o) => (o.delivery_mode === 'Counter' ? date(o.order_date) : forDay(o)),
    how: (o) => howLabel(o), to: (o) => deliverName(o), status: (o) => standing(o, today).label, total: (o) => Number(o.grand_total_cents),
  });
  const page = sorted.slice(0, limit);
  const ticks = useTicks(page.map((o) => o.id));
  const picked = page.filter((o) => ticks.has(o.id));
  const cancellable = picked.filter((o) => o.status === 'Pending');
  const closable = picked.filter((o) => o.status === 'Partially Delivered');
  const placeable = picked.filter((o) => o.needs_round);
  const exportOrders = (list: Order[]) => downloadCsv('orders', [
    ['Order', 'Customer', 'Placed', 'Delivery date', 'How', 'Deliver to', 'Address', 'Status', 'What', 'PO', 'Total'],
    ...list.map((o) => [o.order_number, o.customer_name, date(o.order_date),
      o.requested_delivery_date ? date(o.requested_delivery_date) : '', howLabel(o),
      deliverName(o), o.delivery_mode === 'Delivery' ? (o.deliver_address ?? '') : '', standing(o, today).label,
      short(o.lines_summary), o.customer_po ?? '', dollars(Number(o.grand_total_cents))]),
  ]);
  /** Put on its round (25 Nov 2026): its zone's round for its day. */
  async function putOnRound(o: Order) {
    setMenuFor(null);
    const passed = !!o.requested_delivery_date && date(o.requested_delivery_date) < today;
    let newDay: string | null = null;
    if (passed || !o.requested_delivery_date) {
      const d = await askText(`${o.order_number}'s day has passed. Which day should it go out?`, {
        label: 'Day (yyyy-mm-dd)', value: today, confirmLabel: 'Put it on that round' });
      if (!d) return;
      newDay = d.trim();
    }
    await act(async () => {
      const r = await api.post<{ orderNumber: string; zone: string; day: string }>(
        `/api/orders/${o.id}/put-on-round`, { date: newDay });
      return `${r.orderNumber} is on the ${r.zone} round for ${day(r.day)}.`;
    }, 'Could not put it on a round');
  }

  async function placePicked() {
    setBusy(true); setError(null); setMsg(null);
    try {
      const r = await api.post<{ placed: Array<{ orderNumber: string; zone: string; day: string }>; skipped: Array<{ id: string; why: string }> }>(
        '/api/orders/put-on-rounds', { orderIds: placeable.map((o) => o.id) });
      await load().catch(() => {});
      setMsg(r.placed.length ? `${r.placed.length} put on their rounds: ${r.placed.map((p) => `${p.orderNumber} (${p.zone}, ${day(p.day)})`).join(', ')}.` : 'None could be placed.');
      if (r.skipped.length) {
        const num = (id: string) => orders.find((o) => o.id === id)?.order_number ?? id;
        setError(`Not placed: ${r.skipped.map((x) => `${num(x.id)}: ${x.why}`).join(' · ')}. Use Today or the order's ⋯ menu to pick a zone or a new day.`);
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not place them'); } finally { setBusy(false); }
  }

  /** Part delivered, nothing more to come, several at once (3 Dec 2026). */
  async function closePicked() {
    const ok = await ask(`Close ${closable.length} part-delivered order${closable.length === 1 ? '' : 's'}: nothing more to come? `
      + 'What was delivered stays invoiced; the rest is dropped and taken off any round.',
    { confirmLabel: 'Close them' });
    if (!ok) return;
    setBusy(true); setError(null); setMsg(null);
    const failed: string[] = [];
    for (const o of closable) {
      try { await api.post(`/api/orders/${o.id}/close-short`, {}); }
      catch (e) { failed.push(`${o.order_number}: ${e instanceof Error ? e.message : 'could not close'}`); }
    }
    await load().catch(() => {});
    onChanged?.();
    setBusy(false);
    setMsg(`${closable.length - failed.length} closed: nothing more to come.`);
    if (failed.length) setError(failed.join(' · '));
  }

  async function cancelPicked() {
    const reason = await askText(`Cancel ${cancellable.length} order${cancellable.length === 1 ? '' : 's'}? `
      + 'Each customer is told, as when one is cancelled on its own.', { label: 'Why (optional)', confirmLabel: 'Cancel them' });
    if (reason === null) return;
    setBusy(true); setError(null); setMsg(null);
    const failed: string[] = [];
    for (const o of cancellable) {
      try { await api.post(`/api/orders/${o.id}/cancel`, { reason: reason.trim() || undefined }); }
      catch (e) { failed.push(`${o.order_number}: ${e instanceof Error ? e.message : 'could not cancel'}`); }
    }
    await load().catch(() => {});
    setBusy(false);
    setMsg(`${cancellable.length - failed.length} cancelled.`);
    if (failed.length) setError(failed.join(' · '));
  }

  /**
   * ⋯ on every order that is not cancelled (3 Dec 2026). A part-delivered
   * order had no ⋯ at all, so "Close it: nothing more to come" could not be
   * reached and old part deliveries sat on the screen as if still open.
   */
  const menu = (o: Order) => (o.status === 'Pending' ? pendingMenu(o) : doneMenu(o));

  const doneMenu = (o: Order) => (
    <div className="deskbar-pop deskbar-pop-right row-menu" role="menu">
      {o.invoice_id && (
        <button role="menuitem" className="pop-item pop-button"
                onClick={() => { setMenuFor(null); navigate(`/invoices/${o.invoice_id}`); }}>Open the invoice</button>
      )}
      {o.awaiting_invoice && (
        <button role="menuitem" className="pop-item pop-button"
                onClick={() => { setMenuFor(null); void invoiceNow(o); }}>Invoice it now</button>
      )}
      {o.status === 'Partially Delivered' && o.needs_round && noRoundWhy(o) !== 'No delivery zone on file' && (
        <button role="menuitem" className="pop-item pop-button"
                onClick={() => { void putOnRound(o); }}>Put the rest on its round</button>
      )}
      {o.status === 'Partially Delivered' && (
        <button role="menuitem" className="pop-item pop-button" onClick={() => { void closeShort(o); }}>
          Close it: nothing more to come
        </button>
      )}
      {!o.is_recurring && !o.parent_recurring_id && o.delivery_mode !== 'Counter' && (
        <button role="menuitem" className="pop-item pop-button"
                onClick={() => openPanel(o, 'repeat')}>Make it a standing order</button>
      )}
      {isAdmin && discountedInFull(o) && (
        <button role="menuitem" className="pop-item pop-button"
                onClick={() => openPanel(o, 'comp')}>Make it complimentary…</button>
      )}
      {isAdmin && (
        <>
          <div className="pop-rule" />
          <button role="menuitem" className="pop-item pop-button pop-danger"
                  onClick={() => openPanel(o, 'undo')}>Undo: delivered in error…</button>
        </>
      )}
    </div>
  );

  const pendingMenu = (o: Order) => {
    const onRound = !!o.stop_id && o.sheet_status === 'Open' && o.stop_outcome === 'Pending'
      && !o.sheet_started;
    return (
      <div className="deskbar-pop deskbar-pop-right row-menu" role="menu">
        <button role="menuitem" className="pop-item pop-button"
                onClick={() => { setMenuFor(null); startEdit(o); }}>Change the order</button>
        {!o.is_recurring && !o.parent_recurring_id && o.delivery_mode !== 'Counter' && (
          <button role="menuitem" className="pop-item pop-button"
                  onClick={() => openPanel(o, 'repeat')}>Make it a standing order</button>
        )}
        {onRound && (
          <button role="menuitem" className="pop-item pop-button"
                  onClick={() => openPanel(o, 'offround')}>Take it off the round</button>
        )}
        {o.needs_round && (noRoundWhy(o) === 'No delivery zone on file' ? (
          <button role="menuitem" className="pop-item pop-button"
                  onClick={() => { setMenuFor(null); navigate('/'); }}>Pick a zone and place it (Today)</button>
        ) : (
          <button role="menuitem" className="pop-item pop-button"
                  onClick={() => { void putOnRound(o); }}>Put on its round</button>
        ))}
        {o.status === 'Partially Delivered' && (
          <button role="menuitem" className="pop-item pop-button" onClick={() => { void closeShort(o); }}>
            Close it: nothing more to come
          </button>
        )}
        {orderStage(o) === 'pending' && (
          <button role="menuitem" className="pop-item pop-button" onClick={() => markReady(o, true)}>
            {o.delivery_mode === 'Pickup' ? 'Mark ready to collect' : 'Mark ready'}
          </button>
        )}
        {orderStage(o) === 'ready' && o.ready_at && !o.load_logged_at && (
          <button role="menuitem" className="pop-item pop-button" onClick={() => markReady(o, false)}>Not ready yet</button>
        )}
        {o.delivery_mode !== 'Counter' && (
          <button role="menuitem" className="pop-item pop-button"
                  onClick={() => { setMenuFor(null); openSend({ kind: 'order', ids: [o.id] }); }}>Email the order confirmation…</button>
        )}
        {isAdmin && discountedInFull(o) && (
          <button role="menuitem" className="pop-item pop-button"
                  onClick={() => openPanel(o, 'comp')}>Make it complimentary…</button>
        )}
        <div className="pop-rule" />
        <button role="menuitem" className="pop-item pop-button pop-danger"
                onClick={() => openPanel(o, 'cancel')}>Cancel order</button>
      </div>
    );
  };

  const panelFor = (o: Order) => {
    if (!open || open.id !== o.id) return null;
    const close = (
      <button type="button" className="secondary" onClick={() => setOpen(null)}>Close</button>
    );
    let body: ReactNode = null;
    if (open.kind === 'collect') {
      body = (
        <>
          <div className="field">
            <label htmlFor={`paid-${o.id}`}>Paid now</label>
            <input id={`paid-${o.id}`} inputMode="decimal" placeholder="0.00" style={{ width: 130 }}
                   value={paidNow} onChange={(e) => setPaidNow(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={`how-${o.id}`}>How</label>
            <select id={`how-${o.id}`} value={paidHow} onChange={(e) => setPaidHow(e.target.value)}>
              {payMethods(['Cash', 'Card', 'Bank Transfer'], takeCard).map((m) => <option key={m}>{m}</option>)}
            </select>
          </div>
          <div className="field">
            <button type="button" className="secondary"
                    onClick={() => setPaidNow((Number(o.grand_total_cents) / 100).toFixed(2))}>
              Paid in full
            </button>
          </div>
          {/gallon/i.test(o.lines_summary ?? '') && (
            <div className="field">
              <label htmlFor={`emp-${o.id}`}>5-gal empties handed in</label>
              <input id={`emp-${o.id}`} type="number" min="0" style={{ width: 90 }} value={empties}
                     onChange={(e) => setEmpties(e.target.value)} />
            </div>
          )}
          <div className="field">
            <button disabled={busy} onClick={() => collect(o)}>
              {busy ? 'Saving…' : `${o.order_number} collected`}
            </button>
          </div>
          <div className="field">{close}</div>
          <p className="muted small order-panel-note">
            Leave “Paid now” blank to put it on their account. The invoice is raised now.
          </p>
        </>
      );
    } else if (open.kind === 'repeat') {
      body = (
        <>
          <div className="field">
            <label htmlFor={`every-${o.id}`}>Repeat</label>
            <select id={`every-${o.id}`} value={repeatEvery}
                    onChange={(e) => setRepeatEvery(e.target.value)}>
              <option value="Weekly">Every week</option>
              <option value="Biweekly">Every two weeks</option>
              <option value="Monthly">Every month</option>
            </select>
          </div>
          <div className="field">
            <button disabled={busy} onClick={() => makeStanding(o)}>Make it a standing order</button>
          </div>
          <div className="field">{close}</div>
          <p className="muted small order-panel-note">
            This order stays as it is and becomes the first one. The next are raised
            automatically; pause or end them under Standing orders.
          </p>
        </>
      );
    } else if (open.kind === 'offround') {
      body = (
        <>
          <p className="order-panel-note" style={{ margin: 0 }}>
            Take {o.order_number} off the {o.sheet_zone} round for {day(o.sheet_date)}?
            The order stays waiting.
          </p>
          <div className="field">
            <button className="danger-soft" disabled={busy} onClick={() => offRound(o)}>
              Take it off
            </button>
          </div>
          <div className="field">{close}</div>
        </>
      );
    } else if (open.kind === 'comp') {
      const p = compPlan;
      body = !p ? <p className="muted" style={{ margin: 0 }}>Checking the order…</p> : (
        <>
          <p className="order-panel-note" style={{ margin: 0 }}>
            <strong>Make {p.orderNumber} for {p.customerName} complimentary.</strong> It was discounted in full;
            it becomes complimentary water instead, worth {money(p.valueCents)}:
          </p>
          <ul className="small" style={{ margin: '4px 0 8px' }}>
            {p.lines.map((l, i) => <li key={i}>{l.quantity} of {l.product} ({money(l.valueCents)})</li>)}
            {p.invoices.map((i) => (
              <li key={i.id}>Invoice {i.number}: shown as complimentary, discount {money(i.discountBeforeCents)} → {money(i.discountAfterCents)}.
                Total stays {money(i.totalCents)}.</li>
            ))}
            {p.notInvoicedYet && <li>Not invoiced yet: it will show as complimentary when it is.</li>}
            <li>It goes on the Complimentary report as approved by you. Stock, bottles and payments do not change.</li>
          </ul>
          <div className="field">
            <label htmlFor={`comp-why-${o.id}`}>Why it was complimentary (required)</label>
            <select id={`comp-why-${o.id}`} value={compPick} onChange={(e) => setCompPick(e.target.value)}>
              <option value="">Choose…</option>
              {MAKE_COMP_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`comp-note-${o.id}`}>Note (optional)</label>
            <input id={`comp-note-${o.id}`} value={compNote} style={{ width: '100%', maxWidth: 420 }}
                   placeholder="e.g. 5-gallon for their office" onChange={(e) => setCompNote(e.target.value)} />
          </div>
          <div className="field">
            <button className="approve-soft" disabled={busy || !compPick} onClick={() => makeComp(o)}>Make it complimentary</button>
          </div>
          <div className="field">{close}</div>
        </>
      );
    } else if (open.kind === 'undo') {
      const p = undoPlan;
      const b = p?.bottlesBack;
      body = !p ? <p className="muted" style={{ margin: 0 }}>Checking what this will undo…</p> : (
        <>
          <p className="order-panel-note" style={{ margin: 0 }}>
            <strong>Undo {p.orderNumber} for {p.customerName}: delivered in error.</strong> The order is cancelled and:
          </p>
          <ul className="small" style={{ margin: '4px 0 8px' }}>
            {p.invoices.map((i) => <li key={i.id}>Invoice {i.number} ({money(i.totalCents)}) is cancelled, not deleted.</li>)}
            {p.invoices.length === 0 && <li>No invoice yet (weekly/monthly billing): nothing to cancel.</li>}
            {p.paymentsReversed.map((x) => <li key={x.id}>Payment {x.receipt ?? ''} of {money(x.amountCents)} ({x.method.toLowerCase()}) taken with it is reversed.</li>)}
            {p.paymentsToCredit.map((x) => <li key={x.id}>Payment {x.receipt ?? ''} of {money(x.amountCents)} applied to it stays as credit on the account.</li>)}
            {p.cashAtStopRemovedCents > 0 && <li>{money(p.cashAtStopRemovedCents)} the driver recorded at the stop is removed.</li>}
            {p.stockBack.length > 0 && <li>Back on the stock: {p.stockBack.map((l) => `${l.bottles} × ${l.name}`).join(', ')}.</li>}
            {p.stockStaysOnTruck && <li>The goods stay on the truck and are counted back with the returns.</li>}
            {b && b.delivered + b.empties + b.lost + b.sold > 0 && (
              <li>5-gallon bottles: {b.delivered} back from the customer{b.empties ? `, ${b.empties} empties given back to them` : ''}.</li>
            )}
            {p.roundsLeft.length > 0 && <li>It comes off the {p.roundsLeft.map((r) => `${r.zone} round of ${day(r.date)}`).join(', ')}.</li>}
          </ul>
          <div className="field">
            <label htmlFor={`undo-why-${o.id}`}>Why (required, kept on the record)</label>
            <input id={`undo-why-${o.id}`} value={undoWhy} style={{ width: '100%', maxWidth: 420 }}
                   placeholder="e.g. entered against the wrong customer" onChange={(e) => setUndoWhy(e.target.value)} />
          </div>
          <div className="field">
            <button className="danger" disabled={busy || !undoWhy.trim()} onClick={() => undo(o)}>Undo the delivery</button>
          </div>
          <div className="field">{close}</div>
        </>
      );
    } else {
      body = (
        <>
          <p className="order-panel-note" style={{ margin: 0 }}>
            Cancel {o.order_number} for {o.customer_name}
            {o.stop_id && o.sheet_status === 'Open' ? `? It comes off the ${o.sheet_zone} round too.` : '?'}
          </p>
          <label className="check field">
            <input type="checkbox" checked={tellCustomer} onChange={(e) => setTellCustomer(e.target.checked)} />
            Email {o.customer_name} that it is cancelled
            <span className="muted small"> (untick for an order entered in error)</span>
          </label>
          <div className="field">
            <button className="danger-soft" disabled={busy} onClick={() => cancel(o)}>
              Cancel the order
            </button>
          </div>
          <div className="field"><button type="button" className="secondary" onClick={() => setOpen(null)}>Keep it</button></div>
        </>
      );
    }
    return (
      <tr className="order-panel-row">
        <td colSpan={9}><div className="order-panel">{body}</div></td>
      </tr>
    );
  };

  /** Moves, part deliveries and what is still to go, under the order. */
  const orderNotes = (o: Order) => (
    <>
      {(o.events?.length ?? 0) > 0 && (
        <ul className="order-events">
          {o.events!.map((ev, k) => (
            <li key={k} className={ev.kind === 'Part delivered' ? 'part' : undefined}>
              {ev.kind === 'Rescheduled'
                ? `Rescheduled from ${day(ev.from)} to ${day(ev.to)}${ev.reason ? ` (${ev.reason})` : ''}`
                : `Part delivered ${day(ev.from)}; rest ${day(ev.to)}`}
            </li>
          ))}
        </ul>
      )}
      {o.status === 'Partially Delivered' && o.remaining_summary && (
        <div className="small" style={{ color: 'var(--warn)' }}>Still to go: {short(o.remaining_summary)}</div>
      )}
    </>
  );

  return (
    <>
      {!embedded && <div className="panel-head record-head">
        <div>
          <h1>Orders</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            Only a waiting order can be changed. Once delivered, a correction goes on the invoice.
          </p>
        </div>
        <div className="record-actions">
          <button onClick={() => navigate('/orders/new')}>New order</button>
        </div>
      </div>}
      {error && <div className="notice error">{error}</div>}
      {msg && <div className="notice ok">{msg}</div>}

      {editing && (
        <div className="panel" ref={editRef} style={{ scrollMarginTop: 80 }}>
          <h2 style={{ marginTop: 0 }}>
            Edit {editing.order_number} — {editing.customer_name}
          </h2>
          <form onSubmit={saveEdit}>
            <div className="row">
              {canSwitch && (
                <div className="field">
                  <span className="label">How it goes out</span>
                  <div className="seg seg-small" role="group" aria-label="Delivery or collection">
                    {([['Delivery', 'We deliver'], ['Pickup', 'They collect']] as const).map(([k, label]) => (
                      <button key={k} type="button" aria-pressed={modeEdit === k} className={modeEdit === k ? 'active' : ''}
                              onClick={() => setModeEdit(k)}>{label}</button>
                    ))}
                  </div>
                  {modeEdit !== editing.delivery_mode && (
                    <div className="muted small">
                      {modeEdit === 'Pickup'
                        ? 'Saving takes it off its round.'
                        : 'Saving puts it on the round for the date shown.'}
                    </div>
                  )}
                </div>
              )}
              <div className="field">
                <label htmlFor="rd">{editMode === 'Pickup' ? 'Collection date' : 'Delivery date'}</label>
                <input id="rd" type="date" value={reqDate}
                       onChange={(e) => setReqDate(e.target.value)} />
                {editMode === 'Delivery' && modeEdit === editing.delivery_mode && (
                  <div className="muted small">A new date moves it to that day's round.</div>
                )}
              </div>
              {editMode === 'Delivery' && (
                <div className="field">
                  <label htmlFor="ad">Deliver to</label>
                  <select id="ad" value={addrEdit} onChange={(e) => setAddrEdit(e.target.value)}>
                    <option value="">Main address</option>
                    {addrs.filter((a) => a.is_delivery).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                  </select>
                </div>
              )}
              <div className="field">
                <label htmlFor="po">Customer's PO no.</label>
                <input id="po" style={{ width: 130 }} value={poEdit} onChange={(e) => setPoEdit(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="dp">Discount</label>
                <span className="money-toggle" role="group" aria-label="Discount as">
                  {(['%', '$'] as const).map((k) => (
                    <button key={k} type="button" className={discountAs === k ? 'on' : ''}
                            onClick={() => { setDiscountAs(k); setDiscount('0'); }}>{k === '%' ? '%' : '$ amount'}</button>
                  ))}
                </span>{' '}
                <input id="dp" type="number" min="0" max={discountAs === '%' ? 100 : undefined} step="0.01"
                       style={{ width: 100 }} value={discount}
                       onChange={(e) => setDiscount(e.target.value)} />
                {!isAdmin && <div className="muted small">A change to the discount goes to an administrator to approve.</div>}
              </div>
              <label className="check">
                <input type="checkbox" checked={chargeGct} onChange={(e) => setChargeGct(e.target.checked)} />
                Charge GCT
              </label>
            </div>

            <table>
              <thead>
                <tr>
                  <th style={{ width: '38%' }}>Product</th><th>Quantity</th>
                  <th className="num">Unit price</th>
                  <th className="num">Line total</th><th />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => {
                  const p = productOf(l.productId);
                  const qty = Math.max(Math.round(Number(l.qty) || 0), 0);
                  const lineTotal = !p || l.comp ? 0 : qty * unitOf(l);
                  return (
                    <tr key={i}>
                      <td>
                        <select value={l.productId} style={{ width: '100%' }}
                                onChange={(e) => setLines(lines.map((x, j) =>
                                  j === i ? { productId: e.target.value, qty: '', price: '' } : x))}>
                          <option value="">Select a product…</option>
                          {products.map((pr) => (
                            <option key={pr.id} value={pr.id}>{pr.name}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        {p ? (
                          <>
                            <input type="number" min="1" style={{ width: 90 }} value={l.qty}
                                   onChange={(e) => setLines(lines.map((x, j) =>
                                     j === i ? { ...x, qty: e.target.value } : x))} />
                            <span className="muted small" style={{ marginLeft: 6 }}>
                              {p.is_charge ? unitWord(p, Number(l.qty))
                                : Number(p.bottles_per_case) > 0
                                ? `cases of ${p.bottles_per_case}` : 'bottles'}
                            </span>
                          </>
                        ) : <span className="muted small">—</span>}
                      </td>
                      <td className="num">
                        {p && !p.is_bottle_charge && (
                          <label className="small" style={{ display: 'block', whiteSpace: 'nowrap' }}>
                            <input type="checkbox" checked={!!l.comp}
                                   onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, comp: e.target.checked } : x)))} />
                            {' '}Complimentary
                          </label>
                        )}
                        {p && !l.comp && (
                          <>
                            <input type="number" min="0" step="0.01" className="price-input"
                                   aria-label={`Unit price of ${p.name}`}
                                   value={l.price === '' ? (usualOf(p) / 100).toFixed(2) : l.price}
                                   onChange={(e) => setLines(lines.map((x, j) =>
                                     j === i ? { ...x, price: e.target.value } : x))} />
                            <div className="muted small">per {Number(p.bottles_per_case) > 0 ? 'case' : 'bottle'}</div>
                          </>
                        )}
                      </td>
                      <td className="num">{l.comp ? <span className="ok-text small">Complimentary</span> : money(lineTotal)}</td>
                      <td className="num">
                        {lines.length > 1 && (
                          <button type="button" className="danger-soft"
                                  onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                            Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <div style={{ marginTop: 10 }}>
              <button type="button" className="secondary"
                      onClick={() => setLines([...lines, { productId: '', qty: '', price: '' }])}>
                Add line
              </button>
            </div>
            {lines.some((l) => l.comp) && (
              <div className="field" style={{ marginTop: 10, maxWidth: 520 }}>
                <label htmlFor="ed-comp">Why it is complimentary (outside an allowance)</label>
                <input id="ed-comp" value={compWhy} placeholder="e.g. Goodwill: late delivery last week"
                       onChange={(e) => setCompWhy(e.target.value)} />
                <div className="muted small">Lines ticked Complimentary come out of their allowance first.
                  {!isAdmin && ' Anything beyond it, or more than an administrator already approved, waits for an administrator before it goes out.'}</div>
              </div>
            )}

            <div style={{ maxWidth: 320, marginLeft: 'auto', marginTop: 12 }}>
              <div className="total-line"><span>Subtotal</span><span>{money(totals.subtotal)}</span></div>
              <div className="total-line">
                <span>Discount</span><span>-{money(totals.discountAmount)}</span>
              </div>
              <div className="total-line"><span>GCT 15%</span><span>{money(totals.gct)}</span></div>
              <div className="total-line grand">
                <span>Total due</span><span>{money(totals.grandTotal)}</span>
              </div>
            </div>

            <div style={{ marginTop: 12 }}>
              <button disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>{' '}
              <button type="button" className="secondary" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {/* The overview (Everton, 15 Oct 2026): a count for each, and a click shows them. */}
      {!embedded && <div className="order-tiles" role="group" aria-label="Orders at a glance">
        {tiles.map((t) => (
          <button key={t.key} type="button"
                  className={`order-tile ${t.key}${t.on ? ' on' : ''}`} aria-pressed={t.on}
                  onClick={() => {
                    setShow([t.stage]); setLimit(50);
                    setWhen(t.key === 'delivered' ? 'today' : 'any');
                  }}>
            <span className="order-tile-n">{t.n}</span>
            <span className="order-tile-label">{t.label}</span>
            {t.sub && <span className="order-tile-sub">{t.sub}</span>}
          </button>
        ))}
      </div>}

      <div className="panel" style={{ padding: 0 }}>
        <div className="list-filters">
          <div className="field">
            <label htmlFor="find">Find an order</label>
            <input id="find" type="search" placeholder={embedded ? 'Order number' : 'Order number or customer'}
                   value={find} onChange={(e) => { setFind(e.target.value); setLimit(50); }} />
          </div>
          <MultiStatusSelect id="ord-st" value={show} onChange={(v) => { setShow(v); setLimit(50); }} options={ORDER_SHOW} />
          {!embedded && <>
          <div className="field">
            <label htmlFor="ord-round">Round</label>
            <select id="ord-round" value={round} onChange={(e) => { setRound(e.target.value as '' | 'on' | 'none'); setLimit(50); }}>
              <option value="">Any</option>
              <option value="on">On a round</option>
              <option value="none">Not on a round</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="kind">How</label>
            <select id="kind" value={how} onChange={(e) => setHow(e.target.value)}>
              <option value="">Any way</option>
              <option value="Delivery">Delivery</option>
              <option value="Pickup">Collection</option>
              <option value="Counter">Counter sale</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="when">For</label>
            <select id="when" value={when} onChange={(e) => setWhen(e.target.value as When)}>
              <option value="any">Any day</option>
              <option value="today">Today</option>
              <option value="week">This week</option>
              <option value="late">Late (before today)</option>
              <option value="range">Dates…</option>
            </select>
          </div>
          {when === 'range' && (
            <>
              <div className="field">
                <label htmlFor="rfrom">From</label>
                <input id="rfrom" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="rto">To</label>
                <input id="rto" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="rby">By</label>
                <select id="rby" value={range.by} onChange={(e) => setRange({ ...range, by: e.target.value as 'delivery' | 'placed' })}>
                  <option value="delivery">Delivery date</option>
                  <option value="placed">Day placed</option>
                </select>
              </div>
            </>
          )}
          </>}
        </div>

        <BatchBar inset count={picked.length} noun={['order', 'orders']} busy={busy}
                  summary={money(picked.reduce((a, o) => a + Number(o.grand_total_cents), 0))}
                  onClear={ticks.clear}
                  actions={[
                    { label: 'Export to Excel', run: () => exportOrders(picked) },
                    { label: 'Put on their rounds', run: () => { void placePicked(); },
                      disabledWhy: placeable.length ? null : 'Only delivery orders with no round can be placed' },
                    { label: 'Close: nothing more to come', run: () => { void closePicked(); },
                      disabledWhy: closable.length ? null : 'Only part-delivered orders can be closed' },
                    { label: 'Cancel orders', danger: true, run: () => { void cancelPicked(); },
                      disabledWhy: cancellable.length ? null : 'Only orders not delivered yet can be cancelled' },
                  ]} />
        <table className="orders-table">
          <thead>
            <tr>
              <TickAllTh all={ticks.all} some={ticks.some} onToggle={ticks.toggleAll} disabled={page.length === 0} />
              <SortTh label="Order" k="number" sort={sort} onSort={onSort} />
              {!embedded && <SortTh label="Customer" k="customer" sort={sort} onSort={onSort} />}
              <SortTh label="Delivery date" k="date" sort={sort} onSort={onSort} />
              <SortTh label="How" k="how" sort={sort} onSort={onSort} />
              <SortTh label="Deliver to" k="to" sort={sort} onSort={onSort} />
              <SortTh label="Status" k="status" sort={sort} onSort={onSort} />
              <SortTh label="Total" k="total" sort={sort} onSort={onSort} className="num" />
              <th />
            </tr>
          </thead>
          <tbody>
            {page.map((o) => {
              const st = standing(o, today);
              const pending = o.status === 'Pending';
              return (
                <Fragment key={o.id}>
                  <tr className={open?.id === o.id ? 'is-open' : undefined}>
                    <TickTd checked={ticks.has(o.id)} onToggle={() => ticks.toggle(o.id)} label={`Tick ${o.order_number}`} />
                    <td data-label="Order">
                      {o.status === 'Cancelled' ? <strong>{o.order_number}</strong> : (
                        <button type="button" className="as-link order-open"
                                title={o.status === 'Pending' ? 'Change the order' : o.invoice_id ? 'Open its invoice' : 'What can be done with it'}
                                onClick={(e) => { e.stopPropagation(); openOrder(o); }}>
                          <strong>{o.order_number}</strong>
                        </button>
                      )}
                      <div className="muted small">{origin(o)}</div>
                      {o.customer_po && <div className="muted small">PO {o.customer_po}</div>}
                      {embedded && <div className="muted small">{short(o.lines_summary)}</div>}
                      {embedded && orderNotes(o)}
                    </td>
                    {!embedded && (
                      <td data-label="Customer">
                        <Link to={`/customers/${o.customer_id}?tab=orders`}>{o.customer_name}</Link>
                        <div className="muted small">{short(o.lines_summary)}</div>
                        {orderNotes(o)}
                      </td>
                    )}
                    <td data-label="Delivery date">{o.delivery_mode === 'Counter' ? day(o.order_date) : day(o.requested_delivery_date)}</td>
                    <td data-label="How">{howLabel(o)}</td>
                    <td data-label="Deliver to" className={o.delivery_mode === 'Delivery' ? 'deliver-to' : 'deliver-to deliver-none'}>
                      {o.delivery_mode === 'Delivery' ? (
                        <>
                          <span className={o.deliver_main ? undefined : 'deliver-extra'}>{deliverName(o)}</span>
                          {o.deliver_address && o.deliver_address !== deliverName(o) && (
                            <div className="muted small">{o.deliver_address}</div>
                          )}
                        </>
                      ) : <span className="muted">—</span>}
                    </td>
                    <td data-label="Status">
                      {(() => {
                        const sg = orderStage(o);
                        const words = STAGE_WORDS[sg];
                        // The stage, and underneath where it stands in words, when that says more.
                        const more = st.label.toLowerCase() !== words.toLowerCase() && sg !== 'delivered' && sg !== 'cancelled' ? st.label : null;
                        return (
                          <>
                            <span className={`chip ${STAGE_TONE[sg]}`}>{words}</span>
                            {o.source === 'Portal' && !o.seen_at && o.status !== 'Cancelled' && <span className="chip new-chip">New</span>}
                            {more && <div className={`small stage-more ${st.tone === 'bad' ? 'bad' : ''}`}>{more}</div>}
                            {noRoundWhy(o) && <div className="small muted">{noRoundWhy(o)}</div>}
                          </>
                        );
                      })()}
                    </td>
                    <td data-label="Total" className="num">{money(Number(o.grand_total_cents))}
                      {o.discount_status === 'Pending' && <div><span className="chip warn" title="The discount is waiting for an administrator">discount waiting</span></div>}
                      {o.comp_waiting && <div><span className="chip warn" title="Complimentary water waiting for an administrator: held until decided">complimentary waiting</span></div>}
                      {!o.comp_waiting && o.has_complimentary && <div><span className="chip ok" title={o.comp_reason ?? 'Complimentary water'}>complimentary</span></div>}
                    </td>
                    <td className="num order-actions">
                      {pending ? (
                        <>
                          {/* A pickup is billed when the customer actually takes it,
                              the same rule a delivery follows at the stop. */}
                          {o.delivery_mode === 'Pickup' && (
                            <button disabled={busy} onClick={() => openPanel(o, 'collect')}>Collected</button>
                          )}
                          <span className="deskbar-menu">
                            <button type="button" className="secondary more-button"
                                    aria-label={`More for ${o.order_number}`}
                                    aria-haspopup="true" aria-expanded={menuFor === o.id}
                                    onClick={(e) => { e.stopPropagation(); setMenuFor(menuFor === o.id ? null : o.id); }}>
                              ⋯
                            </button>
                            {menuFor === o.id && menu(o)}
                          </span>
                        </>
                      ) : o.status === 'Cancelled' ? null : (
                        <>
                          <span className="muted small">
                            {o.awaiting_invoice ? (
                              <>
                                {`on ${(o.customer_invoice_cycle ?? '').toLowerCase() || 'period'} invoice · `}
                                <button type="button" className="as-link small" disabled={busy}
                                        title="Raise its invoice today instead of waiting for the period to close"
                                        onClick={() => invoiceNow(o)}>Invoice now</button>
                              </>
                            ) : o.status === 'Partially Delivered' ? 'part invoiced' : 'invoiced'}
                          </span>{' '}
                          <span className="deskbar-menu">
                            <button type="button" className="secondary more-button"
                                    aria-label={`More for ${o.order_number}`}
                                    aria-haspopup="true" aria-expanded={menuFor === o.id}
                                    onClick={(e) => { e.stopPropagation(); setMenuFor(menuFor === o.id ? null : o.id); }}>
                              ⋯
                            </button>
                            {menuFor === o.id && menu(o)}
                          </span>
                        </>
                      )}
                    </td>
                  </tr>
                  {panelFor(o)}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {shown.length === 0 && (
          <p className="muted" style={{ padding: '14px 16px', margin: 0 }}>
            {orders.length === 0 ? 'No orders yet.' : 'No orders match.'}
          </p>
        )}
        <div className="list-foot">
          <span>
            {page.length} of {shown.length} {sort ? 'shown' : openOnly ? 'not finished · soonest first' : 'shown · newest first'}
          </span>
          {shown.length > page.length && (
            <button type="button" className="secondary" onClick={() => setLimit(limit + 50)}>Show more</button>
          )}
        </div>
      </div>
    </>
  );
}
