/**
 * Weekly and monthly invoicing (Everton's revisions, 30 Sep 2026, point 15).
 *
 * Some customers want ONE invoice a week or a month listing every delivery,
 * not an invoice at each one. For them (customers.invoice_cycle = Weekly or
 * Monthly) a delivery or collection raises no invoice: the goods are recorded
 * as delivered - the order's lines and the stop's lines say exactly what went
 * - and the delivery waits "on the account".
 *
 * When the week (Monday to Sunday) or the calendar month has closed, one real
 * invoice is raised for everything delivered in it, each line carrying the
 * date and order it came from. It is dated the last day of the week or month
 * (27 Oct 2026). It falls due by the customer's payment terms counted from
 * the invoice date (3 Nov 2026: Net 30 on October's invoice = due 30 Nov);
 * with no terms, or "Due on receipt", it is due the day it is raised, never
 * before. Money the driver collected in the
 * meantime is already on the account as an unattached payment, and is
 * applied to the new invoice straight away.
 *
 * Idempotent like the standing-order generator: a delivery is picked up only
 * while its stop has no invoice (or, for a collection, while the order has no
 * invoice), and raising sets that link in the same transaction.
 */

import { COMP_COLUMNS, COMP_JOINS, compFields } from './complimentary.ts';
import type { Db, Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { audit, businessToday, num, requireRole, termsDays } from './core.ts';
import { RuleViolation, cyclePeriod, computeLineTotal } from '@alka/shared';
import { createInvoice, voidInvoiceIn, type InvoiceLineInput } from './invoices.ts';
import type { Cents } from '@alka/shared';
import { applyToInvoice } from './payments.ts';

export interface PendingDelivery {
  customerId: string;
  customerName: string;
  cycle: 'PerDelivery' | 'Weekly' | 'Monthly';
  kind: 'Delivery' | 'Collection';
  stopId: string | null;
  orderId: string;
  orderNumber: string;
  date: string;
  discountPercent: number;
  discountFixedCents: number;
  /** The order's discount is still waiting for an administrator (19 Nov 2026). */
  discountPending: boolean;
  /** Complimentary water on it is waiting for an administrator (24 Nov 2026). */
  compPending: boolean;
  gctExempt: boolean;
  lines: Array<InvoiceLineInput & { productName: string; lineTotal: number; bottlesPerCase: number }>;
  subtotalCents: number;
  /**
   * Statements by location (7 Dec 2026): where it went ('main' or the extra
   * address's id; a collection counts as the main address), and whether the
   * account is kept by location, so its period invoice is one per location.
   */
  placeKey: string;
  byLocation: boolean;
}

/** Everything delivered or collected and not yet on an invoice. */
export async function pendingDeliveries(
  t: Queryable, customerId?: string | null,
): Promise<PendingDelivery[]> {
  const stops = await t.query<Record<string, unknown>>(
    `SELECT s.id AS stop_id, s.customer_id, c.name AS customer_name, c.invoice_cycle,
            c.statements_by_location, CASE WHEN o.delivery_mode = 'Delivery' THEN o.address_id END AS address_id,
            o.id AS order_id, o.order_number, ds.delivery_date::text AS date,
            o.discount_percent, o.discount_fixed_cents, o.gct_exempt, o.discount_status,
            EXISTS (SELECT 1 FROM order_line_items x WHERE x.order_id = o.id AND x.comp_pending) AS comp_pending
     FROM delivery_stops s
     JOIN delivery_sheets ds ON ds.id = s.delivery_sheet_id
     JOIN customers c ON c.id = s.customer_id
     JOIN customer_orders o ON o.id = s.order_id
     WHERE s.stop_outcome = 'Delivered' AND s.invoice_id IS NULL
       AND ($1::uuid IS NULL OR s.customer_id = $1::uuid)
     ORDER BY ds.delivery_date, o.order_number`,
    [customerId ?? null],
  );
  const pickups = await t.query<Record<string, unknown>>(
    `SELECT NULL AS stop_id, o.customer_id, c.name AS customer_name, c.invoice_cycle,
            c.statements_by_location, CASE WHEN o.delivery_mode = 'Delivery' THEN o.address_id END AS address_id,
            o.id AS order_id, o.order_number,
            COALESCE(o.fulfilled_on, o.requested_delivery_date, o.order_date)::text AS date,
            o.discount_percent, o.discount_fixed_cents, o.gct_exempt, o.discount_status,
            EXISTS (SELECT 1 FROM order_line_items x WHERE x.order_id = o.id AND x.comp_pending) AS comp_pending
     FROM customer_orders o
     JOIN customers c ON c.id = o.customer_id
     -- A delivery recorded after the day (no round, 23 Oct 2026) waits like a collection.
     WHERE (o.delivery_mode = 'Pickup' OR o.recorded_late) AND o.status IN ('Delivered','Partially Delivered')
       AND NOT EXISTS (SELECT 1 FROM invoice_orders io WHERE io.order_id = o.id)
       AND ($1::uuid IS NULL OR o.customer_id = $1::uuid)
     ORDER BY 9, o.order_number`,
    [customerId ?? null],
  );

  const out: PendingDelivery[] = [];
  for (const r of [...stops, ...pickups]) {
    const lines = r.stop_id
      ? await t.query<Record<string, unknown>>(
          `SELECT sl.product_id, p.name, p.bottles_per_case, sl.cases, sl.loose_bottles,
                  oli.price_per_case_cents, oli.price_per_bottle_cents, ${COMP_COLUMNS}
           FROM delivery_stop_lines sl
           JOIN order_line_items oli ON oli.id = sl.order_line_id
           ${COMP_JOINS}
           JOIN products p ON p.id = sl.product_id
           WHERE sl.stop_id = $1 AND sl.total_bottles > 0
           ORDER BY p.name`, [r.stop_id],
        )
      : await t.query<Record<string, unknown>>(
          `SELECT oli.product_id, p.name, p.bottles_per_case,
                  oli.delivered_cases AS cases, oli.delivered_loose AS loose_bottles,
                  oli.price_per_case_cents, oli.price_per_bottle_cents, ${COMP_COLUMNS}
           FROM order_line_items oli ${COMP_JOINS} JOIN products p ON p.id = oli.product_id
           WHERE oli.order_id = $1 AND oli.delivered_total > 0
           ORDER BY p.name`, [r.order_id],
        );
    if (lines.length === 0) continue;
    const priced = lines.map((l) => {
      const bpc = num(l.bottles_per_case);
      const cases = num(l.cases);
      const loose = num(l.loose_bottles);
      const ppc = num(l.price_per_case_cents);
      const ppb = num(l.price_per_bottle_cents);
      return {
        productId: l.product_id as string,
        productName: l.name as string,
        bottlesPerCase: bpc,
        cases, looseBottles: loose,
        pricePerCaseCents: ppc, pricePerBottleCents: ppb,
        lineTotal: computeLineTotal({
          bottlesPerCase: bpc, cases, looseBottles: loose, pricePerCase: ppc, pricePerBottle: ppb,
        }),
        deliveredOn: r.date as string,
        orderId: r.order_id as string,
        reference: r.order_number as string,
        ...compFields(l as never),
      };
    });
    out.push({
      customerId: r.customer_id as string,
      customerName: r.customer_name as string,
      cycle: r.invoice_cycle as PendingDelivery['cycle'],
      kind: r.stop_id ? 'Delivery' : 'Collection',
      stopId: (r.stop_id as string) ?? null,
      orderId: r.order_id as string,
      orderNumber: r.order_number as string,
      date: r.date as string,
      discountPercent: num(r.discount_percent),
      discountFixedCents: num(r.discount_fixed_cents),
      discountPending: r.discount_status === 'Pending',
      compPending: !!r.comp_pending,
      gctExempt: !!r.gct_exempt,
      lines: priced,
      subtotalCents: priced.reduce((a, l) => a + l.lineTotal, 0),
      placeKey: (r.address_id as string | null) ?? 'main',
      byLocation: !!r.statements_by_location,
    });
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || a.orderNumber.localeCompare(b.orderNumber));
  return out;
}

export interface RaisedCycleInvoice {
  invoiceId: string;
  invoiceNumber: string;
  customerId: string;
  customerName: string;
  periodFrom: string;
  periodTo: string;
  deliveries: number;
  totalCents: number;
  appliedFromAccountCents: number;
}

/**
 * Raise the invoices that are due.
 *
 *   mode 'closed' (the automatic run): for Weekly/Monthly customers, one
 *     invoice per week/month that has finished. A delivery in the current,
 *     still-open period waits.
 *   mode 'now' (the office's "Invoice now" on one customer): everything
 *     waiting, on one invoice, whatever the period.
 *
 * A delivery that is waiting for a customer who has since gone back to
 * per-delivery invoicing is swept up by 'closed' too, so nothing is stranded.
 */
export async function raiseCycleInvoices(
  db: Db,
  actor: Actor,
  opts: {
    today?: string; customerId?: string | null; mode?: 'closed' | 'now';
    /** 'now' on ONE delivered order only (3 Nov 2026), not all that is waiting. */
    orderId?: string | null;
  } = {},
): Promise<RaisedCycleInvoice[]> {
  requireRole(actor, 'admin', 'user');
  const today = opts.today ?? await businessToday(db);
  const mode = opts.mode ?? 'closed';

  const pending = (await pendingDeliveries(db, opts.customerId ?? null))
    .filter((p) => !opts.orderId || p.orderId === opts.orderId);
  // Group: customer -> period key -> deliveries.
  const groups = new Map<string, { from: string; to: string; items: PendingDelivery[]; cycle: string | null }>();
  for (const p of pending) {
    // Complimentary water waiting for an administrator: it waits too.
    if (p.compPending) continue;
    let from: string; let to: string; let cycle: string | null;
    if (mode === 'now' || p.cycle === 'PerDelivery') {
      from = p.date; to = today; cycle = p.cycle === 'PerDelivery' ? null : p.cycle;
      // Kept by location: never one invoice across two locations (7 Dec 2026).
      const key = `${p.customerId}|all|${p.byLocation ? p.placeKey : ''}`;
      const g = groups.get(key);
      if (g) {
        g.items.push(p);
        if (p.date < g.from) g.from = p.date;
      } else groups.set(key, { from, to, items: [p], cycle });
      continue;
    }
    const period = cyclePeriod(p.date, p.cycle);
    if (period.to >= today) continue; // the week or month is still running
    ({ from, to } = period);
    cycle = p.cycle;
    const key = `${p.customerId}|${from}|${p.byLocation ? p.placeKey : ''}`;
    const g = groups.get(key);
    if (g) g.items.push(p); else groups.set(key, { from, to, items: [p], cycle });
  }

  const raised: RaisedCycleInvoice[] = [];
  for (const g of groups.values()) {
    const first = g.items[0];
    const made = await db.tx(async (t) => {
      // Re-check inside the transaction: another run may have got here first.
      const still = await pendingDeliveries(t, first.customerId);
      const ids = new Set(still.map((x) => `${x.stopId ?? ''}|${x.orderId}`));
      const items = g.items.filter((x) => ids.has(`${x.stopId ?? ''}|${x.orderId}`));
      if (items.length === 0) return null;

      // Each order's own discount, on what was actually delivered of it,
      // carried as one fixed amount on the invoice.
      let discount = 0;
      for (const it of items) {
        discount += it.discountFixedCents > 0
          ? Math.min(it.discountFixedCents, it.subtotalCents)
          : Math.round(it.subtotalCents * (it.discountPercent / 100));
      }
      const cust = await t.one<{ gct_exempt: boolean; payment_terms: string | null }>(
        `SELECT gct_exempt, payment_terms FROM customers WHERE id = $1`, [first.customerId],
      );
      const gctExempt = cust.gct_exempt || items.every((it) => it.gctExempt);

      // "Invoice now" covers up to today - or later, if a delivery went out
      // ahead of the day it was booked for.
      const latest = items.reduce((m, it) => (it.date > m ? it.date : m), today);
      const periodTo = mode === 'now' || g.cycle === null ? latest : g.to;
      const invoiceDate = mode === 'closed' && g.cycle !== null ? g.to : today;
      // Due by their terms from the invoice date, but never before the day it
      // is raised, so it is not overdue the moment it exists.
      const byTerms = addDays(invoiceDate, termsDays(cust.payment_terms));
      const dueDate = byTerms > today ? byTerms : today;
      const invoice = await createInvoice(t, actor, {
        customerId: first.customerId,
        orderIds: [...new Set(items.map((it) => it.orderId))],
        lines: items.flatMap((it) => it.lines),
        discountFixedCents: discount,
        // Any order's discount still waiting for an administrator: the whole
        // discount waits, and counts once every one is decided (19 Nov 2026).
        discountStatus: items.some((it) => it.discountPending
          && (it.discountPercent > 0 || it.discountFixedCents > 0)) ? 'Pending' : 'Approved',
        gctExempt,
        // A closed week or month is dated its LAST day (Everton, 27 Oct 2026),
        // so October's deliveries are October's sales even though the invoice
        // is raised on 1 November. "Invoice now" is dated the day it is raised.
        invoiceDate,
        dueDate,
        cycle: (g.cycle as 'Weekly' | 'Monthly' | null) ?? null,
        periodFrom: g.from,
        periodTo,
        notes: `${items.length} ${items.length === 1 ? 'delivery' : 'deliveries'}, `
          + `${g.from} to ${periodTo}`,
      });
      for (const it of items) {
        if (it.stopId) {
          await t.query(`UPDATE delivery_stops SET invoice_id = $2 WHERE id = $1 AND invoice_id IS NULL`,
            [it.stopId, invoice.id]);
        }
      }
      await audit(t, actor, 'create', 'Invoice', invoice.id, invoice.invoiceNumber, {
        cycleInvoice: true, periodFrom: g.from, periodTo, deliveries: items.length,
      });
      return { invoice, items, periodTo };
    });
    if (!made) continue;

    // Money already on their account (driver cash, a transfer that arrived
    // first) goes against the new invoice at once. After the invoice has
    // committed, so it is never nested inside another transaction.
    let applied = 0;
    try {
      const r = await applyToInvoice(db, actor, { invoiceId: made.invoice.id });
      applied = r.appliedCents;
    } catch { /* nothing on account - normal */ }

    raised.push({
      invoiceId: made.invoice.id,
      invoiceNumber: made.invoice.invoiceNumber,
      customerId: first.customerId,
      customerName: first.customerName,
      periodFrom: g.from,
      periodTo: made.periodTo,
      deliveries: made.items.length,
      totalCents: made.invoice.grandTotalCents,
      appliedFromAccountCents: applied,
    });
  }
  return raised;
}

function addDays(day: string, n: number): string {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** For the Invoices screen: who has deliveries waiting, and how much. */
export async function waitingSummary(db: Db) {
  const pending = await pendingDeliveries(db);
  const today = await businessToday(db);
  const by = new Map<string, {
    customerId: string; customerName: string; cycle: string;
    deliveries: number; subtotalCents: number; firstDate: string; lastDate: string;
    readyNow: boolean;
  }>();
  for (const p of pending) {
    const period = p.cycle === 'PerDelivery' ? null : cyclePeriod(p.date, p.cycle);
    const ready = !period || period.to < today;
    const cur = by.get(p.customerId);
    if (cur) {
      cur.deliveries += 1;
      cur.subtotalCents += p.subtotalCents;
      if (p.date < cur.firstDate) cur.firstDate = p.date;
      if (p.date > cur.lastDate) cur.lastDate = p.date;
      cur.readyNow = cur.readyNow || ready;
    } else {
      by.set(p.customerId, {
        customerId: p.customerId, customerName: p.customerName, cycle: p.cycle,
        deliveries: 1, subtotalCents: p.subtotalCents, firstDate: p.date, lastDate: p.date,
        readyNow: ready,
      });
    }
  }
  return [...by.values()].sort((a, b) => a.customerName.localeCompare(b.customerName));
}

/** Guard for the route: "Invoice now" needs something to invoice. */
export async function invoiceCustomerNow(db: Db, actor: Actor, customerId: string) {
  const r = await raiseCycleInvoices(db, actor, { customerId, mode: 'now' });
  if (r.length === 0) throw new RuleViolation('nothing is waiting to be invoiced for this customer');
  return r[0];
}

/**
 * "Invoice now" on one delivered order (3 Nov 2026): a weekly / monthly
 * customer's order is billed today on its own invoice, by their terms,
 * instead of waiting for the period to close. The rest still waits.
 */
export async function invoiceOrderNow(db: Db, actor: Actor, orderId: string) {
  const o = await db.maybeOne<{ customer_id: string; order_number: string }>(
    `SELECT customer_id, order_number FROM customer_orders WHERE id = $1`, [orderId],
  );
  if (!o) throw new RuleViolation('that order no longer exists');
  const r = await raiseCycleInvoices(db, actor, { customerId: o.customer_id, orderId, mode: 'now' });
  if (r.length === 0) {
    throw new RuleViolation(`${o.order_number} has nothing delivered that is waiting to be invoiced`);
  }
  return r[0];
}

/* ------------------------------------------------------------------ */
/* Back onto the weekly / monthly invoice (2 Dec 2026)                 */
/* ------------------------------------------------------------------ */

/*
 * Everton, 2 Dec 2026: Alka Lyfe Distribution is billed weekly, but its
 * orders were taken as counter sales, which raised an invoice every day.
 * An administrator can now take such an invoice back: it is voided (money
 * paid on it goes back on the account, as any void), its orders become
 * collections waiting for the invoice of their week or month, and the
 * hourly run raises that invoice once the period has closed - straight
 * away for a period already over. Goods, stock and bottles are untouched:
 * they did go out.
 */

export type CycleMoveCheck =
  | { ok: true; cycle: 'Weekly' | 'Monthly'; orders: string[]; periodTo: string; periodOver: boolean }
  | { ok: false; why: string };

export async function cycleMoveCheck(t: Queryable, invoiceId: string): Promise<CycleMoveCheck> {
  const inv = await t.maybeOne<{
    invoice_number: string; lifecycle: string; is_credit_note: boolean; is_opening_balance: boolean;
    grand_total_cents: string; invoice_cycle: string | null; customer_name: string;
  }>(
    `SELECT i.invoice_number, i.lifecycle, i.is_credit_note, i.is_opening_balance,
            i.grand_total_cents::text, c.invoice_cycle, c.name AS customer_name
     FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.id = $1`, [invoiceId]);
  if (!inv) return { ok: false, why: 'that invoice no longer exists' };
  if (inv.lifecycle === 'Cancelled') return { ok: false, why: `${inv.invoice_number} is void` };
  if (inv.is_credit_note || inv.is_opening_balance) {
    return { ok: false, why: 'only an invoice for goods that went out can be moved' };
  }
  const cycle = inv.invoice_cycle;
  if (cycle !== 'Weekly' && cycle !== 'Monthly') {
    return { ok: false, why: `${inv.customer_name} is invoiced at each delivery, not weekly or monthly` };
  }
  if (await t.maybeOne(`SELECT 1 FROM delivery_stops WHERE invoice_id = $1 LIMIT 1`, [invoiceId])) {
    return { ok: false, why: 'it was raised by a delivery on a round; only counter sales and collections can be moved' };
  }
  if (await t.maybeOne(
    `SELECT 1 FROM invoices WHERE linked_invoice_id = $1 AND is_credit_note AND lifecycle <> 'Cancelled'
     UNION ALL SELECT 1 FROM credit_applications WHERE invoice_id = $1`, [invoiceId])) {
    return { ok: false, why: 'a credit note is against it; sort that out first' };
  }
  const orders = await t.query<{
    id: string; order_number: string; delivery_mode: string; recorded_late: boolean; status: string;
    grand_total_cents: string; other_invoice: boolean; date: string;
  }>(
    `SELECT o.id, o.order_number, o.delivery_mode, COALESCE(o.recorded_late, false) AS recorded_late, o.status,
            o.grand_total_cents::text,
            COALESCE(o.fulfilled_on, o.requested_delivery_date, o.order_date)::text AS date,
            EXISTS (SELECT 1 FROM invoice_orders x JOIN invoices xi ON xi.id = x.invoice_id
                    WHERE x.order_id = o.id AND x.invoice_id <> $1 AND xi.lifecycle <> 'Cancelled') AS other_invoice
     FROM invoice_orders io JOIN customer_orders o ON o.id = io.order_id
     WHERE io.invoice_id = $1 ORDER BY o.order_number`, [invoiceId]);
  if (orders.length === 0) return { ok: false, why: 'no order is linked to it' };
  for (const o of orders) {
    const kind = o.delivery_mode === 'Counter' || o.delivery_mode === 'Pickup' || o.recorded_late;
    if (!kind) return { ok: false, why: `${o.order_number} went out on a round` };
    if (o.status !== 'Delivered') return { ok: false, why: `${o.order_number} is ${o.status.toLowerCase()}` };
    if (o.other_invoice) return { ok: false, why: `${o.order_number} is also on another invoice` };
  }
  const ordersTotal = orders.reduce((n, o) => n + Number(o.grand_total_cents), 0);
  if (ordersTotal !== Number(inv.grand_total_cents)) {
    return { ok: false, why: `${inv.invoice_number} was changed after it was raised, so its total no longer matches the order; correct it by hand` };
  }
  const latest = orders.reduce((m, o) => (o.date > m ? o.date : m), orders[0].date);
  const periodTo = cyclePeriod(latest, cycle).to;
  return {
    ok: true, cycle, orders: orders.map((o) => o.order_number),
    periodTo, periodOver: periodTo < businessToday(),
  };
}

export async function moveInvoiceToCycle(
  db: Db, actor: Actor, invoiceId: string, input: { reason?: string | null } = {},
): Promise<{
  invoiceNumber: string; cycle: string; orders: string[]; movedToCreditCents: Cents;
  periodTo: string; periodOver: boolean;
}> {
  requireRole(actor, 'admin');
  return db.tx(async (t) => {
    await t.query(`SELECT 1 FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
    const check = await cycleMoveCheck(t, invoiceId);
    if (!check.ok) throw new RuleViolation(check.why);
    const word = check.cycle.toLowerCase();
    const extra = String(input.reason ?? '').trim();
    const reason = `moved to their ${word} invoice (${check.orders.join(', ')})${extra ? `: ${extra}` : ''}`;
    const v = await voidInvoiceIn(t, actor, invoiceId, reason);
    const ids = (await t.query<{ order_id: string }>(
      `DELETE FROM invoice_orders WHERE invoice_id = $1 RETURNING order_id`, [invoiceId])).map((r) => r.order_id);
    const moved = await t.query<{ id: string; order_number: string; delivery_mode: string }>(
      `SELECT id, order_number, delivery_mode FROM customer_orders WHERE id = ANY($1::uuid[])`, [ids]);
    await t.query(
      `UPDATE customer_orders SET delivery_mode = 'Pickup'
       WHERE id = ANY($1::uuid[]) AND delivery_mode = 'Counter'`, [ids]);
    for (const o of moved) {
      await audit(t, actor, 'update', 'CustomerOrder', o.id, o.order_number, {
        movedToCycleInvoice: check.cycle, fromInvoice: v.invoiceNumber,
        ...(o.delivery_mode === 'Counter' ? { before: { deliveryMode: 'Counter' }, after: { deliveryMode: 'Pickup' } } : {}),
      });
    }
    return {
      invoiceNumber: v.invoiceNumber, cycle: check.cycle, orders: check.orders,
      movedToCreditCents: v.movedToCreditCents, periodTo: check.periodTo, periodOver: check.periodOver,
    };
  });
}
