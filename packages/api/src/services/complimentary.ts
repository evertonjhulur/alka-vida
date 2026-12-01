/**
 * Complimentary water (Everton, 24 Nov 2026).
 *
 *  - An ALLOWANCE on a customer's account, set by an administrator: so many
 *    cases/bottles of one product, or so much J$ value, per calendar week
 *    (Mon-Sun) or calendar month. Unused allowance lapses. Order lines within
 *    it are complimentary automatically; anything over it is charged at the
 *    customer's price, and whoever enters the order is told.
 *  - A ONE-OFF: a line ticked Complimentary beyond any allowance, or a
 *    Giveaway (every line). It needs a reason. From office staff it is held
 *    under Needs a decision before it goes out; at the plant counter (or
 *    recorded after the day) it has already gone, so it is reviewed after
 *    the fact. An administrator's own is approved at once.
 *  - A complimentary line is NOT a sale: it is priced at nothing. What it
 *    would have cost the customer (their price before GCT) is kept beside it
 *    for the Complimentary report.
 */

import type { Db, Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { audit, businessToday, num, requireRole } from './core.ts';
import type { Cents } from '@alka/shared';
import { RuleViolation, addDays, computeLineTotal, computeTotals, totalBottles } from '@alka/shared';
import type { ResolvedLine } from './orders.ts';

export type AllowanceBasis = 'Units' | 'Value';
export type AllowancePeriod = 'Week' | 'Month';

/** Reasons offered for a Giveaway (24 Nov 2026). */
export const GIVEAWAY_REASONS = ['Samples & promotion', 'Event/sponsorship', 'Donation', 'Goodwill'] as const;

/** A resolved order line after complimentary water is worked out. */
export interface CompLine extends ResolvedLine {
  complimentary: boolean;
  compPending: boolean;
  compKind: 'Allowance' | 'OneOff' | null;
  allowanceId: string | null;
  valuePerCaseCents: Cents | null;
  valuePerBottleCents: Cents | null;
}

/**
 * The complimentary columns of an order line, for a query that joins
 * order_line_items AS oli, customer_orders AS co and (LEFT) complimentary_allowances
 * AS ca - see COMP_JOINS. Turned into invoice-line fields by compFields.
 */
export const COMP_COLUMNS = `oli.complimentary, oli.comp_kind, oli.value_per_case_cents, oli.value_per_bottle_cents,
  COALESCE(ca.reason, co.comp_reason) AS comp_reason`;
export const COMP_JOINS = `JOIN customer_orders co ON co.id = oli.order_id
  LEFT JOIN complimentary_allowances ca ON ca.id = oli.allowance_id`;

export function compFields(r: {
  complimentary?: boolean | null; comp_kind?: string | null; comp_reason?: string | null;
  value_per_case_cents?: number | string | null; value_per_bottle_cents?: number | string | null;
}): {
  complimentary: boolean; compKind: string | null; compReason: string | null;
  valuePerCaseCents: number | null; valuePerBottleCents: number | null;
} {
  const free = !!r.complimentary;
  return {
    complimentary: free,
    compKind: free ? (r.comp_kind ?? 'OneOff') : null,
    compReason: free ? (r.comp_reason ?? null) : null,
    valuePerCaseCents: free && r.value_per_case_cents != null ? num(r.value_per_case_cents) : null,
    valuePerBottleCents: free && r.value_per_bottle_cents != null ? num(r.value_per_bottle_cents) : null,
  };
}

/* ------------------------------------------------------------------ */
/* Periods                                                             */
/* ------------------------------------------------------------------ */

/** The calendar week (Mon-Sun) or month a day falls in. */
export function periodOf(day: string, period: AllowancePeriod): { from: string; to: string; label: string } {
  const d = day.slice(0, 10);
  if (period === 'Month') {
    const [y, m] = d.split('-').map(Number);
    const from = `${y}-${String(m).padStart(2, '0')}-01`;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from, to: `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`, label: 'this month' };
  }
  const [y, m, dd] = d.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, dd)).getUTCDay(); // 0 = Sunday
  const back = dow === 0 ? 6 : dow - 1;
  const from = addDays(d, -back);
  return { from, to: addDays(from, 6), label: 'this week' };
}

/* ------------------------------------------------------------------ */
/* Allowances on the account                                           */
/* ------------------------------------------------------------------ */

interface AllowanceRow {
  id: string; customer_id: string; basis: AllowanceBasis; product_id: string | null;
  quantity: number | null; value_cents: number | null; period: AllowancePeriod; reason: string;
}

async function activeAllowances(t: Queryable, customerId: string): Promise<AllowanceRow[]> {
  return t.query<AllowanceRow>(
    `SELECT id, customer_id, basis, product_id, quantity, value_cents, period, reason
     FROM complimentary_allowances WHERE customer_id = $1 AND active ORDER BY created_at`, [customerId]);
}

/**
 * What an allowance has had in the period around `day`: units (cases, or
 * bottles of the 5 gallon) and value. Counts every order line that took
 * from it on an order that is not cancelled, dated by its delivery day.
 */
export async function allowanceUsed(
  t: Queryable, a: { id: string; period: AllowancePeriod }, day: string, excludeOrderId: string | null = null,
): Promise<{ units: number; valueCents: number; from: string; to: string }> {
  const p = periodOf(day, a.period);
  const r = await t.one<{ units: string; value: string }>(
    `SELECT COALESCE(SUM(CASE WHEN pr.bottles_per_case > 0 THEN oli.cases ELSE oli.loose_bottles END), 0)::text AS units,
            COALESCE(SUM(CASE WHEN pr.bottles_per_case > 0 THEN oli.cases * COALESCE(oli.value_per_case_cents, 0)
                              ELSE oli.loose_bottles * COALESCE(oli.value_per_bottle_cents, 0) END), 0)::text AS value
     FROM order_line_items oli
     JOIN customer_orders o ON o.id = oli.order_id
     JOIN products pr ON pr.id = oli.product_id
     WHERE oli.allowance_id = $1 AND oli.complimentary AND o.status <> 'Cancelled'
       AND ($4::uuid IS NULL OR o.id <> $4::uuid)
       AND COALESCE(o.requested_delivery_date, o.order_date) BETWEEN $2::date AND $3::date`,
    [a.id, p.from, p.to, excludeOrderId]);
  return { units: num(r.units), valueCents: num(r.value), from: p.from, to: p.to };
}

/** A customer's allowances, with what has been used in the period around `day`. */
export async function listAllowances(db: Queryable, customerId: string, day?: string | null) {
  const on = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : businessToday();
  const rows = await db.query<Record<string, unknown>>(
    `SELECT a.id, a.basis, a.product_id, p.name AS product_name, p.bottles_per_case, a.quantity, a.value_cents,
            a.period, a.reason, a.active, u.name AS set_by, business_date(a.created_at)::text AS set_on
     FROM complimentary_allowances a
     LEFT JOIN products p ON p.id = a.product_id
     LEFT JOIN users u ON u.id = a.created_by_id
     WHERE a.customer_id = $1 AND a.active
     ORDER BY a.created_at`, [customerId]);
  const out = [];
  for (const r of rows) {
    const used = await allowanceUsed(db, { id: r.id as string, period: r.period as AllowancePeriod }, on);
    out.push({
      id: r.id as string, basis: r.basis as AllowanceBasis,
      productId: (r.product_id as string) ?? null, productName: (r.product_name as string) ?? null,
      bottlesPerCase: num(r.bottles_per_case),
      quantity: r.quantity == null ? null : num(r.quantity),
      valueCents: r.value_cents == null ? null : num(r.value_cents),
      period: r.period as AllowancePeriod, reason: r.reason as string,
      setBy: (r.set_by as string) ?? null, setOn: (r.set_on as string) ?? null,
      usedUnits: used.units, usedValueCents: used.valueCents, periodFrom: used.from, periodTo: used.to,
    });
  }
  return out;
}

export interface AllowanceInput {
  basis: AllowanceBasis;
  productId?: string | null;
  quantity?: number | null;
  valueCents?: Cents | null;
  period: AllowancePeriod;
  reason: string;
}

/** Set (or change) an allowance. Administrators only. */
export async function saveAllowance(
  db: Db, actor: Actor, customerId: string, input: AllowanceInput, allowanceId?: string | null,
): Promise<{ id: string }> {
  requireRole(actor, 'admin');
  const basis = input.basis === 'Value' ? 'Value' : 'Units';
  const period = input.period === 'Month' ? 'Month' : 'Week';
  const reason = String(input.reason ?? '').trim();
  if (!reason) throw new RuleViolation('say why they get complimentary water, e.g. "Church - FOC arrangement"');
  const quantity = basis === 'Units' ? Math.round(Number(input.quantity)) : null;
  const value = basis === 'Value' ? Math.round(Number(input.valueCents)) : null;
  if (basis === 'Units') {
    if (!input.productId) throw new RuleViolation('choose the product');
    if (!Number.isFinite(quantity) || (quantity as number) <= 0) throw new RuleViolation('the allowance must be at least 1');
  } else if (!Number.isFinite(value) || (value as number) <= 0) {
    throw new RuleViolation('the allowance must be more than J$0');
  }

  return db.tx(async (t) => {
    const cust = await t.maybeOne<{ name: string }>(`SELECT name FROM customers WHERE id = $1`, [customerId]);
    if (!cust) throw new RuleViolation('customer not found');
    let productName: string | null = null;
    if (basis === 'Units') {
      const p = await t.maybeOne<{ name: string; is_bottle_charge: boolean }>(
        `SELECT name, is_bottle_charge FROM products WHERE id = $1`, [input.productId]);
      if (!p) throw new RuleViolation('that product no longer exists');
      if (p.is_bottle_charge) throw new RuleViolation('the bottle charge cannot be complimentary');
      productName = p.name;
    }
    // One allowance per product, and one J$ allowance, on an account.
    const clash = await t.maybeOne<{ id: string }>(
      `SELECT id FROM complimentary_allowances
       WHERE customer_id = $1 AND active AND basis = $2
         AND ($2 = 'Value' OR product_id = $3::uuid) AND ($4::uuid IS NULL OR id <> $4::uuid)`,
      [customerId, basis, input.productId ?? null, allowanceId ?? null]);
    if (clash) {
      throw new RuleViolation(basis === 'Units'
        ? `${cust.name} already has an allowance for ${productName}. Change that one instead.`
        : `${cust.name} already has a J$ allowance. Change that one instead.`);
    }
    let id = allowanceId ?? null;
    if (id) {
      const had = await t.maybeOne<{ id: string }>(
        `SELECT id FROM complimentary_allowances WHERE id = $1 AND customer_id = $2 AND active`, [id, customerId]);
      if (!had) throw new RuleViolation('that allowance has been removed');
      await t.query(
        `UPDATE complimentary_allowances
         SET basis = $2, product_id = $3, quantity = $4, value_cents = $5, period = $6, reason = $7, updated_at = now()
         WHERE id = $1`,
        [id, basis, basis === 'Units' ? input.productId : null, quantity, value, period, reason]);
    } else {
      id = (await t.one<{ id: string }>(
        `INSERT INTO complimentary_allowances
           (customer_id, basis, product_id, quantity, value_cents, period, reason, created_by_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [customerId, basis, basis === 'Units' ? input.productId : null, quantity, value, period, reason, actor.id])).id;
    }
    await audit(t, actor, allowanceId ? 'update' : 'create', 'ComplimentaryAllowance', id, cust.name, {
      customerId, basis, product: productName, quantity, valueCents: value, period, reason,
    });
    return { id: id! };
  });
}

/**
 * Take an allowance off. The orders that already used it keep their
 * complimentary lines; nothing new takes from it.
 */
export async function removeAllowance(db: Db, actor: Actor, customerId: string, allowanceId: string): Promise<void> {
  requireRole(actor, 'admin');
  await db.tx(async (t) => {
    const a = await t.maybeOne<{ name: string }>(
      `SELECT c.name FROM complimentary_allowances a JOIN customers c ON c.id = a.customer_id
       WHERE a.id = $1 AND a.customer_id = $2 AND a.active`, [allowanceId, customerId]);
    if (!a) throw new RuleViolation('that allowance has already been removed');
    await t.query(`UPDATE complimentary_allowances SET active = false, updated_at = now() WHERE id = $1`, [allowanceId]);
    await audit(t, actor, 'delete', 'ComplimentaryAllowance', allowanceId, a.name, { customerId });
  });
}

/* ------------------------------------------------------------------ */
/* Working out an order's complimentary lines                          */
/* ------------------------------------------------------------------ */

const cashText = (cents: number) =>
  `J$${(cents / 100).toLocaleString('en-JM', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function plain(l: ResolvedLine): CompLine {
  return { ...l, complimentary: false, compPending: false, compKind: null, allowanceId: null,
    valuePerCaseCents: null, valuePerBottleCents: null };
}

/** The same line for `n` units, priced free, pending or normally. */
function piece(
  l: ResolvedLine, n: number,
  how: { kind: 'Allowance' | 'OneOff' | null; free: boolean; pending: boolean; allowanceId?: string | null },
): CompLine {
  const bpc = num(l.bottlesPerCase);
  const cases = bpc > 0 ? n : 0;
  const loose = bpc > 0 ? 0 : n;
  const ppc = how.free ? 0 : l.pricePerCaseCents;
  const ppb = how.free ? 0 : l.pricePerBottleCents;
  return {
    ...l,
    cases, looseBottles: loose,
    totalBottles: totalBottles(bpc, cases, loose),
    pricePerCaseCents: ppc, pricePerBottleCents: ppb,
    lineTotal: computeLineTotal({ bottlesPerCase: bpc, cases, looseBottles: loose, pricePerCase: ppc, pricePerBottle: ppb }),
    complimentary: how.free, compPending: how.pending, compKind: how.kind,
    allowanceId: how.allowanceId ?? null,
    valuePerCaseCents: how.kind ? l.pricePerCaseCents : null,
    valuePerBottleCents: how.kind ? l.pricePerBottleCents : null,
  };
}

const productWords = (name: string) => name.replace(/^Alka Vida\s+/i, '');
const unitWords = (bpc: number, n: number) => (bpc > 0 ? `${n} ${n === 1 ? 'case' : 'cases'}` : `${n} ${n === 1 ? 'bottle' : 'bottles'}`);

/**
 * Split an order's lines into complimentary and charged parts.
 *
 *  1. Each line takes from the customer's allowance for that product, then
 *     from their J$ allowance (whole units only).
 *  2. Whatever is left of a line ticked Complimentary is a one-off: free at
 *     once for an administrator (or up to what an administrator already
 *     approved on this order - `approvedOneOff`, units by product); from
 *     office staff it is pending (priced in full until decided).
 *  3. Whatever is left of an ordinary line is charged. If an allowance ran
 *     out on it, a warning says so.
 */
export async function applyComplimentary(
  t: Queryable,
  actor: Actor,
  customerId: string,
  day: string,
  lines: readonly ResolvedLine[],
  opts: { excludeOrderId?: string | null; approvedOneOff?: Map<string, number> } = {},
): Promise<{ lines: CompLine[]; warnings: string[]; oneOffUnits: number; pendingValueCents: number }> {
  const allowances = await activeAllowances(t, customerId);
  const asked = lines.some((l) => l.askedFree);
  if (allowances.length === 0 && !asked) {
    return { lines: lines.map(plain), warnings: [], oneOffUnits: 0, pendingValueCents: 0 };
  }

  const products = new Map<string, { name: string; is_bottle_charge: boolean }>();
  for (const l of lines) {
    if (!products.has(l.productId)) {
      products.set(l.productId, await t.one<{ name: string; is_bottle_charge: boolean }>(
        `SELECT name, is_bottle_charge FROM products WHERE id = $1`, [l.productId]));
    }
  }
  const used = new Map<string, { units: number; valueCents: number; label: string }>();
  const usedOf = async (a: AllowanceRow) => {
    let u = used.get(a.id);
    if (!u) {
      const r = await allowanceUsed(t, a, day, opts.excludeOrderId ?? null);
      u = { units: r.units, valueCents: r.valueCents, label: periodOf(day, a.period).label };
      used.set(a.id, u);
    }
    return u;
  };
  const approvedLeft = new Map(opts.approvedOneOff ?? []);
  const admin = actor.role === 'admin';

  const out: CompLine[] = [];
  const warnings: string[] = [];
  let oneOffUnits = 0;
  let pendingValue = 0;

  for (const l of lines) {
    const prod = products.get(l.productId)!;
    const bpc = num(l.bottlesPerCase);
    const units = bpc > 0 ? l.cases : l.looseBottles;
    const unitPrice = bpc > 0 ? l.pricePerCaseCents : l.pricePerBottleCents;
    if (prod.is_bottle_charge || units <= 0) { out.push(plain(l)); continue; }

    let left = units;
    let ranOut: { a: AllowanceRow; label: string } | null = null;

    const ua = allowances.find((a) => a.basis === 'Units' && a.product_id === l.productId);
    if (ua) {
      const u = await usedOf(ua);
      const take = Math.min(left, Math.max(num(ua.quantity) - u.units, 0));
      if (take > 0) {
        out.push(piece(l, take, { kind: 'Allowance', free: true, pending: false, allowanceId: ua.id }));
        u.units += take; u.valueCents += take * unitPrice; left -= take;
      }
      if (left > 0) ranOut = { a: ua, label: u.label };
    }
    const va = allowances.find((a) => a.basis === 'Value');
    if (va && left > 0 && unitPrice > 0) {
      const u = await usedOf(va);
      const take = Math.min(left, Math.floor(Math.max(num(va.value_cents) - u.valueCents, 0) / unitPrice));
      if (take > 0) {
        out.push(piece(l, take, { kind: 'Allowance', free: true, pending: false, allowanceId: va.id }));
        u.units += take; u.valueCents += take * unitPrice; left -= take;
      }
      if (left > 0) ranOut = { a: va, label: u.label };
    }

    if (left > 0 && l.askedFree) {
      oneOffUnits += left;
      let approved = admin ? left : Math.min(left, approvedLeft.get(l.productId) ?? 0);
      if (!admin) approvedLeft.set(l.productId, (approvedLeft.get(l.productId) ?? 0) - approved);
      if (approved > 0) out.push(piece(l, approved, { kind: 'OneOff', free: true, pending: false }));
      const waiting = left - approved;
      if (waiting > 0) {
        out.push(piece(l, waiting, { kind: 'OneOff', free: false, pending: true }));
        pendingValue += waiting * unitPrice;
      }
      left = 0;
    }

    if (left > 0) {
      out.push(piece(l, left, { kind: null, free: false, pending: false }));
      if (ranOut) {
        warnings.push(`${unitWords(bpc, left)} of ${productWords(prod.name)} ${left === 1 ? 'is' : 'are'} over the `
          + `complimentary allowance ${ranOut.label}, so ${left === 1 ? 'it is' : 'they are'} charged at `
          + `${cashText(unitPrice)} each before GCT.`);
      }
    }
  }
  return { lines: out, warnings, oneOffUnits, pendingValueCents: pendingValue };
}

/**
 * The lines a sale that goes out now will be billed on (counter, recorded
 * later): complimentary water at nothing, one-offs from office staff
 * included - they are reviewed after the fact. For the total, before the
 * order exists.
 */
export async function previewComplimentary(
  t: Queryable, actor: Actor, customerId: string, day: string, lines: readonly ResolvedLine[],
): Promise<CompLine[]> {
  const r = await applyComplimentary(t, actor, customerId, day, lines);
  return r.lines.map((l) => (l.compPending
    ? { ...l, compPending: false, complimentary: true, pricePerCaseCents: 0, pricePerBottleCents: 0, lineTotal: 0 }
    : l));
}

/** Complimentary one-offs this order already has approved, units by product. */
export async function approvedOneOffs(t: Queryable, orderId: string): Promise<Map<string, number>> {
  const rows = await t.query<{ product_id: string; units: string }>(
    `SELECT oli.product_id,
            SUM(CASE WHEN p.bottles_per_case > 0 THEN oli.cases ELSE oli.loose_bottles END)::text AS units
     FROM order_line_items oli JOIN products p ON p.id = oli.product_id
     WHERE oli.order_id = $1 AND oli.complimentary AND oli.comp_kind = 'OneOff'
     GROUP BY oli.product_id`, [orderId]);
  return new Map(rows.map((r) => [r.product_id, num(r.units)]));
}

/** Write an order's lines, complimentary columns included. */
export async function insertOrderLines(t: Queryable, orderId: string, lines: readonly CompLine[]): Promise<void> {
  for (const l of lines) {
    await t.query(
      `INSERT INTO order_line_items
         (order_id, product_id, cases, loose_bottles, total_bottles,
          price_per_case_cents, price_per_bottle_cents, price_tier,
          complimentary, comp_pending, comp_kind, allowance_id, value_per_case_cents, value_per_bottle_cents)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [orderId, l.productId, l.cases, l.looseBottles, l.totalBottles,
       l.pricePerCaseCents, l.pricePerBottleCents, l.complimentary ? 'Complimentary' : l.priceTier,
       l.complimentary, l.compPending, l.compKind, l.allowanceId, l.valuePerCaseCents, l.valuePerBottleCents],
    );
  }
}

/** Does the order have complimentary water waiting for an administrator? */
export async function compPending(t: Queryable, orderId: string): Promise<boolean> {
  return !!(await t.maybeOne(`SELECT 1 FROM order_line_items WHERE order_id = $1 AND comp_pending`, [orderId]));
}

/** Put an order's one-off complimentary water under Needs a decision. */
export async function requestComplimentary(
  t: Queryable, actor: Actor,
  a: { orderId: string; orderNumber: string; customerId: string; valueCents: number; reason: string | null;
       afterTheFact: boolean },
): Promise<string> {
  await closeComplimentaryRequests(t, actor, a.orderId, 'replaced by a later change to the order');
  const r = await t.one<{ id: string }>(
    `INSERT INTO approval_requests
       (request_type, entity_type, entity_id, entity_label, customer_id, amount_cents, reason, requested_by_id, payload)
     VALUES ('Complimentary','CustomerOrder',$1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING id`,
    [a.orderId, a.orderNumber, a.customerId, a.valueCents,
     a.reason?.trim() || `Complimentary water on ${a.orderNumber}`, actor.id,
     JSON.stringify({ afterTheFact: a.afterTheFact })]);
  return r.id;
}

export async function closeComplimentaryRequests(t: Queryable, actor: Actor, orderId: string, note: string): Promise<void> {
  await t.query(
    `UPDATE approval_requests SET status = 'Rejected', reviewed_by_id = $2, reviewed_date = now(), review_notes = $3
     WHERE request_type = 'Complimentary' AND entity_type = 'CustomerOrder' AND entity_id = $1 AND status = 'Pending'`,
    [orderId, actor.id, note]);
}

/** Order totals from its lines as they now stand. */
export async function recomputeTotalsFromLines(t: Queryable, orderId: string): Promise<void> {
  const o = await t.one<{ gct_exempt: boolean; discount_percent: number; discount_fixed_cents: number; discount_status: string }>(
    `SELECT gct_exempt, discount_percent, discount_fixed_cents, discount_status FROM customer_orders WHERE id = $1`, [orderId]);
  const lines = await t.query<{ line_total: number; units: number; unit_price: number }>(
    `SELECT CASE WHEN p.bottles_per_case > 0 THEN oli.cases * oli.price_per_case_cents
                 ELSE oli.loose_bottles * oli.price_per_bottle_cents END AS line_total,
            CASE WHEN p.bottles_per_case > 0 THEN oli.cases ELSE oli.loose_bottles END AS units,
            CASE WHEN p.bottles_per_case > 0 THEN oli.price_per_case_cents ELSE oli.price_per_bottle_cents END AS unit_price
     FROM order_line_items oli JOIN products p ON p.id = oli.product_id WHERE oli.order_id = $1`, [orderId]);
  const fixed = num(o.discount_fixed_cents);
  const totals = computeTotals(
    lines.map((l) => ({ lineTotal: num(l.line_total), units: num(l.units), unitPrice: num(l.unit_price) })),
    fixed > 0 ? 0 : num(o.discount_percent), !o.gct_exempt, fixed);
  await t.query(
    `UPDATE customer_orders SET subtotal_cents = $2, discount_amount_cents = $3, gct_cents = $4, grand_total_cents = $5
     WHERE id = $1`, [orderId, totals.subtotal, totals.discountAmount, totals.gct, totals.grandTotal]);
}

/* ------------------------------------------------------------------ */
/* An administrator decides                                            */
/* ------------------------------------------------------------------ */

interface InvLine {
  product_id: string; cases: number; loose_bottles: number; price_per_case_cents: number;
  price_per_bottle_cents: number; delivered_on: string | null; order_id: string | null; reference: string | null;
  complimentary: boolean; comp_kind: string | null; comp_reason: string | null;
  value_per_case_cents: number | null; value_per_bottle_cents: number | null; bpc: number;
}

/**
 * Re-price the lines of the invoices raised from an order, product by
 * product, for `units` units: to complimentary (`toFree`) or back to the
 * customer's price. Goes through the ordinary admin invoice edit, so a paid
 * invoice gets its credit note and the audit log has the before and after.
 */
async function repriceInvoices(
  t: Queryable, actor: Actor, orderId: string, reason: string | null,
  changes: Array<{ productId: string; units: number; unitPrice: number; toFree: boolean }>,
): Promise<void> {
  const { editInvoiceIn } = await import('./invoices.ts');
  const invoices = await t.query<{ id: string }>(
    `SELECT i.id FROM invoices i JOIN invoice_orders io ON io.invoice_id = i.id
     WHERE io.order_id = $1 AND NOT i.is_credit_note AND i.lifecycle <> 'Cancelled'
     ORDER BY i.invoice_date, i.invoice_number`, [orderId]);
  const budget = changes.map((c) => ({ ...c }));
  for (const inv of invoices) {
    const lines = await t.query<InvLine>(
      `SELECT l.product_id, l.cases, l.loose_bottles, l.price_per_case_cents, l.price_per_bottle_cents,
              l.delivered_on::text AS delivered_on, l.order_id, l.reference, l.complimentary, l.comp_kind,
              l.comp_reason, l.value_per_case_cents, l.value_per_bottle_cents, p.bottles_per_case AS bpc
       FROM invoice_line_items l JOIN products p ON p.id = l.product_id
       WHERE l.invoice_id = $1 ORDER BY l.id`, [inv.id]);
    let changed = false;
    const next: Array<Record<string, unknown>> = [];
    for (const l of lines) {
      const bpc = num(l.bpc);
      const units = bpc > 0 ? num(l.cases) : num(l.loose_bottles);
      const price = bpc > 0 ? num(l.price_per_case_cents) : num(l.price_per_bottle_cents);
      const value = bpc > 0 ? num(l.value_per_case_cents) : num(l.value_per_bottle_cents);
      const base = {
        productId: l.product_id, deliveredOn: l.delivered_on, orderId: l.order_id, reference: l.reference,
        complimentary: !!l.complimentary, compKind: l.comp_kind, compReason: l.comp_reason,
        valuePerCaseCents: l.value_per_case_cents == null ? null : num(l.value_per_case_cents),
        valuePerBottleCents: l.value_per_bottle_cents == null ? null : num(l.value_per_bottle_cents),
        pricePerCaseCents: num(l.price_per_case_cents), pricePerBottleCents: num(l.price_per_bottle_cents),
      };
      const qty = (n: number) => (bpc > 0 ? { cases: n, looseBottles: 0 } : { cases: 0, looseBottles: n });
      const b = budget.find((c) => c.productId === l.product_id && c.units > 0
        && (c.toFree ? (!l.complimentary && price === c.unitPrice) : (!!l.complimentary && l.comp_kind === 'OneOff' && value === c.unitPrice)));
      if (!b || units === 0) { next.push({ ...base, ...qty(units) }); continue; }
      const n = Math.min(units, b.units);
      b.units -= n;
      changed = true;
      const moved = b.toFree
        ? { ...base, ...qty(n), complimentary: true, compKind: 'OneOff', compReason: reason,
            valuePerCaseCents: bpc > 0 ? price : 0, valuePerBottleCents: bpc > 0 ? 0 : price,
            pricePerCaseCents: 0, pricePerBottleCents: 0 }
        : { ...base, ...qty(n), complimentary: false, compKind: null, compReason: null,
            valuePerCaseCents: null, valuePerBottleCents: null,
            pricePerCaseCents: bpc > 0 ? value : 0, pricePerBottleCents: bpc > 0 ? 0 : value };
      next.push(moved);
      if (units - n > 0) next.push({ ...base, ...qty(units - n) });
    }
    if (changed) {
      await editInvoiceIn(t, actor, inv.id, {
        lines: next as never,
        reason: changes[0]?.toFree ? 'Complimentary water approved' : 'Complimentary water turned down: charged',
      });
    }
  }
}

/**
 * The decision on an order's one-off complimentary water.
 *  - Held before it went out (office staff): approved, the lines become
 *    complimentary and the order goes on its round; turned down, either it
 *    is charged at the customer's price and goes out, or it is cancelled.
 *  - Already gone (counter, recorded later): approved, nothing changes;
 *    turned down, it is charged - the invoice is re-priced (or, weekly/monthly,
 *    the order is, for its period invoice).
 */
export async function decideComplimentary(
  t: Queryable, actor: Actor, orderId: string, decision: 'Approved' | 'Rejected',
  opts: { cancel?: boolean; afterTheFact?: boolean } = {},
): Promise<{ cancelled: boolean }> {
  const o = await t.one<{
    status: string; order_number: string; customer_id: string; delivery_mode: string;
    requested_delivery_date: string | null; address_id: string | null; comp_reason: string | null;
  }>(
    `SELECT status, order_number, customer_id, delivery_mode, requested_delivery_date::text AS requested_delivery_date,
            address_id, comp_reason
     FROM customer_orders WHERE id = $1 FOR UPDATE`, [orderId]);
  if (o.status === 'Cancelled') return { cancelled: false };

  if (opts.afterTheFact) {
    if (decision === 'Approved') {
      await audit(t, actor, 'update', 'CustomerOrder', orderId, o.order_number, { complimentaryDecision: 'Approved' });
      return { cancelled: false };
    }
    // It has gone: charge it at the customer's price.
    const lines = await t.query<{ id: string; product_id: string; units: number; value: number; bpc: number }>(
      `SELECT oli.id, oli.product_id, p.bottles_per_case AS bpc,
              CASE WHEN p.bottles_per_case > 0 THEN oli.cases ELSE oli.loose_bottles END AS units,
              CASE WHEN p.bottles_per_case > 0 THEN COALESCE(oli.value_per_case_cents,0) ELSE COALESCE(oli.value_per_bottle_cents,0) END AS value
       FROM order_line_items oli JOIN products p ON p.id = oli.product_id
       WHERE oli.order_id = $1 AND oli.complimentary AND oli.comp_kind = 'OneOff'`, [orderId]);
    await t.query(
      `UPDATE order_line_items
       SET complimentary = false, comp_kind = NULL, comp_pending = false, price_tier = NULL,
           price_per_case_cents = COALESCE(value_per_case_cents, 0), price_per_bottle_cents = COALESCE(value_per_bottle_cents, 0),
           value_per_case_cents = NULL, value_per_bottle_cents = NULL
       WHERE order_id = $1 AND complimentary AND comp_kind = 'OneOff'`, [orderId]);
    await recomputeTotalsFromLines(t, orderId);
    await repriceInvoices(t, actor, orderId, null, lines.map((l) => ({
      productId: l.product_id, units: num(l.units), unitPrice: num(l.value), toFree: false })));
    await audit(t, actor, 'update', 'CustomerOrder', orderId, o.order_number, { complimentaryDecision: 'Rejected', charged: true });
    return { cancelled: false };
  }

  // Held before it went out.
  if (decision === 'Rejected' && opts.cancel) {
    await t.query(`UPDATE order_line_items SET comp_pending = false WHERE order_id = $1`, [orderId]);
    await t.query(`UPDATE customer_orders SET status = 'Cancelled', needs_review = false WHERE id = $1`, [orderId]);
    await t.query(`DELETE FROM delivery_stops WHERE order_id = $1 AND stop_outcome = 'Pending'`, [orderId]);
    await audit(t, actor, 'update', 'CustomerOrder', orderId, o.order_number, { complimentaryDecision: 'Rejected', cancelled: true });
    return { cancelled: true };
  }
  if (decision === 'Approved') {
    await t.query(
      `UPDATE order_line_items
       SET complimentary = true, comp_pending = false, price_tier = 'Complimentary',
           price_per_case_cents = 0, price_per_bottle_cents = 0
       WHERE order_id = $1 AND comp_pending`, [orderId]);
  } else {
    await t.query(
      `UPDATE order_line_items
       SET comp_pending = false, comp_kind = NULL, value_per_case_cents = NULL, value_per_bottle_cents = NULL
       WHERE order_id = $1 AND comp_pending`, [orderId]);
  }
  await recomputeTotalsFromLines(t, orderId);

  // Off hold, unless something else is still waiting on it (its day).
  const otherWait = await t.maybeOne(
    `SELECT 1 FROM approval_requests WHERE entity_id = $1 AND status = 'Pending'
       AND request_type IN ('SameDayOrder','SpecialDayOrder')`, [orderId]);
  if (!otherWait && o.status === 'Pending') {
    await t.query(`UPDATE customer_orders SET needs_review = false WHERE id = $1`, [orderId]);
    const onRound = await t.maybeOne(`SELECT 1 FROM delivery_stops WHERE order_id = $1`, [orderId]);
    if (o.delivery_mode === 'Delivery' && !onRound) {
      const { placeOnDeliverySheet } = await import('./orders.ts');
      const today = businessToday();
      const date = o.requested_delivery_date && o.requested_delivery_date >= today ? o.requested_delivery_date : today;
      if (date !== o.requested_delivery_date) {
        await t.query(`UPDATE customer_orders SET requested_delivery_date = $2 WHERE id = $1`, [orderId, date]);
      }
      await placeOnDeliverySheet(t, orderId, o.customer_id, date, o.address_id);
    }
  }
  await audit(t, actor, 'update', 'CustomerOrder', orderId, o.order_number, {
    complimentaryDecision: decision, ...(decision === 'Rejected' ? { charged: true } : {}),
  });
  return { cancelled: false };
}

/* ------------------------------------------------------------------ */
/* The Complimentary report                                            */
/* ------------------------------------------------------------------ */

/** Material cost of one bottle of each product, from its recipe (as the Margin report). */
async function materialPerBottle(db: Queryable): Promise<Map<string, number | null>> {
  const rows = await db.query<{ product_id: string; per_bottle: number | null }>(
    `WITH cost AS (
       SELECT raw_material_id,
              SUM(unit_cost_cents * quantity_received) / NULLIF(SUM(quantity_received), 0) AS avg_cents
       FROM material_batches GROUP BY raw_material_id
     )
     SELECT b.product_id,
            SUM(CASE WHEN pr.is_returnable AND b.component_type = 'Bottle' THEN 0
                     ELSE b.quantity * COALESCE(c.avg_cents, 0) END) AS per_bottle
     FROM bom_line_items b
     JOIN products pr ON pr.id = b.product_id
     LEFT JOIN cost c ON c.raw_material_id = b.raw_material_id
     GROUP BY b.product_id`);
  return new Map(rows.map((r) => [r.product_id, r.per_bottle == null ? null : Math.round(Number(r.per_bottle))]));
}

export interface ComplimentaryItem {
  date: string; customerId: string; customer: string; orderId: string; orderNumber: string;
  invoiceNumber: string | null; product: string; bottlesPerCase: number; cases: number; bottles: number;
  valueCents: number; costCents: number | null; kind: 'Allowance' | 'One-off'; reason: string; approvedBy: string | null;
}

/**
 * Complimentary water that went out in the period, by the day it went out
 * (delivered on a round, collected, sold at the counter or recorded later).
 * One-offs still waiting for an administrator are not in it: until approved
 * they are charged.
 */
export async function complimentaryReport(
  db: Queryable, from?: string | null, to?: string | null, customerId?: string | null,
) {
  const p = [from ?? null, to ?? null, customerId ?? null];
  const rows = await db.query<Record<string, unknown>>(
    `WITH went AS (
       SELECT ds.delivery_date AS day, st.order_id, sl.order_line_id, sl.cases, sl.loose_bottles, st.invoice_id
       FROM delivery_stop_lines sl
       JOIN delivery_stops st ON st.id = sl.stop_id AND st.stop_outcome = 'Delivered'
       JOIN delivery_sheets ds ON ds.id = st.delivery_sheet_id
       WHERE sl.total_bottles > 0
       UNION ALL
       SELECT COALESCE(o.fulfilled_on, o.requested_delivery_date, o.order_date) AS day, o.id, oli.id,
              oli.delivered_cases, oli.delivered_loose, NULL::uuid
       FROM order_line_items oli JOIN customer_orders o ON o.id = oli.order_id
       WHERE (o.delivery_mode IN ('Pickup','Counter') OR o.recorded_late)
         AND o.status IN ('Delivered','Partially Delivered') AND oli.delivered_total > 0
     )
     SELECT w.day::text AS day, o.id AS order_id, o.order_number, o.customer_id, c.name AS customer,
            pr.name AS product, pr.bottles_per_case, pr.id AS product_id, w.cases, w.loose_bottles,
            oli.value_per_case_cents, oli.value_per_bottle_cents, oli.comp_kind,
            COALESCE(a.reason, o.comp_reason) AS reason, au.name AS allowance_by,
            COALESCE(wi.invoice_number,
              (SELECT string_agg(i.invoice_number, ', ' ORDER BY i.invoice_number) FROM invoice_orders io
                 JOIN invoices i ON i.id = io.invoice_id
                WHERE io.order_id = o.id AND NOT i.is_credit_note AND i.lifecycle <> 'Cancelled')) AS invoice_number,
            (SELECT ru.name FROM approval_requests ar JOIN users ru ON ru.id = ar.reviewed_by_id
              WHERE ar.entity_id = o.id AND ar.request_type = 'Complimentary' AND ar.status = 'Approved'
              ORDER BY ar.reviewed_date DESC LIMIT 1) AS approved_by,
            (SELECT al.user_name FROM audit_log al
              WHERE al.entity_id = o.id AND al.entity_type = 'CustomerOrder' AND al.action = 'create'
              ORDER BY al.ts LIMIT 1) AS entered_by
     FROM went w
     JOIN order_line_items oli ON oli.id = w.order_line_id AND oli.complimentary
     JOIN customer_orders o ON o.id = w.order_id
     JOIN customers c ON c.id = o.customer_id
     JOIN products pr ON pr.id = oli.product_id
     LEFT JOIN complimentary_allowances a ON a.id = oli.allowance_id
     LEFT JOIN users au ON au.id = a.created_by_id
     LEFT JOIN invoices wi ON wi.id = w.invoice_id
     WHERE ($1::date IS NULL OR w.day >= $1::date) AND ($2::date IS NULL OR w.day <= $2::date)
       AND ($3::uuid IS NULL OR o.customer_id = $3::uuid)
     ORDER BY c.name, w.day, o.order_number, pr.name`, p);

  const cost = await materialPerBottle(db);
  const items: ComplimentaryItem[] = rows.map((r) => {
    const bpc = num(r.bottles_per_case);
    const cases = num(r.cases);
    const loose = num(r.loose_bottles);
    const value = bpc > 0 ? cases * num(r.value_per_case_cents) : loose * num(r.value_per_bottle_cents);
    const per = cost.get(r.product_id as string);
    const bottles = bpc > 0 ? cases * bpc : loose;
    const allowance = r.comp_kind === 'Allowance';
    return {
      date: String(r.day).slice(0, 10), customerId: r.customer_id as string, customer: r.customer as string,
      orderId: r.order_id as string, orderNumber: r.order_number as string,
      invoiceNumber: (r.invoice_number as string) ?? null,
      product: r.product as string, bottlesPerCase: bpc, cases, bottles: loose,
      valueCents: value, costCents: per == null ? null : per * bottles,
      kind: allowance ? 'Allowance' : 'One-off',
      reason: (r.reason as string) ?? '',
      approvedBy: allowance ? ((r.allowance_by as string) ?? null)
        : ((r.approved_by as string) ?? (r.entered_by as string) ?? null),
    };
  });

  const byCustomer = new Map<string, { customerId: string; customer: string; items: number; valueCents: number; costCents: number; uncosted: boolean }>();
  for (const it of items) {
    const g = byCustomer.get(it.customerId)
      ?? { customerId: it.customerId, customer: it.customer, items: 0, valueCents: 0, costCents: 0, uncosted: false };
    g.items += 1; g.valueCents += it.valueCents;
    if (it.costCents == null) g.uncosted = true; else g.costCents += it.costCents;
    byCustomer.set(it.customerId, g);
  }
  const byReason = new Map<string, { reason: string; valueCents: number; items: number }>();
  for (const it of items) {
    const k = it.kind === 'Allowance' ? 'Allowances (FOC)' : (it.reason.split(':')[0] || 'One-off');
    const g = byReason.get(k) ?? { reason: k, valueCents: 0, items: 0 };
    g.valueCents += it.valueCents; g.items += 1; byReason.set(k, g);
  }
  const waiting = await db.one<{ n: number; value: string }>(
    `SELECT COUNT(DISTINCT oli.order_id)::int AS n,
            COALESCE(SUM(CASE WHEN p.bottles_per_case > 0 THEN oli.cases * oli.price_per_case_cents
                              ELSE oli.loose_bottles * oli.price_per_bottle_cents END), 0)::text AS value
     FROM order_line_items oli JOIN products p ON p.id = oli.product_id
     JOIN customer_orders o ON o.id = oli.order_id
     WHERE oli.comp_pending AND o.status <> 'Cancelled' AND ($1::uuid IS NULL OR o.customer_id = $1::uuid)`,
    [customerId ?? null]);
  return {
    from: from ?? null, to: to ?? null,
    totals: {
      valueCents: items.reduce((a, x) => a + x.valueCents, 0),
      costCents: items.reduce((a, x) => a + (x.costCents ?? 0), 0),
      uncosted: items.some((x) => x.costCents == null),
      items: items.length, customers: byCustomer.size,
      allowanceValueCents: items.filter((x) => x.kind === 'Allowance').reduce((a, x) => a + x.valueCents, 0),
      oneOffValueCents: items.filter((x) => x.kind === 'One-off').reduce((a, x) => a + x.valueCents, 0),
      waitingOrders: num(waiting.n), waitingValueCents: num(waiting.value),
    },
    byCustomer: [...byCustomer.values()].sort((a, b) => b.valueCents - a.valueCents),
    byReason: [...byReason.values()].sort((a, b) => b.valueCents - a.valueCents),
    items,
  };
}
