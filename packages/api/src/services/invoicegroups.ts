/**
 * An invoice's lines gathered by the order they were delivered under
 * (Everton, 7 Dec 2026). Alka Lyfe's weekly invoice listed every product of
 * every order (22 lines) and customers found it confusing: an invoice that
 * covers two or more orders now shows one line per order, its products
 * underneath. Worked out here once, for the PDF and the invoice page alike,
 * so the two can never disagree.
 */

import type { Queryable } from '../db/index.ts';
import { num } from './core.ts';

/** One delivered order on an invoice that covers several. */
export interface OrderGroup {
  orderId: string | null;
  /** SO number: the order's own, else the line's reference. */
  orderNumber: string | null;
  /** yyyy-mm-dd it went out. An order delivered on two days is two groups. */
  date: string;
  /** 'Collected', 'Delivered', or '' for lines with no order. */
  how: string;
  customerPo: string | null;
  /** Its lines, products by name. */
  lines: Array<Record<string, unknown>>;
  lineIds: string[];
  /** The products added up, before any discount. */
  grossCents: number;
  /** Its own discount, when shown against it (see discountsOnOrders). */
  discountCents: number;
  /** What it comes to: gross less its discount when discounts are shown on the orders. */
  amountCents: number;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d ?? '').slice(0, 10));
const productName = (l: Record<string, unknown>) => String(l.product_name ?? '').trim();

/**
 * Lines gathered by order and day, in date then order-number order. Lines
 * with no order of their own (a jug sale added to the week, say) each stand
 * alone. Within an order, products by name: invoice lines have no order of
 * their own, and after an invoice is changed they came back jumbled.
 */
export function byOrderGroups(lines: Array<Record<string, unknown>>, fallbackDate: string): Array<{
  orderId: string | null; reference: string | null; date: string; lines: Array<Record<string, unknown>>;
}> {
  const groups = new Map<string, { orderId: string | null; reference: string | null; date: string; lines: Array<Record<string, unknown>> }>();
  lines.forEach((l, i) => {
    const date = iso(l.delivered_on ?? fallbackDate);
    const orderId = l.order_id ? String(l.order_id) : null;
    const reference = l.reference ? String(l.reference) : null;
    const key = orderId || reference ? `${orderId ?? reference}|${date}` : `line-${i}`;
    const g = groups.get(key);
    if (g) g.lines.push(l);
    else groups.set(key, { orderId, reference, date, lines: [l] });
  });
  for (const g of groups.values()) g.lines.sort((x, y) => productName(x).localeCompare(productName(y)));
  return [...groups.values()].sort((a, b) =>
    a.date.localeCompare(b.date) || String(a.reference ?? '~').localeCompare(String(b.reference ?? '~')));
}

/**
 * The invoice laid out by order, or null when it should stay product by
 * product: a credit note, a QuickBooks balance, or one order only.
 *
 * Each order's own discount is worked out the way the weekly invoice does
 * (cycles.ts). When those add up to the invoice's discount they are shown
 * against their orders, and each order's amount is after its discount, so
 * the order lines add up to the subtotal; otherwise (a discount changed by
 * hand) amounts are before discount and the invoice's Discount line stays.
 */
export async function invoiceOrderGroups(
  t: Queryable,
  inv: {
    lines: Array<Record<string, unknown>>; invoiceDate: string; discountCents: number;
    isCreditNote: boolean; isOpeningBalance: boolean;
  },
): Promise<{ groups: OrderGroup[]; discountsOnOrders: boolean } | null> {
  if (inv.isCreditNote || (inv.isOpeningBalance && inv.lines.length === 0)) return null;
  const raw = byOrderGroups(inv.lines, inv.invoiceDate);
  // An invoice of one order names no order on its lines: it stays product
  // by product, not one "order" per product (fixed 9 Dec 2026).
  if (raw.length < 2 || !raw.some((g) => g.orderId || g.reference)) return null;

  const ids = [...new Set(raw.map((g) => g.orderId).filter(Boolean))] as string[];
  const orders = ids.length === 0 ? [] : await t.query<{
    id: string; order_number: string; delivery_mode: string | null; customer_po: string | null;
    discount_percent: number | string | null; discount_fixed_cents: number | string | null;
  }>(
    `SELECT id, order_number, delivery_mode, customer_po, discount_percent, discount_fixed_cents
       FROM customer_orders WHERE id = ANY($1::uuid[])`, [ids]);
  const orderOf = new Map(orders.map((r) => [r.id, r]));

  const groups: OrderGroup[] = raw.map((g) => {
    const ord = g.orderId ? orderOf.get(g.orderId) : undefined;
    const gross = g.lines.reduce((s, l) => s + num(l.line_total_cents as number), 0);
    let discount = 0;
    if (ord) {
      const fixed = num(ord.discount_fixed_cents as number);
      const pct = Number(ord.discount_percent ?? 0);
      discount = fixed > 0 ? Math.min(fixed, gross) : Math.round(gross * (pct / 100));
    }
    return {
      orderId: g.orderId,
      orderNumber: ord?.order_number ?? g.reference,
      date: g.date,
      how: ord?.delivery_mode === 'Pickup' ? 'Collected' : ord ? 'Delivered' : '',
      customerPo: ord?.customer_po ?? null,
      lines: g.lines,
      lineIds: g.lines.map((l) => String(l.id ?? '')).filter(Boolean),
      grossCents: gross,
      discountCents: discount,
      amountCents: gross,
    };
  });
  const sum = groups.reduce((s, g) => s + g.discountCents, 0);
  const discountsOnOrders = inv.discountCents > 0 && sum === inv.discountCents;
  for (const g of groups) {
    if (discountsOnOrders) g.amountCents = g.grossCents - g.discountCents;
    else g.discountCents = 0;
  }
  return { groups, discountsOnOrders };
}
