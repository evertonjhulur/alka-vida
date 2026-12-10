import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, openPdf, type Session } from '../lib/api';
import { openSend, useSentRefresh } from '../lib/send';
import { payMethods, useTakeCard } from '../lib/payments';
import { money, toCents, date, day, time, statusTone } from '../lib/format';
import Logo from '../components/Logo';
import OrderLines, { type OrderGroupsView } from '../components/OrderLines';
import { gctTotal } from '../lib/gct';
import { unitCount, unitWord } from '../lib/charges';

/**
 * One invoice, laid out the way the customer receives it, with what can be
 * done about it beside (approved mockup, 29 Sep 2026): money already on
 * their account and a one-click "Apply here", what has happened to it so
 * far, and the three ways to put something right. Nothing uses browser
 * pop-ups; each action opens a panel under the header.
 */

interface Line {
  id: string; product_id: string; product_name: string; cases: number;
  loose_bottles: number; bottles_per_case: number; line_total_cents: number;
  price_per_case_cents: number; price_per_bottle_cents: number;
  delivered_on?: string | null; reference?: string | null; order_id?: string | null;
  is_charge?: boolean; charge_unit?: string | null;
  /** Complimentary water (24 Nov 2026): at nothing; value = what it would have cost. */
  complimentary?: boolean; comp_kind?: string | null; comp_reason?: string | null;
  value_per_case_cents?: number | null; value_per_bottle_cents?: number | null;
}
interface ShipPlace { label: string | null; address: string | null; main: boolean; orderIds: string[] }
/** "Alti, 1 Belmont Road": the same words as the PDF (services/deliverto.ts). */
const placeLine = (p: ShipPlace) => {
  const l = p.label?.trim() || ''; const a = p.address?.trim() || '';
  return l && a ? `${l}, ${a}` : l || a || (p.main ? 'Main address' : 'Address not on file');
};
const placeTag = (p: ShipPlace) => p.label?.trim() || p.address?.trim() || (p.main ? 'Main address' : 'Other address');

interface Priced {
  product_id: string; name: string; bottles_per_case: number;
  is_charge?: boolean; charge_unit?: string | null;
  price_per_case_cents: number; price_per_bottle_cents: number;
}
/** One line in the admin's edit panel; price is typed in dollars, per case or per bottle. */
interface EditRow {
  key: string; productId: string; name: string; bpc: number; qty: string; price: string;
  /** A charge's unit (25 Nov 2026); null for water. */
  unit?: string | null; isCharge?: boolean;
  perCase: number; perBottle: number;
  orderId: string | null; deliveredOn: string | null; reference: string | null;
  /** Kept as it was on a complimentary line (24 Nov 2026). */
  comp?: { complimentary: true; compKind: string | null; compReason: string | null;
    valuePerCaseCents: number | null; valuePerBottleCents: number | null };
  /** As it was when the panel opened: lets an unticked line be ticked again (9 Dec 2026). */
  origComp?: EditRow['comp'];
}
interface Payment {
  id: string; amount_cents: number; payment_date: string; method: string;
  status: string; is_reversal: boolean; reference: string | null;
  reverses_payment_id?: string | null;
}
interface CustomerRef {
  id: string; name: string; email: string | null; phone: string | null;
  delivery_address: string | null; payment_terms: string | null;
  delivery_zone: string | null; address_line1?: string | null; address_line2?: string | null;
  city?: string | null; parish?: string | null; contact_person?: string | null;
}
interface OrderRef {
  id: string; order_number: string; delivery_mode: string;
  order_date: string; requested_delivery_date: string | null; status: string;
  customer_po?: string | null;
}
interface Delivery {
  zone: string; delivery_date: string; driver_name: string | null; driver_user_name: string | null;
  bottles_delivered_full: number; bottles_empties_picked_up: number; bottles_lost_damaged: number;
}
interface CreditNote {
  id: string; invoice_number: string; grand_total_cents: number; credit_status: string; created_at: string;
}
interface HistoryRow {
  ts: string; user_name: string | null; action: string; details: Record<string, unknown>;
}
interface Invoice {
  invoiceId: string; invoiceNumber: string; customerId: string;
  invoice_date: string; due_date: string | null; sent_date: string | null; lifecycle: string;
  created_at: string;
  subtotal_cents: number; discount_amount_cents: number; discount_status: string;
  discount_percent: number; is_credit_note: boolean;
  discount_fixed_cents?: number; gct_exempt?: boolean; cycle?: string | null;
  period_from?: string | null; period_to?: string | null; credit_status?: string;
  gct_cents: number; grandTotalCents: number; amountPaidCents: number;
  balanceCents: number; status: string; lines: Line[]; payments: Payment[];
  // Optional on purpose: an older server does not send these, and a screen
  // that assumes them turns a version mismatch into a blank page.
  customer?: CustomerRef; orders?: OrderRef[];
  delivery?: Delivery | null; creditNotes?: CreditNote[]; history?: HistoryRow[];
  onAccountCents?: number;
  /** Where its deliveries went (7 Dec 2026): the order's own address. */
  shipTo?: ShipPlace[];
  /** One row per order when it covers several (7 Dec 2026); null otherwise. */
  orderGroups?: OrderGroupsView | null;
  /** Credit notes applied to this invoice, the customer's unused credit, and
   *  (on a credit note) the invoices it was applied to. 4 Nov 2026. */
  creditApplied?: Array<{ id: string; credit_note_id: string; invoice_number: string; amount_cents: string; created_at: string }>;
  creditUnused?: Array<{ id: string; invoice_number: string; invoice_date: string; unused_cents: number }>;
  appliedFrom?: Array<{ id: string; invoice_id: string; invoice_number: string; amount_cents: string }>;
  /** Admin only (2 Dec 2026): can this go back onto the customer's weekly / monthly invoice? */
  cycleMove?: { ok: true; cycle: 'Weekly' | 'Monthly'; orders: string[]; periodTo: string; periodOver: boolean }
    | { ok: false; why: string };
  /** A balance brought across from QuickBooks (16 Oct 2026): no lines of its own. */
  is_opening_balance?: boolean; opening_reference?: string | null; notes?: string | null;
}

type Panel = 'pay' | 'edit' | 'discount' | 'credit' | 'void' | 'cycle' | null;

const METHODS = ['Cash', 'Card', 'Bank Transfer', 'Cheque', 'Other', 'Advertising offset'] as const;

const qtyText = (l: Line) => (l.is_charge ? unitCount(Number(l.loose_bottles), l.charge_unit)
  : Number(l.bottles_per_case) > 0
  ? `${l.cases} ${Number(l.cases) === 1 ? 'case' : 'cases'} of ${l.bottles_per_case}`
  : `${l.loose_bottles} ${Number(l.loose_bottles) === 1 ? 'bottle' : 'bottles'}`);
const unitPrice = (l: Line) => (Number(l.bottles_per_case) > 0
  ? Number(l.price_per_case_cents) : Number(l.price_per_bottle_cents));
/** What a complimentary line in the edit panel is worth each (9 Dec 2026). */
const compValue = (r: EditRow) => Number((r.bpc > 0 ? r.origComp?.valuePerCaseCents : r.origComp?.valuePerBottleCents) ?? 0);

function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Jamaica' });
  return Math.round((Date.parse(`${date(iso)}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
}

export default function InvoiceDetail({ session }: { session: Session }) {
  const takeCard = useTakeCard();
  const { invoiceId } = useParams();
  const isAdmin = session.role === 'admin';
  const [inv, setInv] = useState<Invoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [pay, setPay] = useState({ amount: '', method: 'Cash', reference: '', receipt: true });
  const [disc, setDisc] = useState({ percent: '', reason: '', as: '%' as '%' | '$' });
  const [credit, setCredit] = useState({ amount: '', reason: '', applyOpen: true });
  const [edit, setEdit] = useState<{
    discount: string; as: '%' | '$'; gct: boolean; reason: string; rows: EditRow[];
    invoiceDate: string; dueDate: string; add: string;
    /** A QuickBooks balance (27 Oct 2026): what is owed on it, and its QuickBooks number. */
    amount: string; qbRef: string;
  }>({ discount: '', as: '%', gct: true, reason: '', rows: [], invoiceDate: '', dueDate: '', add: '', amount: '', qbRef: '' });
  const [prices, setPrices] = useState<Priced[]>([]);
  const [voidWhy, setVoidWhy] = useState('');
  const [reversing, setReversing] = useState<{ id: string; reason: string } | null>(null);

  async function load() { setInv(await api.get<Invoice>(`/api/invoices/${invoiceId}`)); }
  useEffect(() => { load().catch((e) => setError(e.message)); }, [invoiceId]);
  // The send screen is another tab: when it says this went, show it Sent here.
  useSentRefresh(() => { load().catch(() => {}); });
  useEffect(() => {
    if (!moreOpen) return;
    const close = () => setMoreOpen(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [moreOpen]);

  if (error && !inv) return <div className="notice error">{error}</div>;
  if (!inv) return <p className="muted">Loading…</p>;
  const i = inv;
  /** A QuickBooks balance with no lines: its amount, reference and dates can change. */
  const openingOnly = !!i.is_opening_balance && (i.lines ?? []).length === 0;

  async function act(what: () => Promise<string>, fallback: string) {
    setBusy(true); setError(null); setMsg(null);
    try {
      setMsg(await what());
      setPanel(null);
      setReversing(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : fallback);
    } finally { setBusy(false); }
  }

  const open = (p: Panel) => {
    setMoreOpen(false); setError(null);
    if (p === panel) { setPanel(null); return; }
    if (p === 'pay') setPay({ amount: (i.balanceCents / 100).toFixed(2), method: 'Cash', reference: '', receipt: true });
    if (p === 'discount') setDisc({ percent: '', reason: '', as: '%' });
    if (p === 'credit') setCredit({ amount: '', reason: '', applyOpen: true });
    if (p === 'edit') {
      const fixed = Number(i.discount_fixed_cents) || 0;
      setEdit({
        discount: fixed > 0 ? (fixed / 100).toFixed(2) : String(Number(i.discount_percent) || 0),
        as: fixed > 0 ? '$' : '%', gct: !i.gct_exempt, reason: '', add: '',
        invoiceDate: date(i.invoice_date), dueDate: i.due_date ? date(i.due_date) : '',
        amount: (Number(i.grandTotalCents) / 100).toFixed(2), qbRef: i.opening_reference ?? '',
        rows: i.lines.map((l) => {
          const cased = Number(l.bottles_per_case) > 0;
          return {
            key: l.id, productId: l.product_id, name: l.product_name, bpc: Number(l.bottles_per_case),
            isCharge: !!l.is_charge, unit: l.charge_unit ?? null,
            qty: String(cased ? l.cases : l.loose_bottles),
            price: (unitPrice(l) / 100).toFixed(2),
            perCase: Number(l.price_per_case_cents), perBottle: Number(l.price_per_bottle_cents),
            orderId: l.order_id ?? null, deliveredOn: l.delivered_on ? date(l.delivered_on) : null, reference: l.reference ?? null,
            ...(l.complimentary ? (() => {
              const comp = {
                complimentary: true as const, compKind: l.comp_kind ?? null, compReason: l.comp_reason ?? null,
                valuePerCaseCents: l.value_per_case_cents ?? null, valuePerBottleCents: l.value_per_bottle_cents ?? null,
              };
              return { comp, origComp: comp };
            })() : {}),
          };
        }),
      });
      if (!openingOnly) {
        api.get<Priced[]>(`/api/customers/${i.customerId}/prices`).then(setPrices).catch(() => setPrices([]));
      }
    }
    if (p === 'void') setVoidWhy('');
    setPanel(p);
  };

  /** The document, as the customer would receive it. */
  function downloadPdf() {
    // Opens in a new tab (23 Oct 2026); its viewer prints or saves it.
    setError(null);
    openPdf(`/api/invoices/${i.invoiceId}/pdf`).catch((e) => setError(e instanceof Error ? e.message : 'Could not open the invoice'));
  }

  const recordPayment = () => act(async () => {
    const cents = toCents(pay.amount);
    const toThis = Math.min(cents, Math.max(i.balanceCents, 0));
    const r = await api.post<{ receipt?: { sentTo: string; receiptNumber: string }; receiptError?: string }>(
      '/api/payments/receive', {
        customerId: i.customerId, amountCents: cents, method: pay.method,
        reference: pay.reference || null,
        allocations: toThis > 0 ? [{ invoiceId: i.invoiceId, amountCents: toThis }] : [],
        sendReceipt: pay.receipt,
      });
    const receipt = r.receipt ? ` Receipt ${r.receipt.receiptNumber} emailed to ${r.receipt.sentTo}.`
      : r.receiptError ? ` No receipt was sent: ${r.receiptError}` : '';
    return (cents > toThis
      ? `${money(cents)} received: ${money(toThis)} against ${i.invoiceNumber}, ${money(cents - toThis)} left on their account.`
      : `${money(cents)} received against ${i.invoiceNumber}.`) + receipt;
  }, 'Could not record the payment');

  const applyHere = (cents: number) => act(async () => {
    const r = await api.post<{ appliedCents: number }>(
      `/api/invoices/${i.invoiceId}/apply-on-account`, { amountCents: cents });
    return `${money(r.appliedCents)} from their account put against ${i.invoiceNumber}.`;
  }, 'Could not apply the money');

  const applyCreditHere = (creditNoteId?: string) => act(async () => {
    const r = await api.post<{ appliedCents: number; creditNotes: string[] }>(
      `/api/invoices/${i.invoiceId}/apply-credit`, creditNoteId ? { creditNoteId } : {});
    return `${money(r.appliedCents)} of credit (${r.creditNotes.join(', ')}) applied to ${i.invoiceNumber}.`;
  }, 'Could not apply the credit');

  const takeCreditOff = (applicationId: string) => act(async () => {
    await api.del(`/api/credit-applications/${applicationId}`);
    return 'The credit was taken back off this invoice. It is unused again.';
  }, 'Could not take the credit off');

  const requestDiscount = () => act(async () => {
    const fixed = disc.as === '$' ? toCents(disc.percent) : 0;
    const r = await api.post<{ appliedImmediately?: boolean }>(`/api/invoices/${i.invoiceId}/discount`, {
      discountPercent: disc.as === '%' ? Number(disc.percent) : 0,
      discountFixedCents: fixed, reason: disc.reason.trim(),
    });
    const what = fixed > 0 ? `${money(fixed)} discount` : `${disc.percent}% discount`;
    return r.appliedImmediately
      ? `${what} given on ${i.invoiceNumber}.`
      : `${what} asked for. It is in Needs a decision; the balance stays as it is until approved.`;
  }, 'Could not record the discount');

  const raiseCredit = () => act(async () => {
    const r = await api.post<{ invoiceNumber?: string; approvalRequestId?: string | null }>(
      `/api/invoices/${i.invoiceId}/credit-note`,
      { amountCents: toCents(credit.amount), reason: credit.reason.trim(), applyToOpenInvoices: credit.applyOpen });
    return r.approvalRequestId
      ? `Credit note for ${money(toCents(credit.amount))} raised and waiting in Needs a decision.`
      : `Credit note ${r.invoiceNumber ?? ''} for ${money(toCents(credit.amount))} raised.`;
  }, 'Could not raise the credit note');

  /*
   * Admin only, at any stage (26 Oct 2026): dates, quantities, prices,
   * products added or taken off, discount, GCT. Always with a reason. Only
   * what was changed is sent, so moving a date never recalculates the money.
   */
  const rowLine = (r: EditRow) => {
    const qty = Math.max(0, Math.round(Number(r.qty) || 0));
    const unit = Math.max(0, toCents(r.price));
    return {
      productId: r.productId,
      cases: r.bpc > 0 ? qty : 0, looseBottles: r.bpc > 0 ? 0 : qty,
      pricePerCaseCents: r.bpc > 0 ? unit : r.perCase,
      pricePerBottleCents: r.bpc > 0 ? r.perBottle : unit,
      orderId: r.orderId, deliveredOn: r.deliveredOn, reference: r.reference,
      ...(r.comp ?? {}),
    };
  };
  const saveEdit = () => act(async () => {
    const body: Record<string, unknown> = { reason: edit.reason.trim() };
    if (edit.invoiceDate !== date(i.invoice_date)) body.invoiceDate = edit.invoiceDate;
    if (edit.dueDate !== (i.due_date ? date(i.due_date) : '')) body.dueDate = edit.dueDate || null;
    if (openingOnly) {
      if (toCents(edit.amount) !== Number(i.grandTotalCents)) body.openingAmountCents = toCents(edit.amount);
      if (edit.qbRef.trim() !== (i.opening_reference ?? '')) body.openingReference = edit.qbRef.trim() || null;
    } else {
      const fixed = Number(i.discount_fixed_cents) || 0;
      const wasDiscount = fixed > 0 ? (fixed / 100).toFixed(2) : String(Number(i.discount_percent) || 0);
      const wasAs = fixed > 0 ? '$' : '%';
      const lines = edit.rows.map(rowLine);
      const original = i.lines.map((l) => JSON.stringify([l.product_id,
        Number(l.bottles_per_case) > 0 ? Number(l.cases) : Number(l.loose_bottles), unitPrice(l), !!l.complimentary]));
      const now = lines.map((l, n) => JSON.stringify([l.productId,
        edit.rows[n].bpc > 0 ? l.cases : l.looseBottles, edit.rows[n].bpc > 0 ? l.pricePerCaseCents : l.pricePerBottleCents,
        !!edit.rows[n].comp]));
      if (JSON.stringify(original) !== JSON.stringify(now)) body.lines = lines;
      if (edit.discount !== wasDiscount || edit.as !== wasAs || edit.gct !== !i.gct_exempt || body.lines) {
        body.discountPercent = edit.as === '%' ? Number(edit.discount) || 0 : 0;
        body.discountFixedCents = edit.as === '$' ? toCents(edit.discount) : 0;
        body.gctExempt = !edit.gct;
      }
    }
    if (Object.keys(body).length === 1) return 'Nothing was changed.';
    const r = await api.patch<{ creditNoteId: string | null;
      chargedOnOrders?: Array<{ orderNumber: string; product: string; units: number; alsoOn: string[] }> }>(`/api/invoices/${i.invoiceId}`, body);
    const charged = r.chargedOnOrders ?? [];
    return 'Invoice changed. The change is recorded against your name.'
      + (r.creditNoteId ? ' It is now below what was paid, so a credit note was raised for the difference.' : '')
      + (charged.length ? ` ${charged.map((c) => `${c.orderNumber}'s ${c.product.replace(/^Alka Vida\s+/i, '')}`).join(', ')} ${charged.length === 1 ? 'is' : 'are'} now charged on the order too, and no longer complimentary on the Complimentary report or the customer's allowance.`
        + charged.filter((c) => c.alsoOn.length).map((c) => ` ${c.orderNumber} still shows complimentary on ${c.alsoOn.join(', ')}: untick it there too.`).join('') : '');
  }, 'Could not change the invoice');

  const addRow = (productId: string) => {
    const p = prices.find((x) => x.product_id === productId);
    if (!p) return;
    const cased = Number(p.bottles_per_case) > 0;
    setEdit({
      ...edit, add: '',
      rows: [...edit.rows, {
        key: `new-${Date.now()}`, productId: p.product_id, name: p.name, bpc: Number(p.bottles_per_case), qty: '1',
        isCharge: !!p.is_charge, unit: p.charge_unit ?? null,
        price: (Number(cased ? p.price_per_case_cents : p.price_per_bottle_cents) / 100).toFixed(2),
        perCase: Number(p.price_per_case_cents), perBottle: Number(p.price_per_bottle_cents),
        orderId: null, deliveredOn: null, reference: null,
      }],
    });
  };
  const setRow = (key: string, patch: Partial<EditRow>) =>
    setEdit({ ...edit, rows: edit.rows.map((r) => (r.key === key ? { ...r, ...patch } : r)) });

  const doCycleMove = () => act(async () => {
    const r = await api.post<{ invoiceNumber: string; cycle: string; orders: string[]; movedToCreditCents: number; periodTo: string; periodOver: boolean }>(
      `/api/invoices/${i.invoiceId}/move-to-cycle`, {});
    return `${r.invoiceNumber} is void. ${r.orders.join(', ')} now ${r.orders.length === 1 ? 'waits' : 'wait'} for their ${r.cycle.toLowerCase()} invoice`
      + (r.periodOver ? ', raised within the hour.' : `, raised once ${day(r.periodTo)} has passed.`)
      + (r.movedToCreditCents > 0 ? ` ${money(r.movedToCreditCents)} paid on it is on their account and goes on that invoice.` : '');
  }, 'Could not move it');
  const doVoid = () => act(async () => {
    const r = await api.post<{ invoiceNumber: string; movedToCreditCents: number; creditNotesVoided: string[] }>(
      `/api/invoices/${i.invoiceId}/void`, { reason: voidWhy.trim() });
    return `${r.invoiceNumber} is void.`
      + (r.movedToCreditCents ? ` ${money(r.movedToCreditCents)} paid on it is back on their account as credit.` : '')
      + (r.creditNotesVoided.length ? ` Credit note${r.creditNotesVoided.length === 1 ? '' : 's'} ${r.creditNotesVoided.join(', ')} voided with it.` : '');
  }, 'Could not void it');

  const reverse = () => act(async () => {
    await api.post(`/api/payments/${reversing!.id}/reverse`, { reason: reversing!.reason || undefined });
    return 'Payment reversed. The original stays visible beside its reversal.';
  }, 'Could not reverse');

  // ---- words for the header and the timeline ----
  const order = i.orders?.[0];
  const mode = order?.delivery_mode;
  const dueIn = daysUntil(i.due_date);
  const statusWords = i.status === 'Cancelled' ? 'Void' : i.is_credit_note ? 'Credit note'
    : i.status === 'Paid' ? 'Paid'
      : i.status === 'Cancelled' ? 'Void'
        : `${i.status === 'Overdue' ? 'Overdue' : i.status === 'Partial' ? 'Part paid' : 'Open'}${i.due_date ? ` · due ${day(i.due_date)}` : ''}`;
  const origin = i.delivery
    ? <>delivered {day(i.delivery.delivery_date)} on the {i.delivery.zone} round</>
    : mode === 'Pickup' ? <>collected {day(i.invoice_date)}</>
      : mode === 'Counter' ? <>counter sale {day(i.invoice_date)}</>
        : <>raised {day(i.invoice_date)}</>;
  // Where the deliveries went (7 Dec 2026). Several places: each line says which.
  const places = i.shipTo ?? [];
  const placeOfOrder = new Map<string, string>();
  if (places.length > 1) for (const p of places) for (const id of p.orderIds) placeOfOrder.set(id, placeTag(p));
  const addr = [
    i.customer?.address_line1 ?? i.customer?.delivery_address, i.customer?.address_line2,
    [i.customer?.city, i.customer?.parish].filter(Boolean).join(', ') || null,
  ].filter(Boolean) as string[];

  const onAccount = Number(i.onAccountCents ?? 0);
  const canApply = !i.is_credit_note && i.balanceCents > 0 && onAccount > 0 && i.status !== 'Cancelled';
  const applyCents = Math.min(onAccount, i.balanceCents);
  const unused = (i.creditUnused ?? []).reduce((a, c) => a + Number(c.unused_cents), 0);
  const canApplyCredit = !i.is_credit_note && i.balanceCents > 0 && unused > 0 && i.status !== 'Cancelled';
  const creditCents = Math.min(unused, i.balanceCents);

  type Step = { tone: 'done' | 'todo' | 'warn' | 'bad'; title: ReactNode; meta?: ReactNode; extra?: ReactNode };
  const steps: Step[] = [];
  steps.push({
    tone: 'done',
    title: i.delivery ? 'Raised when delivered' : mode === 'Pickup' ? 'Raised when collected'
      : mode === 'Counter' ? 'Raised at the counter' : 'Raised',
    meta: <>{day(i.created_at)}, {time(i.created_at)}
      {i.delivery && <> · {i.delivery.driver_user_name ?? i.delivery.driver_name ?? 'driver'}, {i.delivery.zone} round</>}</>,
  });
  for (const h of i.history ?? []) {
    if (h.action === 'create') continue;
    const d = h.details ?? {};
    // Credit applied / taken off: its own line below (applied) or its sentence.
    if (d.creditApplied) continue;
    if (d.creditUnapplied) {
      steps.push({ tone: 'done', title: String(d.summary ?? 'Credit taken back off'),
        meta: <>{day(h.ts)}, {time(h.ts)}{h.user_name ? ` · ${h.user_name}` : ''}</> });
      continue;
    }
    let title = '';
    if (d.emailedTo) title = `Emailed to ${String(d.emailedTo)}`;
    else if (d.lifecycle === 'Sent') title = 'Marked as sent';
    else if (d.voided) title = 'Voided';
    else if (d.approvedInline) title = `${String(d.discountPercent)}% discount given`;
    else if ('before' in d) title = 'Changed';
    else title = 'Updated';
    steps.push({
      tone: 'done', title,
      meta: <>{day(h.ts)}, {time(h.ts)}{h.user_name ? ` · ${h.user_name}` : ''}{d.reason ? ` · “${String(d.reason)}”` : ''}</>,
    });
  }
  if (i.status !== 'Cancelled' && !i.sent_date && !(i.history ?? []).some((h) => h.details?.emailedTo)) {
    steps.push({ tone: 'todo', title: 'Not emailed yet', meta: 'Use Email…, or it goes with their next statement' });
  }
  if (i.discount_status === 'Pending') {
    steps.push({ tone: 'warn', title: `${Number(i.discount_fixed_cents) > 0 ? money(Number(i.discount_fixed_cents)) : `${Number(i.discount_percent)}%`} discount waiting for a decision`, meta: 'The full amount is owed until it is approved' });
  }
  for (const c of i.creditNotes ?? []) {
    steps.push({
      tone: c.credit_status === 'Pending' ? 'warn' : c.credit_status === 'Rejected' ? 'bad' : 'done',
      title: <>Credit note {c.invoice_number} for {money(Math.abs(Number(c.grand_total_cents)))}</>,
      meta: <>{day(c.created_at)} · {c.credit_status === 'Pending' ? 'waiting for a decision' : c.credit_status.toLowerCase()}</>,
    });
  }
  for (const a of i.creditApplied ?? []) {
    steps.push({
      tone: 'done',
      title: <>Credit note {a.invoice_number} applied: {money(Number(a.amount_cents))}</>,
      meta: day(a.created_at),
      extra: isAdmin ? (
        <button type="button" className="as-link small" onClick={() => takeCreditOff(a.id)}>Take it off…</button>
      ) : null,
    });
  }
  for (const p of i.payments ?? []) {
    steps.push({
      tone: p.is_reversal ? 'bad' : 'done',
      title: p.is_reversal ? <>Payment of {money(Math.abs(Number(p.amount_cents)))} reversed</>
        : <>Paid {money(Number(p.amount_cents))} by {p.method.toLowerCase()}</>,
      meta: <>{day(p.payment_date)}{p.reference ? ` · ${p.reference}` : ''}{p.status !== 'Confirmed' ? ` · ${p.status}` : ''}</>,
      extra: isAdmin && !p.is_reversal && p.status === 'Confirmed' && !(i.payments ?? []).some((x) => x.reverses_payment_id === p.id) ? (
        reversing?.id === p.id ? (
          <div className="row" style={{ marginTop: 6 }}>
            <input placeholder="Why? (optional)" value={reversing.reason} style={{ flex: '1 1 140px' }}
                   onChange={(e) => setReversing({ id: p.id, reason: e.target.value })} />
            <button className="danger-soft" disabled={busy} onClick={reverse}>Reverse it</button>
            <button className="secondary" onClick={() => setReversing(null)}>Keep</button>
          </div>
        ) : (
          <button type="button" className="link-button bad-text" onClick={() => setReversing({ id: p.id, reason: '' })}>
            Reverse…
          </button>
        )
      ) : null,
    });
  }
  if (!i.is_credit_note && i.status !== 'Cancelled') {
    if (i.balanceCents <= 0) {
      steps.push({ tone: 'done', title: 'Paid in full' });
    } else {
      steps.push({
        tone: i.status === 'Overdue' ? 'bad' : 'todo',
        title: (i.payments ?? []).length || (i.creditApplied ?? []).length ? `${money(i.balanceCents)} still owed` : 'No payments against it',
        meta: dueIn === null ? undefined : dueIn > 1 ? `Due in ${dueIn} days` : dueIn === 1 ? 'Due tomorrow'
          : dueIn === 0 ? 'Due today' : `${-dueIn} ${dueIn === -1 ? 'day' : 'days'} late`,
      });
    }
  }

  // ---- the panels ----
  const panelBody = (() => {
    if (panel === 'pay') {
      return (
        <>
          <h2>Record a payment</h2>
          <div className="row">
            <div className="field"><label htmlFor="p-amt">Amount</label>
              <input id="p-amt" inputMode="decimal" style={{ width: 150 }} value={pay.amount}
                     onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></div>
            <div className="field"><label htmlFor="p-how">Method</label>
              <select id="p-how" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
                {payMethods(METHODS, takeCard, pay.method).map((m) => <option key={m}>{m}</option>)}
              </select></div>
            <div className="field"><label htmlFor="p-ref">Reference</label>
              <input id="p-ref" value={pay.reference} placeholder="bank ref, cheque no."
                     onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></div>
            <div className="field"><button disabled={busy || toCents(pay.amount) <= 0} onClick={recordPayment}>Record payment</button></div>
          </div>
          <label className="check">
            <input type="checkbox" checked={pay.receipt} onChange={(e) => setPay({ ...pay, receipt: e.target.checked })} />
            Email a receipt to {i.customer?.email || 'the customer (no address on file)'}
          </label>
          <p className="muted small">Anything above the {money(i.balanceCents)} owed stays on their account for the next invoice.</p>
        </>
      );
    }
    if (panel === 'discount') {
      return (
        <>
          <h2>Give a discount</h2>
          <div className="row">
            <div className="field"><label htmlFor="d-pct">Discount</label>
              <span className="money-toggle" role="group" aria-label="Discount as">
                {(['%', '$'] as const).map((k) => (
                  <button key={k} type="button" className={disc.as === k ? 'on' : ''}
                          onClick={() => setDisc({ ...disc, as: k, percent: '' })}>{k === '%' ? '%' : '$ amount'}</button>
                ))}
              </span>{' '}
              <input id="d-pct" type="number" min="0" max={disc.as === '%' ? 100 : undefined} step="0.01" style={{ width: 100 }}
                     value={disc.percent} onChange={(e) => setDisc({ ...disc, percent: e.target.value })} /></div>
            <div className="field" style={{ flex: '1 1 280px' }}><label htmlFor="d-why">Why (required)</label>
              <input id="d-why" style={{ width: '100%' }} value={disc.reason}
                     onChange={(e) => setDisc({ ...disc, reason: e.target.value })} /></div>
            <div className="field"><button className="approve-soft"
                    disabled={busy || !(Number(disc.percent) > 0) || !disc.reason.trim()} onClick={requestDiscount}>
              {isAdmin ? 'Give discount' : 'Ask for it'}</button></div>
          </div>
          {!isAdmin && <p className="muted small">It goes to Needs a decision; the balance stays as it is until approved.</p>}
        </>
      );
    }
    if (panel === 'credit') {
      return (
        <>
          <h2>Credit note</h2>
          <p className="muted small" style={{ marginTop: 0 }}>
            Takes money off what they owe, as its own document against {i.invoiceNumber}. Type the
            amount including GCT; the GCT part is worked out for you. For goods returned or damaged,{' '}
            <Link to={`/credit-notes?new=1&customer=${i.customerId}&invoice=${i.invoiceId}`}>credit by product instead</Link>.
          </p>
          <div className="row">
            <div className="field"><label htmlFor="c-amt">Amount</label>
              <input id="c-amt" inputMode="decimal" style={{ width: 140 }} value={credit.amount}
                     onChange={(e) => setCredit({ ...credit, amount: e.target.value })} /></div>
            <div className="field" style={{ flex: '1 1 280px' }}><label htmlFor="c-why">Why (required)</label>
              <input id="c-why" style={{ width: '100%' }} value={credit.reason}
                     onChange={(e) => setCredit({ ...credit, reason: e.target.value })} /></div>
            <div className="field"><button className="danger-soft"
                    disabled={busy || toCents(credit.amount) <= 0 || !credit.reason.trim()} onClick={raiseCredit}>
              Raise credit note</button></div>
          </div>
          <label className="check">
            <input type="checkbox" checked={credit.applyOpen} onChange={(e) => setCredit({ ...credit, applyOpen: e.target.checked })} />
            Apply any credit this invoice does not need to their other open invoices, oldest first
          </label>
        </>
      );
    }
    if (panel === 'edit') {
      const items = edit.rows.map((r) => [Math.max(0, Math.round(Number(r.qty) || 0)), Math.max(0, toCents(r.price))] as const);
      const sub = items.reduce((a, [q, p]) => a + q * p, 0);
      const off = edit.as === '$' ? Math.min(sub, toCents(edit.discount)) : Math.round(sub * (Number(edit.discount) || 0) / 100);
      const { gct, grandTotal: newTotal } = gctTotal(items, off, edit.gct);
      const toAdd = prices.filter((p) => !edit.rows.some((r) => r.productId === p.product_id));
      return (
        <>
          <h2>{openingOnly ? 'Change this QuickBooks balance' : 'Change this invoice'}</h2>
          <p className="muted small" style={{ marginTop: 0 }}>
            {openingOnly
              ? 'Brought across from QuickBooks as one amount. Change what is owed on it, its QuickBooks number or its dates; the change and your reason are kept in its history. If it is now below what has been paid, a credit note is raised for the difference.'
              : 'Recorded against your name, with the reason. This changes the bill only: stock and bottles stay as delivered. If the total drops below what is already paid, a credit note is raised for the difference.'}
          </p>
          <div className="row">
            <div className="field"><label htmlFor="e-date">Invoice date</label>
              <input id="e-date" type="date" value={edit.invoiceDate}
                     onChange={(e) => setEdit({ ...edit, invoiceDate: e.target.value })} /></div>
            <div className="field"><label htmlFor="e-due">Due date</label>
              <input id="e-due" type="date" value={edit.dueDate} min={edit.invoiceDate || undefined}
                     onChange={(e) => setEdit({ ...edit, dueDate: e.target.value })} /></div>
            {openingOnly && (
              <>
                <div className="field"><label htmlFor="e-amt">Amount owed on it</label>
                  <input id="e-amt" inputMode="decimal" style={{ width: 140 }} value={edit.amount}
                         onChange={(e) => setEdit({ ...edit, amount: e.target.value })} />
                  {toCents(edit.amount) !== Number(i.grandTotalCents) && <div className="muted small">was {money(Number(i.grandTotalCents))}</div>}</div>
                <div className="field"><label htmlFor="e-qb">QuickBooks invoice no.</label>
                  <input id="e-qb" style={{ width: 140 }} value={edit.qbRef}
                         onChange={(e) => setEdit({ ...edit, qbRef: e.target.value })} /></div>
              </>
            )}
          </div>
          {!openingOnly && (
            <>
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Product</th><th>Quantity</th><th>Price each</th><th className="num">Amount</th><th /></tr></thead>
                  <tbody>
                    {edit.rows.map((r) => (
                      <tr key={r.key}>
                        <td>{r.name}{r.deliveredOn && <div className="muted small">{day(r.deliveredOn)}{r.reference ? ` · ${r.reference}` : ''}</div>}
                          {r.origComp && (
                            <label className="check small" style={{ marginTop: 4 }}>
                              <input type="checkbox" checked={!!r.comp} aria-label={`${r.name} is complimentary`}
                                     onChange={(e) => setRow(r.key, e.target.checked
                                       ? { comp: r.origComp, price: '0.00' }
                                       : { comp: undefined, price: (compValue(r) / 100).toFixed(2) })} />
                              Complimentary{r.origComp.compKind === 'Allowance' ? ' (from their allowance)' : ''}
                            </label>
                          )}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <input type="number" min="0" step="1" style={{ width: 80 }} aria-label={`Quantity of ${r.name}`}
                                 value={r.qty} onChange={(e) => setRow(r.key, { qty: e.target.value })} />
                          <span className="muted small"> {r.isCharge ? unitWord({ is_charge: true, charge_unit: r.unit }, Number(r.qty)) : r.bpc > 0 ? 'cases' : 'bottles'}</span>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {r.comp ? (
                            <span className="muted small">no charge · worth {money(compValue(r))} per {r.bpc > 0 ? 'case' : 'bottle'}</span>
                          ) : (
                            <>
                              <input inputMode="decimal" style={{ width: 100 }} aria-label={`Price of ${r.name}`}
                                     value={r.price} onChange={(e) => setRow(r.key, { price: e.target.value })} />
                              <span className="muted small"> per {r.bpc > 0 ? 'case' : 'bottle'}</span>
                            </>
                          )}
                        </td>
                        <td className="num">{money(Math.max(0, Math.round(Number(r.qty) || 0)) * Math.max(0, toCents(r.price)))}</td>
                        <td>
                          <button type="button" className="link-button bad-text" aria-label={`Take ${r.name} off`}
                                  disabled={edit.rows.length <= 1}
                                  onClick={() => setEdit({ ...edit, rows: edit.rows.filter((x) => x.key !== r.key) })}>Remove</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(() => {
                const unticked = edit.rows.filter((r) => r.origComp && !r.comp);
                if (!unticked.length) return null;
                // A line names its order only on an invoice of several; otherwise it is the invoice's one order.
                const orderOf = (r: EditRow) => (r.orderId ? i.orders?.find((o) => o.id === r.orderId)
                  : i.orders?.length === 1 ? i.orders[0] : undefined)?.order_number;
                const orders = [...new Set(unticked.map(orderOf).filter(Boolean))];
                return (
                  <div className="notice warn small" style={{ marginTop: 8 }}>
                    {unticked.map((r) => r.name.replace(/^Alka Vida\s+/i, '')).join(', ')} will be charged at the price shown
                    {orders.length ? <>, and {orders.join(', ')} {orders.length === 1 ? 'is' : 'are'} corrected to match</> : ''}.
                    {' '}{unticked.length === 1 ? 'It comes' : 'They come'} off the Complimentary report
                    {unticked.some((r) => r.origComp?.compKind === 'Allowance') ? ' and no longer count against their allowance' : ''}.
                  </div>
                );
              })()}
              <div className="row" style={{ marginTop: 8, alignItems: 'flex-end' }}>
                <div className="field"><label htmlFor="e-add">Add a product</label>
                  <select id="e-add" value={edit.add} onChange={(e) => addRow(e.target.value)}>
                    <option value="">{toAdd.length ? 'Choose…' : prices.length ? 'All their products are on it' : 'Loading…'}</option>
                    {toAdd.map((p) => <option key={p.product_id} value={p.product_id}>{p.name}</option>)}
                  </select></div>
                <div className="muted small" style={{ paddingBottom: 10 }}>Added at their usual price; change it if needed. To take a product off, use Remove.</div>
              </div>
              <div className="row" style={{ marginTop: 6 }}>
                <div className="field"><label htmlFor="e-pct">Discount</label>
                  <span className="money-toggle" role="group" aria-label="Discount as">
                    {(['%', '$'] as const).map((k) => (
                      <button key={k} type="button" className={edit.as === k ? 'on' : ''}
                              onClick={() => setEdit({ ...edit, as: k, discount: '0' })}>{k === '%' ? '%' : '$ amount'}</button>
                    ))}
                  </span>{' '}
                  <input id="e-pct" type="number" min="0" max={edit.as === '%' ? 100 : undefined} step="0.01" style={{ width: 100 }}
                         value={edit.discount} onChange={(e) => setEdit({ ...edit, discount: e.target.value })} /></div>
                <label className="check">
                  <input type="checkbox" checked={edit.gct} onChange={(e) => setEdit({ ...edit, gct: e.target.checked })} />
                  Charge GCT
                </label>
                <div className="small" style={{ alignSelf: 'center' }}>
                  New total <strong>{money(newTotal)}</strong>
                  {newTotal !== i.grandTotalCents && <span className="muted"> (was {money(i.grandTotalCents)})</span>}
                </div>
              </div>
            </>
          )}
          <div className="row" style={{ marginTop: 6 }}>
            <div className="field" style={{ flex: '1 1 280px' }}><label htmlFor="e-why">Why (required)</label>
              <input id="e-why" style={{ width: '100%' }} value={edit.reason}
                     onChange={(e) => setEdit({ ...edit, reason: e.target.value })} /></div>
            <div className="field"><button disabled={busy || !edit.reason.trim() || !edit.invoiceDate
              || (!!edit.dueDate && edit.dueDate < edit.invoiceDate) || (openingOnly && toCents(edit.amount) <= 0)} onClick={saveEdit}>Save changes</button></div>
          </div>
        </>
      );
    }
    if (panel === 'cycle' && i.cycleMove?.ok) {
      const m = i.cycleMove;
      const word = m.cycle.toLowerCase();
      const paidOn = (i.payments ?? []).filter((p) => p.status === 'Confirmed').reduce((a, p) => a + Number(p.amount_cents), 0);
      return (
        <>
          <h2>Move {i.invoiceNumber} to their {word} invoice</h2>
          <ul className="small" style={{ marginTop: 0 }}>
            <li>{i.customer?.name ?? 'The customer'} is invoiced {word}. {i.invoiceNumber} is voided, and {m.orders.join(', ')} {m.orders.length === 1 ? 'goes' : 'go'} on their {word} invoice instead.</li>
            <li>{m.periodOver
              ? `That ${m.cycle === 'Weekly' ? 'week' : 'month'} is over, so its invoice is raised within the hour, dated ${day(m.periodTo)}.`
              : `Its invoice is raised once ${day(m.periodTo)} has passed, with the rest of that ${m.cycle === 'Weekly' ? 'week' : 'month'}.`}</li>
            {paidOn > 0 && <li>The {money(paidOn)} paid on it goes back on their account and is applied to that invoice.</li>}
            <li>Stock and bottles are not changed: the goods did go out.</li>
          </ul>
          <button disabled={busy} onClick={doCycleMove}>Move to {word} invoice</button>
        </>
      );
    }
    if (panel === 'void') {
      const paidOn = (i.payments ?? []).filter((p) => p.status === 'Confirmed').reduce((a, p) => a + Number(p.amount_cents), 0);
      const cns = (i.creditNotes ?? []).filter((c) => c.credit_status !== 'Rejected');
      return (
        <>
          <h2>Void {i.invoiceNumber}</h2>
          <ul className="small" style={{ marginTop: 0 }}>
            <li>It stays on file marked void, and stops counting toward what {i.customer?.name ?? 'the customer'} owes.</li>
            {paidOn > 0 && <li>The {money(paidOn)} paid on it goes back on their account as credit, to apply elsewhere or refund.</li>}
            {!i.is_credit_note && cns.length > 0 && <li>Credit note{cns.length === 1 ? '' : 's'} {cns.map((c) => c.invoice_number).join(', ')} against it {cns.length === 1 ? 'is' : 'are'} voided too.</li>}
            {!i.is_credit_note && <li>Stock and bottles are not changed. If the delivery itself never happened, use Undo on the order instead.</li>}
            <li>This cannot be undone.</li>
          </ul>
          <div className="row">
            <div className="field" style={{ flex: '1 1 280px' }}><label htmlFor="v-why">Why (required)</label>
              <input id="v-why" style={{ width: '100%' }} value={voidWhy} onChange={(e) => setVoidWhy(e.target.value)} /></div>
            <div className="field"><button className="danger" disabled={busy || !voidWhy.trim()} onClick={doVoid}>Void it</button></div>
          </div>
        </>
      );
    }
    return null;
  })();

  const closed = i.is_credit_note || i.status === 'Cancelled';
  const canVoid = isAdmin && i.status !== 'Cancelled';

  return (
    <>
      <Link to="/invoices" className="back-link">← Invoices</Link>
      <div className="panel-head record-head">
        <div>
          <div className="inv-title">
            <h1>{i.invoiceNumber}</h1>
            <span className={`chip ${statusTone(i.status)}`}>{statusWords}</span>
          </div>
          {(i.orders ?? []).length > 0 && (
            <div className="small" style={{ marginTop: -4, marginBottom: 4 }}>
              Order {(i.orders ?? []).map((o, n) => (
                <span key={o.id}>{n > 0 ? ', ' : ''}<Link to={`/orders?find=${o.order_number}`}>{o.order_number}</Link></span>
              ))}
              {(i.orders ?? []).some((o) => o.customer_po) && <> · their PO {(i.orders ?? []).map((o) => o.customer_po).filter(Boolean).join(', ')}</>}
            </div>
          )}
          <p className="subtitle" style={{ marginBottom: 0 }}>
            {i.customer ? <Link to={`/customers/${i.customer.id}?tab=transactions`}>{i.customer.name}</Link> : 'Customer'}
            {' · '}{origin}
          </p>
        </div>
        <div className="record-actions">
          <button className="secondary" disabled={busy} onClick={downloadPdf}>View PDF</button>
          <button className="secondary" disabled={busy} onClick={() => openSend({ kind: 'invoice', ids: [i.invoiceId] })}>Email…</button>
          {!closed && i.balanceCents > 0 && (
            <button disabled={busy} onClick={() => open('pay')}>Record a payment</button>
          )}
          {(!closed || canVoid) && (
            <span className="deskbar-menu">
              <button type="button" className="secondary" aria-haspopup="true" aria-expanded={moreOpen}
                      aria-label="More: change the invoice, discount, credit note, void"
                      onClick={(e) => { e.stopPropagation(); setMoreOpen(!moreOpen); }}>More ▾</button>
              {moreOpen && (
                <div className="deskbar-pop deskbar-pop-right" role="menu">
                  {!closed && isAdmin && <button role="menuitem" className="pop-item pop-button" onClick={() => open('edit')}>
                    {openingOnly ? 'Change the amount or dates' : 'Change dates, products or prices'}</button>}
                  {!closed && !openingOnly && <button role="menuitem" className="pop-item pop-button" onClick={() => open('discount')}>Give a discount</button>}
                  {!closed && <><div className="pop-rule" />
                    <button role="menuitem" className="pop-item pop-button pop-danger" onClick={() => open('credit')}>Credit note</button></>}
                  {isAdmin && i.cycleMove?.ok && <button role="menuitem" className="pop-item pop-button" onClick={() => open('cycle')}>
                    Move to their {i.cycleMove.cycle.toLowerCase()} invoice…</button>}
                  {canVoid && <button role="menuitem" className="pop-item pop-button pop-danger" onClick={() => open('void')}>
                    Void {i.is_credit_note ? 'this credit note' : 'this invoice'}…</button>}
                </div>
              )}
            </span>
          )}
        </div>
      </div>

      {error && <div className="notice error">{error}</div>}
      {msg && <div className="notice ok">{msg}</div>}
      {i.status === 'Cancelled' && (
        <div className="notice warn">
          <strong>Void.</strong> This {i.is_credit_note ? 'credit note' : 'invoice'} no longer counts toward what the customer owes.
          {i.notes && <div className="small" style={{ whiteSpace: 'pre-line', marginTop: 4 }}>{i.notes}</div>}
        </div>
      )}
      {i.discount_status === 'Pending' && (
        <div className="notice warn">
          A {Number(i.discount_fixed_cents) > 0 ? money(Number(i.discount_fixed_cents)) : `${Number(i.discount_percent)}%`} discount on this invoice is waiting in Needs a decision.
          Until it is approved the full amount is owed.
        </div>
      )}

      {panel && (
        <div className="panel action-panel">
          {panelBody}
          <button type="button" className="secondary panel-close" onClick={() => setPanel(null)}>Close</button>
        </div>
      )}

      <div className="inv-grid">
        <section className="panel paper" aria-label="The invoice as the customer sees it">
          <div className="paper-head">
            <Logo height={84} />
            <div className="paper-id">
              <div className="paper-kind">{i.is_credit_note ? 'Credit note' : 'Invoice'} {i.invoiceNumber}</div>
              1506 Investments Limited<br />{day(i.invoice_date)} {date(i.invoice_date).slice(0, 4)}
            </div>
          </div>
          <div className={places.length > 0 ? 'paper-parties with-ship' : 'paper-parties'}>
            <div>
              <div className="paper-label">Billed to</div>
              <strong>{i.customer?.name ?? '—'}</strong>
              {addr.map((a) => <div key={a}>{a}</div>)}
              {i.customer?.email && <div>{i.customer.email}</div>}
            </div>
            {places.length > 0 && (
              <div>
                <div className="paper-label">Delivered to</div>
                {places.length === 1 ? (
                  <>
                    {places[0].label && <strong>{places[0].label}</strong>}
                    <div>{places[0].address ?? (places[0].main ? 'Main address' : 'Address not on file')}</div>
                  </>
                ) : places.map((p) => <div key={placeLine(p)}>{placeLine(p)}</div>)}
              </div>
            )}
            <div>
              <div className="paper-label">Terms</div>
              {i.cycle ? `${i.cycle} invoice, ${i.customer?.payment_terms && /\d/.test(i.customer.payment_terms) ? i.customer.payment_terms : 'due on receipt'}`
                : (i.customer?.payment_terms ?? 'Not set')}
              {(!i.cycle || /\d/.test(i.customer?.payment_terms ?? '')) && i.due_date && <div>Due {day(i.due_date)} {date(i.due_date).slice(0, 4)}</div>}
              {i.period_from && i.period_to && (
                <div>Deliveries {day(i.period_from)} to {day(i.period_to)}</div>
              )}
            </div>
          </div>
          {i.orderGroups ? (
            <OrderLines grouped={i.orderGroups} lines={i.lines as never} dateText={day}
                        placeOf={(id) => placeOfOrder.get(id)} />
          ) : (
          <div className="table-scroll">
            <table className="paper-lines">
              <thead>
                <tr>
                  {(i.lines ?? []).some((l) => l.delivered_on) && <><th>Date</th><th>Order</th></>}
                  <th>{i.delivery ? 'Delivered' : 'Item'}</th><th>Quantity</th><th className="num">Unit price</th><th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {(i.lines ?? []).map((l) => (
                  <tr key={l.id}>
                    {(i.lines ?? []).some((x) => x.delivered_on) && (
                      <><td className="small">{l.delivered_on ? day(l.delivered_on) : ''}</td>
                        <td className="small">{l.reference ?? ''}</td></>
                    )}
                    <td>{l.product_name}
                      {l.order_id && placeOfOrder.get(l.order_id) && (
                        <div className="muted small">To: {placeOfOrder.get(l.order_id)}</div>
                      )}</td>
                    <td>{qtyText(l)}</td>
                    <td className="num">{l.complimentary
                      ? <span title={l.comp_reason ?? undefined}><span className="chip ok">Complimentary</span>
                          <div className="muted small">value {money(Number(Number(l.bottles_per_case) > 0 ? l.value_per_case_cents : l.value_per_bottle_cents) || 0)}</div></span>
                      : money(unitPrice(l))}</td>
                    <td className="num">{money(Number(l.line_total_cents))}</td>
                  </tr>
                ))}
                {i.is_opening_balance && (i.lines ?? []).length === 0 && (
                  <tr>
                    <td>Balance brought forward
                      <div className="muted small">{i.notes ?? 'Opening balance brought across from QuickBooks.'}</div></td>
                    <td />
                    <td />
                    <td className="num">{money(Number(i.subtotal_cents))}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          )}
          <div className="paper-totals">
            {i.orderGroups?.discountsOnOrders ? (
              // Discounts already taken off each order above, as on the PDF.
              <div className="total-line"><span>Subtotal<div className="muted small">after discounts of {money(Number(i.discount_amount_cents))}</div></span>
                <span>{money(Number(i.subtotal_cents) - Number(i.discount_amount_cents))}</span></div>
            ) : (
              <div className="total-line"><span>Subtotal</span><span>{money(Number(i.subtotal_cents))}</span></div>
            )}
            {Number(i.discount_amount_cents) > 0 && !i.orderGroups?.discountsOnOrders && (
              <div className="total-line"><span>Discount{Number(i.discount_fixed_cents) > 0 ? '' : ` ${Number(i.discount_percent)}%`}</span><span>−{money(Number(i.discount_amount_cents))}</span></div>
            )}
            {!i.is_opening_balance && (
              <div className="total-line"><span>{i.gct_exempt ? 'GCT (exempt)' : 'GCT 15%'}</span><span>{money(Number(i.gct_cents))}</span></div>
            )}
            <div className="total-line grand"><span>Total</span><span>{money(i.grandTotalCents)}</span></div>
            {i.status === 'Cancelled' && (
              <div className="total-line grand"><span>Void</span><span>nothing owed</span></div>
            )}
            {!i.is_credit_note && i.status !== 'Cancelled' && (
              <>
                {(() => {
                  // "Settled" is payments plus credit notes applied (4 Nov 2026): show which.
                  const credited = (i.creditApplied ?? []).reduce((a, c) => a + Number(c.amount_cents), 0);
                  const paid = i.amountPaidCents - credited;
                  return (<>
                    {(paid !== 0 || credited === 0) && <div className="total-line"><span>Paid</span><span>{money(paid)}</span></div>}
                    {credited > 0 && <div className="total-line"><span>Credit applied</span><span>{money(credited)}</span></div>}
                  </>);
                })()}
                <div className={`total-line grand${i.balanceCents > 0 ? ' due' : ''}`}>
                  <span>Balance due</span><span>{money(i.balanceCents)}</span>
                </div>
              </>
            )}
          </div>
          <div className="paper-foot">
            {i.delivery && (
              <>Bottles on this delivery: {i.delivery.bottles_delivered_full} full out,{' '}
                {i.delivery.bottles_empties_picked_up} empties back
                {i.delivery.bottles_lost_damaged ? `, ${i.delivery.bottles_lost_damaged} lost or damaged` : ''}.{' '}</>
            )}
            Thank you for choosing Alka Vida.
          </div>
        </section>

        <aside className="inv-side">
          {canApply && (
            <section className="panel on-account">
              <strong>{money(onAccount)} is on their account, not yet against an invoice.</strong>
              <div className="small" style={{ margin: '4px 0 10px' }}>
                Put {money(applyCents)} of it against this invoice
                {applyCents >= i.balanceCents ? ' to clear it' : ''}.
              </div>
              <button disabled={busy} onClick={() => applyHere(applyCents)}>Apply {money(applyCents)} here</button>
            </section>
          )}

          {canApplyCredit && (
            <section className="panel on-account">
              <strong>{money(unused)} of credit note credit is unused
                ({(i.creditUnused ?? []).map((c) => c.invoice_number).join(', ')}).</strong>
              <div className="small" style={{ margin: '4px 0 10px' }}>
                Apply {money(creditCents)} of it to this invoice{creditCents >= i.balanceCents ? ' to clear it' : ''}.
                Their balance does not change; the invoice stops showing as owed.
              </div>
              <button disabled={busy} onClick={() => applyCreditHere()}>Apply {money(creditCents)} credit here</button>
            </section>
          )}
          {i.is_credit_note && (i.appliedFrom ?? []).length > 0 && (
            <section className="panel">
              <h2 className="side-h">Applied to</h2>
              <ul className="small" style={{ listStyle: 'none', padding: 0, margin: '4px 0' }}>
                {(i.appliedFrom ?? []).map((a) => (
                  <li key={a.id}><Link to={`/invoices/${a.invoice_id}`}>{a.invoice_number}</Link>: {money(Number(a.amount_cents))}</li>
                ))}
              </ul>
              {i.balanceCents < 0 && <div className="muted small">{money(-i.balanceCents)} still unused.</div>}
            </section>
          )}

          <section className="panel">
            <h2 className="side-h">What has happened</h2>
            <ol className="timeline">
              {steps.map((s, n) => (
                <li key={n} className={`tl-${s.tone}`}>
                  <span className="tl-dot" aria-hidden="true" />
                  <div>
                    <div className="tl-title">{s.title}</div>
                    {s.meta && <div className="muted small">{s.meta}</div>}
                    {s.extra}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          {!closed && (
            <section className="panel">
              <h2 className="side-h">Something wrong with it?</h2>
              <p className="muted small" style={{ marginTop: 0 }}>
                {isAdmin
                  ? 'Changes are recorded against your name, with the reason.'
                  : 'Changes by office staff go to Needs a decision; the balance stays as it is until they are approved.'}
              </p>
              <div className="row" style={{ gap: 6 }}>
                {isAdmin && <button className="secondary" onClick={() => open('edit')}>{openingOnly ? 'Change the amount or dates' : 'Change the invoice'}</button>}
                {!openingOnly && <button className="secondary" onClick={() => open('discount')}>Give a discount</button>}
                <button className="danger-soft" onClick={() => open('credit')}>Credit note</button>
                {canVoid && <button className="danger-soft" onClick={() => open('void')}>Void…</button>}
              </div>
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
