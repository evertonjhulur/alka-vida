/**
 * Customer orders (Section 3, Step 1).
 *
 * An Order is a commitment to fulfil, NOT a bill. No Invoice is created here
 * under any circumstance - invoicing happens at actual delivery.
 */

import type { Db, Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { audit, businessTimeNow, businessToday, getSetting, nextNumber, num, requireRole } from './core.ts';
import { assertAvailable } from './brands.ts';
import { NEEDS_ROUND_SQL, shortDay } from './noround.ts';
import { DELIVER_TO_SQL } from './deliverto.ts';
import {
  applyComplimentary, approvedOneOffs, closeComplimentaryRequests, insertOrderLines, requestComplimentary,
} from './complimentary.ts';
import type { Cents, DeliveryMode, PaymentMethod, RecurrencePattern } from '@alka/shared';
import {
  computeTotals, computeLineTotal, totalBottles, RuleViolation, composeAddress,
  addDays, nextRunDate, weekdayOf,
} from '@alka/shared';

export interface OrderLineInput {
  productId: string;
  cases?: number;
  looseBottles?: number;
  /** Optional override; otherwise resolved from the customer price tier. */
  pricePerCaseCents?: Cents;
  pricePerBottleCents?: Cents;
  /**
   * Free water asked for on this line (24 Nov 2026). It comes out of the
   * customer's complimentary allowance first; anything beyond that is a
   * one-off, which from office staff waits for an administrator.
   */
  complimentary?: boolean;
}

export interface CreateOrderInput {
  customerId: string;
  lines: OrderLineInput[];
  deliveryMode: DeliveryMode;
  requestedDeliveryDate?: string | null;
  orderDate?: string;
  discountPercent?: number;
  /** A discount as an amount rather than a percentage (wins over percent). */
  discountFixedCents?: Cents;
  /** Why the discount, for whoever approves it (19 Nov 2026). */
  discountReason?: string | null;
  /** Why complimentary water outside an allowance is complimentary (24 Nov 2026). */
  compReason?: string | null;
  /**
   * It has already gone (a counter sale, or recorded after the day): office
   * staff's one-off complimentary water is complimentary at once and is
   * reviewed by an administrator after the fact, instead of being held.
   */
  afterTheFact?: boolean;
  /** No GCT on this order. Defaults to the customer's own exemption. */
  gctExempt?: boolean | null;
  /** One of the customer's extra delivery addresses; blank = main address. */
  addressId?: string | null;
  quotationId?: string | null;
  /** The customer's own purchase order number, printed on the invoice. */
  customerPo?: string | null;
  paymentMethod?: PaymentMethod | null;
  notes?: string | null;
  source?: 'Admin' | 'Portal';
  /**
   * For today, but placed after the same-day cut-off: it waits in Approvals
   * instead of going straight onto today's round. Set by sameDayCheck.
   */
  needsReview?: boolean;
  /**
   * Why it waits (15 Oct 2026): SameDay (after the cut-off) or SpecialDay
   * (a portal customer asked for a day that is not one of theirs).
   */
  reviewReason?: 'SameDay' | 'SpecialDay' | null;
  /**
   * Never put it on a delivery round: a delivery recorded after it was made
   * (23 Oct 2026) - the round has been and gone.
   */
  noRound?: boolean;
  isRecurring?: boolean;
  recurrencePattern?: RecurrencePattern | null;
  parentRecurringId?: string | null;
  /**
   * 5-gallon empties the customer will hand over (7 Oct 2026, point 13).
   * Fewer than the full 5-gallon bottles ordered and the difference is added
   * as "5-gallon bottle" at its price on the Products screen. Left out (null),
   * nothing is added - older screens and standing orders.
   */
  emptiesExpected?: number | null;
  /**
   * What the office agreed for payment on the New order screen (11 Oct
   * 2026): taken now, collected by the driver at the door, or on account.
   */
  payWhen?: 'Now' | 'On delivery' | 'On account' | null;
}

export interface CreateOrderResult {
  id: string;
  orderNumber: string;
  subtotalCents: Cents;
  discountAmountCents: Cents;
  gctCents: Cents;
  grandTotalCents: Cents;
  deliverySheetId: string | null;
  deliveryStopId: string | null;
  /** Non-fatal advisories, e.g. a missing delivery zone. */
  warnings: string[];
  /** The delivery date it was booked for (filled in when none was asked for). */
  deliveryDate?: string | null;
  /** True when it is waiting for the office to approve a late same-day order. */
  needsReview?: boolean;
}

export interface ResolvedLine {
  productId: string;
  bottlesPerCase: number;
  cases: number;
  looseBottles: number;
  totalBottles: number;
  pricePerCaseCents: Cents;
  pricePerBottleCents: Cents;
  priceTier: string | null;
  lineTotal: Cents;
  /** Asked to be free (OrderLineInput.complimentary). */
  askedFree?: boolean;
}

/**
 * Resolve the price for each line from the customer's tier, honouring any
 * explicit override, and enforce the case-vs-bottle rule.
 *
 * Tier prices are LOCKED IN onto the order line at creation, so a later
 * price-list change never rewrites an existing order.
 */
export async function resolveLines(
  t: Queryable,
  customerId: string,
  lines: readonly OrderLineInput[],
  opts: {
    alreadyOnIt?: readonly string[];
    /**
     * Who typed the prices (19 Nov 2026): office staff may not charge LESS
     * than the customer's own price for a line - that is a discount, and
     * discounts need an administrator. Left out where the price was already
     * authorised (a quote being turned into an order, a standing order's run).
     */
    pricedBy?: Actor | null;
  } = {},
): Promise<ResolvedLine[]> {
  if (lines.length === 0) throw new RuleViolation('an order must have at least one line');

  const customer = await t.maybeOne<{ price_tier_id: string | null; active: boolean; name: string }>(
    `SELECT price_tier_id, active, name FROM customers WHERE id = $1`,
    [customerId],
  );
  if (!customer) throw new RuleViolation(`customer ${customerId} not found`);
  if (!customer.active) {
    throw new RuleViolation(
      `${customer.name} is inactive (merged away) and cannot be selected for new orders`,
    );
  }
  // Products bottled for one customer are never sold to another, and a
  // customer who buys only their own brands is not sold ours (16 Oct 2026).
  await assertAvailable(t, customerId, lines.map((l) => l.productId), opts.alreadyOnIt);

  const resolved: ResolvedLine[] = [];
  for (let line of lines) {
    const product = await t.maybeOne<{
      id: string; bottles_per_case: number;
      price_per_case_cents: number; price_per_bottle_cents: number; active: boolean; name: string;
    }>(
      `SELECT id, bottles_per_case, price_per_case_cents, price_per_bottle_cents, active, name
       FROM products WHERE id = $1`,
      [line.productId],
    );
    if (!product) throw new RuleViolation(`product ${line.productId} not found`);
    if (!product.active) throw new RuleViolation(`product ${product.name} is no longer sold`);

    // The customer's own special price for this product, if the office set one.
    const special = await t.maybeOne<{ price_per_case_cents: number; price_per_bottle_cents: number }>(
      `SELECT price_per_case_cents, price_per_bottle_cents FROM customer_prices
       WHERE customer_id = $1 AND product_id = $2`, [customerId, line.productId],
    );

    const tierPrice = customer.price_tier_id
      ? await t.maybeOne<{ price_per_case_cents: number; price_per_bottle_cents: number; tier: string }>(
          `SELECT pl.price_per_case_cents, pl.price_per_bottle_cents, pt.name AS tier
           FROM price_lists pl JOIN price_tiers pt ON pt.id = pl.price_tier_id
           WHERE pl.price_tier_id = $1 AND pl.product_id = $2`,
          [customer.price_tier_id, line.productId],
        )
      : null;

    // Free water is priced at the customer's own rate (what it would have
    // cost them); a typed price on a free line means nothing.
    const askedFree = line.complimentary === true;
    if (askedFree) { line = { ...line, pricePerCaseCents: undefined, pricePerBottleCents: undefined }; }

    // Below their own price, typed by office staff: refused (19 Nov 2026).
    if (opts.pricedBy && opts.pricedBy.role !== 'admin') {
      const usualCase = num(special?.price_per_case_cents ?? tierPrice?.price_per_case_cents ?? product.price_per_case_cents);
      const usualBottle = num(special?.price_per_bottle_cents ?? tierPrice?.price_per_bottle_cents ?? product.price_per_bottle_cents);
      const cased = num(product.bottles_per_case) > 0;
      const typed = cased ? line.pricePerCaseCents : line.pricePerBottleCents;
      const usual = cased ? usualCase : usualBottle;
      if (typed !== undefined && typed !== null && num(typed) < usual) {
        throw new RuleViolation(
          `${product.name} is ${(usual / 100).toFixed(2)} for ${customer.name}. Only an administrator can `
          + 'charge less. Leave their price and add a discount instead: it goes to an administrator to approve.');
      }
    }

    // Precedence: explicit override > customer special price > customer tier
    // rate > product list price.
    const pricePerCaseCents = num(line.pricePerCaseCents
      ?? special?.price_per_case_cents
      ?? tierPrice?.price_per_case_cents
      ?? product.price_per_case_cents);
    const pricePerBottleCents = num(line.pricePerBottleCents
      ?? special?.price_per_bottle_cents
      ?? tierPrice?.price_per_bottle_cents
      ?? product.price_per_bottle_cents);

    const cases = line.cases ?? 0;
    const looseBottles = line.looseBottles ?? 0;

    const lineTotal = computeLineTotal({
      bottlesPerCase: product.bottles_per_case,
      cases, looseBottles,
      pricePerCase: pricePerCaseCents,
      pricePerBottle: pricePerBottleCents,
    });

    resolved.push({
      productId: product.id,
      bottlesPerCase: product.bottles_per_case,
      cases, looseBottles,
      totalBottles: totalBottles(product.bottles_per_case, cases, looseBottles),
      pricePerCaseCents, pricePerBottleCents,
      priceTier: special ? 'Special price' : tierPrice?.tier ?? null,
      lineTotal,
      askedFree,
    });
  }
  return resolved;
}

/** "Sat 17 Oct" for a yyyy-mm-dd. */
function readableDay(iso: string | null | undefined): string {
  if (!iso) return 'no date';
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? String(iso)
    : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/**
 * Put an order's discount under Needs a decision (19 Nov 2026). Any earlier
 * request for the same order still waiting is closed: the latest wins.
 */
export async function requestOrderDiscount(
  t: Queryable, actor: Actor,
  a: { orderId: string; orderNumber: string; customerId: string; pct: number; fixed: number;
       amountCents: number; reason: string | null },
): Promise<string> {
  await closeOrderDiscountRequests(t, actor, a.orderId, 'replaced by a later change to the discount');
  const r = await t.one<{ id: string }>(
    `INSERT INTO approval_requests
       (request_type, entity_type, entity_id, entity_label, customer_id,
        amount_cents, discount_percent, discount_fixed_cents, reason, requested_by_id)
     VALUES ('Discount','CustomerOrder',$1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [a.orderId, a.orderNumber, a.customerId, a.amountCents, a.pct, a.fixed,
     a.reason?.trim() || `Discount on order ${a.orderNumber}`, actor.id]);
  return r.id;
}

/** Close an order's waiting discount request(s) without deciding them. */
export async function closeOrderDiscountRequests(
  t: Queryable, actor: Actor, orderId: string, note: string,
): Promise<void> {
  await t.query(
    `UPDATE approval_requests SET status = 'Rejected', reviewed_by_id = $2, reviewed_date = now(), review_notes = $3
     WHERE request_type = 'Discount' AND entity_type = 'CustomerOrder' AND entity_id = $1 AND status = 'Pending'`,
    [orderId, actor.id, note]);
}

export async function createOrder(
  db: Db,
  actor: Actor,
  input: CreateOrderInput,
): Promise<CreateOrderResult> {
  return db.tx(async (t) => {
    const warnings: string[] = [];
    const empties = input.emptiesExpected == null || (input.emptiesExpected as unknown) === ''
      ? null : Math.max(0, Math.round(Number(input.emptiesExpected) || 0));
    const resolved = await resolveLines(t, input.customerId,
      await withBottleShortfall(t, input.lines, empties),
      // A quote's prices and a standing order's run were authorised already.
      { pricedBy: input.quotationId || input.parentRecurringId ? null : actor });

    // Complimentary water (24 Nov 2026): the customer's allowance, then any
    // one-off ticked Complimentary.
    const compDay = input.requestedDeliveryDate ?? input.orderDate ?? businessToday();
    const comp = await applyComplimentary(t, actor, input.customerId, String(compDay).slice(0, 10), resolved);
    const compReason = input.compReason?.trim() || null;
    if (comp.oneOffUnits > 0 && !compReason) {
      throw new RuleViolation('say why the water is complimentary (for example a sample, an event, a donation or goodwill)');
    }
    warnings.push(...comp.warnings);
    // Already gone: office staff's one-off is complimentary now, reviewed after.
    const lines = input.afterTheFact
      ? comp.lines.map((l) => (l.compPending ? {
          ...l, compPending: false, complimentary: true, pricePerCaseCents: 0, pricePerBottleCents: 0, lineTotal: 0,
        } : l))
      : comp.lines;
    const compHeld = lines.some((l) => l.compPending);

    const cust = await t.one<{ gct_exempt: boolean }>(
      `SELECT gct_exempt FROM customers WHERE id = $1`, [input.customerId],
    );
    const gctExempt = input.gctExempt ?? cust.gct_exempt;
    const fixed = Math.max(0, Math.round(Number(input.discountFixedCents) || 0));
    const pct = fixed > 0 ? 0 : (input.discountPercent ?? 0);

    if (input.addressId) {
      const a = await t.maybeOne<{ customer_id: string; is_delivery: boolean; active: boolean }>(
        `SELECT customer_id, is_delivery, active FROM customer_addresses WHERE id = $1`,
        [input.addressId],
      );
      if (!a || a.customer_id !== input.customerId || !a.active || !a.is_delivery) {
        throw new RuleViolation('that delivery address is not one of this customer\'s');
      }
    }

    // Order totals are calculated live at entry, mirroring the invoice
    // calculation exactly, so staff and customer see a real tax-inclusive
    // expected total immediately. This is REFERENCE ONLY - the invoice
    // generated at delivery recalculates from actual delivered quantities.
    const totals = computeTotals(lines, pct, !gctExempt, fixed);
    const orderNumber = await nextNumber(t, 'order_number_seq', 'SO');

    // A discount needs an administrator (Everton, 19 Nov 2026). A standing
    // order's run carries its schedule's decision; an admin's own is approved.
    const hasDiscount = pct > 0 || fixed > 0;
    const inherited = input.parentRecurringId
      ? (await t.maybeOne<{ discount_status: string }>(
          `SELECT discount_status FROM customer_orders WHERE id = $1`, [input.parentRecurringId]))?.discount_status ?? null
      : null;
    const discountStatus = !hasDiscount ? 'Approved'
      : inherited ?? (actor.role === 'admin' ? 'Approved' : 'Pending');

    const order = await t.one<{ id: string }>(
      `INSERT INTO customer_orders
         (order_number, customer_id, order_date, requested_delivery_date, notes,
          is_recurring, recurrence_pattern, parent_recurring_id, payment_method,
          source, delivery_mode, discount_percent,
          subtotal_cents, discount_amount_cents, gct_cents, grand_total_cents,
          discount_fixed_cents, gct_exempt, address_id, quotation_id,
          customer_po, needs_review, empties_expected, pay_when, review_reason, seen_at,
          discount_status, comp_reason)
       VALUES ($1,$2,COALESCE($3::date, business_today()),$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
               $17,$18,$19,$20,$21,$22,$23,$24,$25,
               -- An online order is new to the office until someone sees it.
               CASE WHEN $10 = 'Portal' THEN NULL ELSE now() END,
               $26, $27)
       RETURNING id`,
      [
        orderNumber, input.customerId, input.orderDate ?? null,
        input.requestedDeliveryDate ?? null, input.notes ?? null,
        input.isRecurring ?? false, input.recurrencePattern ?? null,
        input.parentRecurringId ?? null, input.paymentMethod ?? null,
        input.source ?? 'Admin', input.deliveryMode, pct,
        totals.subtotal, totals.discountAmount, totals.gct, totals.grandTotal,
        fixed, gctExempt, input.addressId ?? null, input.quotationId ?? null,
        input.customerPo?.trim() || null, input.needsReview === true || compHeld, empties,
        input.payWhen === 'Now' || input.payWhen === 'On delivery' || input.payWhen === 'On account'
          ? input.payWhen : null,
        input.needsReview ? (input.reviewReason === 'SpecialDay' ? 'SpecialDay' : 'SameDay') : null,
        discountStatus, compReason,
      ],
    );
    if (discountStatus === 'Pending' && !inherited) {
      await requestOrderDiscount(t, actor, {
        orderId: order.id, orderNumber, customerId: input.customerId,
        pct, fixed, amountCents: totals.discountAmount, reason: input.discountReason ?? null,
      });
      warnings.push(`The discount on ${orderNumber} is waiting for an administrator to approve it. `
        + 'Until then its invoice is for the full amount.');
    }

    await insertOrderLines(t, order.id, lines);

    // One-off complimentary water from office staff: held until an
    // administrator decides, or - already gone - reviewed after the fact.
    const afterNeedsReview = input.afterTheFact && actor.role !== 'admin' && comp.lines.some((l) => l.compPending);
    if (compHeld || afterNeedsReview) {
      await requestComplimentary(t, actor, {
        orderId: order.id, orderNumber, customerId: input.customerId,
        valueCents: comp.pendingValueCents, reason: compReason, afterTheFact: !!afterNeedsReview,
      });
      warnings.push(afterNeedsReview
        ? `The complimentary water on ${orderNumber} goes to an administrator to review. If it is turned down it is charged.`
        : `${orderNumber} has complimentary water, so it is waiting for an administrator under Needs a decision. `
          + 'It goes out once approved.');
    }

    let sheetId: string | null = null;
    let stopId: string | null = null;

    // Auto-place onto a delivery sheet. Applies IDENTICALLY to one-off and
    // recurring orders. Pickup orders never touch a delivery sheet at all,
    // and nor does a late same-day order until the office approves it.
    if (input.needsReview) {
      const special = input.reviewReason === 'SpecialDay';
      const req = await t.one<{ id: string }>(
        `INSERT INTO approval_requests
           (request_type, entity_type, entity_id, entity_label, customer_id,
            amount_cents, reason, requested_by_id, payload)
         VALUES ($8,'CustomerOrder',$1,$2,$3,$4,$5,$6,$7::jsonb)
         RETURNING id`,
        [order.id, orderNumber, input.customerId, totals.grandTotal,
         special
           ? `Asked for ${readableDay(input.requestedDeliveryDate)}, which is not one of their delivery days`
           : `Wanted today (${input.requestedDeliveryDate}), placed after the same-day cut-off`,
         actor.id,
         JSON.stringify({ requestedDeliveryDate: input.requestedDeliveryDate, source: input.source ?? 'Admin' }),
         special ? 'SpecialDayOrder' : 'SameDayOrder'],
      );
      warnings.push(special
        ? `${orderNumber} is for ${readableDay(input.requestedDeliveryDate)}, not one of their delivery days, so it is waiting under Needs a decision.`
        : `${orderNumber} is for today but came in after the same-day cut-off, so it is waiting `
          + 'under Needs a decision. Approve it there to put it on today\'s round.');
      void req;
    } else if (input.deliveryMode === 'Delivery' && !input.noRound && !compHeld) {
      const placement = await placeOnDeliverySheet(t, order.id, input.customerId,
        input.requestedDeliveryDate ?? null, input.addressId ?? null);
      sheetId = placement.sheetId;
      stopId = placement.stopId;
      warnings.push(...placement.warnings);
    }

    await audit(t, actor, 'create', 'CustomerOrder', order.id, orderNumber, {
      customerId: input.customerId,
      deliveryMode: input.deliveryMode,
      grandTotalCents: totals.grandTotal,
      deliverySheetId: sheetId,
    });

    return {
      id: order.id, orderNumber,
      subtotalCents: totals.subtotal,
      discountAmountCents: totals.discountAmount,
      gctCents: totals.gct,
      grandTotalCents: totals.grandTotal,
      deliverySheetId: sheetId, deliveryStopId: stopId, warnings,
      deliveryDate: input.requestedDeliveryDate ?? null,
      needsReview: input.needsReview === true || compHeld,
    };
  });
}

/** The only things a customer ordering through the portal actually chooses. */
export interface PortalOrderInput {
  lines: Array<{ productId: string; cases?: number; looseBottles?: number }>;
  deliveryMode?: 'Delivery' | 'Pickup';
  requestedDeliveryDate?: string | null;
  notes?: string | null;
  /** One of their own delivery addresses (createOrder checks it is theirs). */
  addressId?: string | null;
  /** Their own purchase order number, if their accounts department needs one. */
  customerPo?: string | null;
  /** How many 5-gallon empties they will hand over (7 Oct 2026, point 13). */
  emptiesExpected?: number | null;
}

/**
 * The same-day cut-off (team feedback, 1 Oct 2026, point 10).
 *
 * After the cut-off time (Settings, 10:00 to start) an order for TODAY is
 * still taken - nobody should be turned away - but it waits in Approvals
 * rather than landing on a round the driver may already have loaded. An
 * administrator's own order goes straight through: approving it is theirs.
 *
 * With no date asked for, the order goes on the customer's next delivery day
 * (their own days, else their zone's run days, else any day), counting from
 * tomorrow once the cut-off has passed. That needs no approval at all.
 */
/**
 * The weekdays an order to this customer, at this address, normally goes out
 * (15 Oct 2026): another of their addresses in another zone follows that
 * zone's run days; otherwise the customer's own delivery days, else their
 * zone's run days. Empty means any day.
 */
export async function deliveryDaysFor(
  t: Queryable, customerId: string, addressId: string | null,
): Promise<string[]> {
  const c = await t.one<{ delivery_days: string[] | null; delivery_zone: string | null }>(
    `SELECT delivery_days, delivery_zone FROM customers WHERE id = $1`, [customerId],
  );
  const zoneDays = async (zone: string | null) => (zone
    ? ((await t.maybeOne<{ run_days: string[] | null }>(
      `SELECT run_days FROM delivery_zones WHERE name = $1`, [zone]))?.run_days ?? []).filter(Boolean)
    : []);
  const own = (c.delivery_days ?? []).filter(Boolean);
  if (addressId) {
    const target = await deliveryTarget(t, customerId, addressId);
    if (target.delivery_zone && target.delivery_zone !== c.delivery_zone) {
      const z = await zoneDays(target.delivery_zone);
      if (z.length) return z;
    }
  }
  if (own.length) return own;
  return zoneDays(c.delivery_zone);
}

export async function sameDayCheck(
  t: Queryable, actor: Actor, customerId: string, mode: DeliveryMode,
  requested: string | null, addressId: string | null = null,
): Promise<{ date: string | null; needsReview: boolean; afterCutoff: boolean; cutoff: string }> {
  const cutoff = (await getSetting(t, 'same_day_cutoff', '10:00')).trim() || '10:00';
  const today = businessToday();
  const afterCutoff = businessTimeNow() >= cutoff.padStart(5, '0');
  if (mode === 'Pickup' || mode === 'Counter') {
    return { date: requested, needsReview: false, afterCutoff, cutoff };
  }
  if (requested) {
    const needsReview = requested === today && afterCutoff && actor.role !== 'admin';
    return { date: requested, needsReview, afterCutoff, cutoff };
  }
  const days = await deliveryDaysFor(t, customerId, addressId);
  const from = afterCutoff ? addDays(today, 1) : today;
  return { date: nextRunDate(from, days), needsReview: false, afterCutoff, cutoff };
}

/**
 * An order placed by a customer through the portal.
 *
 * Deliberately NOT `createOrder` with the customer's id attached. Order entry
 * accepts several things only the office may decide - a price for a line, a
 * discount, a standing-order schedule, a back-dated order date - and a line
 * price BEATS the customer's tier rate by design, because that is how the
 * office overrides a rate for a single order (see resolveLines). Handing a
 * request body from a browser straight to it would let a customer name their
 * own price and hand themselves a hundred percent discount.
 *
 * So this is an allowlist rather than a filter: quantities, delivery or
 * pickup, when they want it, and a note. Everything else is set here, not
 * taken from the request. Extra fields are ignored rather than rejected - the
 * caller is a browser we wrote, and a field it never sends should not be the
 * reason a customer's order fails.
 */
export async function createPortalOrder(
  db: Db, actor: Actor, customerId: string, input: PortalOrderInput,
): Promise<CreateOrderResult> {
  // Counter is a sale paid for at the counter, which is an office action.
  // Anything that is not an explicit Pickup is an ordinary delivery.
  const deliveryMode: DeliveryMode = input.deliveryMode === 'Pickup' ? 'Pickup' : 'Delivery';

  const requested = input.requestedDeliveryDate?.trim() || null;
  if (requested && requested < businessToday()) {
    throw new RuleViolation('a delivery cannot be requested for a date that has passed');
  }
  const addressId = deliveryMode === 'Delivery' ? (input.addressId || null) : null;
  const when = await sameDayCheck(db, actor, customerId, deliveryMode, requested, addressId);
  // A delivery asked for on a day that is not one of theirs is a request,
  // decided under Needs a decision (Everton, 15 Oct 2026).
  let reviewReason: 'SameDay' | 'SpecialDay' | null = when.needsReview ? 'SameDay' : null;
  if (deliveryMode === 'Delivery' && requested) {
    const days = await deliveryDaysFor(db, customerId, addressId);
    if (days.length && !days.includes(weekdayOf(requested))) reviewReason = 'SpecialDay';
  }

  // Charges and services (25 Nov 2026) are added by the office only.
  const ids = (input.lines ?? []).map((l) => l.productId).filter(Boolean);
  if (ids.length) {
    const charge = await db.maybeOne<{ name: string }>(
      `SELECT name FROM products WHERE id = ANY($1::uuid[]) AND is_charge LIMIT 1`, [ids]);
    if (charge) throw new RuleViolation(`${charge.name} is a charge the office adds; it cannot be ordered here`);
  }

  return createOrder(db, actor, {
    customerId,
    // Quantities ONLY. A price on a line outranks the customer's tier rate,
    // so it must not survive the trip from a browser.
    lines: (input.lines ?? []).map((l) => ({
      productId: l.productId,
      cases: l.cases,
      looseBottles: l.looseBottles,
    })),
    deliveryMode,
    requestedDeliveryDate: when.date,
    needsReview: reviewReason !== null,
    reviewReason,
    notes: input.notes?.trim() || null,
    customerPo: input.customerPo?.trim() || null,
    addressId,
    source: 'Portal',
    emptiesExpected: input.emptiesExpected ?? null,
    // Not the customer's to decide. A discount is the office's to give, a
    // standing order is an arrangement rather than an order, how it will be
    // paid is settled at delivery, and the order date is today.
    discountPercent: 0,
    paymentMethod: null,
    isRecurring: false,
    recurrencePattern: null,
    parentRecurringId: null,
  });
}

/**
 * A customer cancelling their own order from the portal.
 *
 * Two things separate this from the office's cancelOrder: it proves the order
 * belongs to the person asking, and it says so in the words a customer needs.
 * The rule underneath is the same and is not relaxed - only a Pending order
 * can be cancelled. Once the water has gone out it has been invoiced, and
 * unwinding that is a credit note, which is the office's to raise.
 */
export async function cancelOwnOrder(
  db: Db, actor: Actor, customerId: string, orderId: string, reason?: string,
): Promise<void> {
  const order = await db.maybeOne<{ customer_id: string; status: string; order_number: string }>(
    `SELECT customer_id, status, order_number FROM customer_orders WHERE id = $1`, [orderId],
  );
  // Says the same thing for an order that is not theirs as for one that does
  // not exist: a customer must not be able to discover other people's orders
  // by trying ids.
  if (!order || order.customer_id !== customerId) {
    throw new RuleViolation('that order could not be found on your account');
  }
  if (order.status !== 'Pending') {
    throw new RuleViolation(
      order.status === 'Delivered'
        ? `order ${order.order_number} has already been delivered, so it cannot be `
          + 'cancelled. Please call us and we will put it right.'
        : `order ${order.order_number} is ${order.status.toLowerCase()} and can no `
          + 'longer be cancelled.',
    );
  }

  // Once the driver has set off with it, it is on the van: the customer has
  // to ring the office instead (team feedback, 1 Oct 2026, point 7).
  const onTheRoad = await db.maybeOne(
    `SELECT 1 FROM delivery_stops st JOIN delivery_sheets ds ON ds.id = st.delivery_sheet_id
     WHERE st.order_id = $1 AND st.stop_outcome = 'Pending' AND ds.started_at IS NOT NULL`,
    [orderId],
  );
  if (onTheRoad) {
    throw new RuleViolation(
      `order ${order.order_number} is already out for delivery, so it can no longer be `
      + 'cancelled here. Please call us.',
    );
  }

  await db.tx(async (t) => {
    await t.query(`UPDATE customer_orders SET status = 'Cancelled' WHERE id = $1`, [orderId]);
    await t.query(
      `DELETE FROM delivery_stops WHERE order_id = $1 AND stop_outcome = 'Pending'`,
      [orderId],
    );
    await t.query(
      `UPDATE approval_requests SET status = 'Rejected', review_notes = 'Cancelled by the customer',
              reviewed_date = now()
       WHERE entity_id = $1 AND request_type IN ('SameDayOrder','SpecialDayOrder') AND status = 'Pending'`,
      [orderId],
    );
    await audit(t, actor, 'update', 'CustomerOrder', orderId, order.order_number, {
      status: 'Cancelled', cancelledByCustomer: true, reason: reason ?? null,
    });
  });
}

/**
 * Where an order goes and which round carries it: an extra delivery address
 * (its own zone, falling back to the customer's) or the main address.
 */
export async function deliveryTarget(
  t: Queryable, customerId: string, addressId: string | null,
): Promise<{
  name: string; delivery_zone: string | null; delivery_address: string | null;
  phone: string | null; route_sequence: number;
}> {
  const customer = await t.one<{
    name: string; delivery_zone: string | null; delivery_address: string | null;
    phone: string | null; route_sequence: number;
  }>(
    `SELECT name, delivery_zone, delivery_address, phone, route_sequence
     FROM customers WHERE id = $1`,
    [customerId],
  );
  if (!addressId) return customer;
  const a = await t.maybeOne<{
    label: string; address_line1: string | null; address_line2: string | null;
    city: string | null; parish: string | null; delivery_zone: string | null;
    route_sequence: number; phone: string | null;
  }>(
    `SELECT label, address_line1, address_line2, city, parish, delivery_zone,
            route_sequence, phone
     FROM customer_addresses WHERE id = $1 AND customer_id = $2`,
    [addressId, customerId],
  );
  if (!a) return customer;
  const line = composeAddress({ addressLine1: a.address_line1, addressLine2: a.address_line2,
    city: a.city, parish: a.parish });
  return {
    name: customer.name,
    delivery_zone: a.delivery_zone ?? customer.delivery_zone,
    delivery_address: line ? `${a.label}: ${line}` : customer.delivery_address,
    phone: a.phone ?? customer.phone,
    route_sequence: num(a.route_sequence) || num(customer.route_sequence),
  };
}

/**
 * Place an order as a stop on the delivery sheet matching the customer's zone
 * and the requested date, creating that sheet if it does not exist.
 *
 * If a matching sheet exists but is already Completed we do NOT attach to it;
 * a new Open sheet is created instead, so a late order can never be added to
 * a route that has already been settled and locked.
 */
export async function placeOnDeliverySheet(
  t: Queryable,
  orderId: string,
  customerId: string,
  requestedDate: string | null,
  addressId: string | null = null,
): Promise<{ sheetId: string | null; stopId: string | null; warnings: string[] }> {
  const warnings: string[] = [];

  // Never a second time (Everton, 27 Oct 2026: SO-001018 was delivered on a
  // round, then approving its same-day request put it on a new round). An
  // order already delivered or cancelled is not placed; one already waiting
  // on an open round stays where it is.
  const state = await t.one<{ status: string; order_number: string }>(
    `SELECT status, order_number FROM customer_orders WHERE id = $1`, [orderId]);
  if (state.status === 'Delivered' || state.status === 'Cancelled') {
    return { sheetId: null, stopId: null,
      warnings: [`${state.order_number} is already ${state.status.toLowerCase()}, so it was not put on a round again.`] };
  }
  const already = await t.maybeOne<{ stop_id: string; sheet_id: string; zone: string; day: string }>(
    `SELECT st.id AS stop_id, ds.id AS sheet_id, ds.zone, ds.delivery_date::text AS day
     FROM delivery_stops st JOIN delivery_sheets ds ON ds.id = st.delivery_sheet_id
     WHERE st.order_id = $1 AND st.stop_outcome = 'Pending' AND ds.status = 'Open'
     ORDER BY ds.delivery_date LIMIT 1`, [orderId]);
  if (already) {
    return { sheetId: already.sheet_id, stopId: already.stop_id,
      warnings: [`${state.order_number} is already on the ${already.zone} round for ${already.day}.`] };
  }

  const customer = await deliveryTarget(t, customerId, addressId);

  // Warn rather than silently proceeding, so the office is prompted to set one.
  if (!customer.delivery_zone) {
    warnings.push(
      `${customer.name} has no delivery zone set, so this order could not be auto-routed. ` +
      `Set a delivery zone on the customer, or add the order to a sheet manually.`,
    );
    return { sheetId: null, stopId: null, warnings };
  }

  const date = requestedDate ?? businessToday();

  // Several rounds a day (27 Nov 2026): a zone can have more than one open
  // round on a day. The order follows the FIRST of them that has not started.
  // If every one has started it waits under Deliveries with no round, rather
  // than landing on a truck that is already out; with none at all, one is made.
  let sheet = await t.maybeOne<{ id: string }>(
    `SELECT id FROM delivery_sheets
     WHERE delivery_date = $1::date AND zone = $2 AND status = 'Open' AND started_at IS NULL
     ORDER BY created_at, id LIMIT 1`,
    [date, customer.delivery_zone],
  );
  if (!sheet) {
    const out = await t.one<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM delivery_sheets
       WHERE delivery_date = $1::date AND zone = $2 AND status = 'Open'`,
      [date, customer.delivery_zone],
    );
    if (Number(out.n) > 0) {
      const why = `Every ${customer.delivery_zone} round for ${shortDay(date)} had already started`;
      await t.query(
        `UPDATE customer_orders SET off_round_at = now(), off_round_note = $2 WHERE id = $1`, [orderId, why]);
      warnings.push(`${why}, so ${state.order_number} is waiting under Deliveries with no round. `
        + 'Add it to a round by hand, or make a new round for it.');
      return { sheetId: null, stopId: null, warnings };
    }
  }
  if (!sheet) {
    sheet = await t.one<{ id: string }>(
      `INSERT INTO delivery_sheets (delivery_date, zone) VALUES ($1::date, $2) RETURNING id`,
      [date, customer.delivery_zone],
    );
  }

  const orderRef = await t.one<{ order_number: string }>(
    `SELECT order_number FROM customer_orders WHERE id = $1`, [orderId],
  );
  const summary = await summariseOrderLines(t, orderId);

  const stop = await t.one<{ id: string }>(
    `INSERT INTO delivery_stops
       (delivery_sheet_id, customer_id, order_id, delivery_address, contact_phone,
        order_ref, line_items_summary, sequence_no)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id`,
    [sheet.id, customerId, orderId, customer.delivery_address, customer.phone,
     orderRef.order_number, summary, customer.route_sequence],
  );
  // On a round again: forget why it was off one (25 Nov 2026).
  await t.query(`UPDATE customer_orders SET off_round_at = NULL, off_round_note = NULL WHERE id = $1`, [orderId]);

  return { sheetId: sheet.id, stopId: stop.id, warnings };
}

/**
 * An order waiting under Needs a decision for its day (same-day after the
 * cut-off, or not one of the customer's days) that the office puts on a round
 * or records delivered anyway: that IS the decision. The request is marked
 * approved with a note, so approving it later cannot place the order a second
 * time (27 Oct 2026).
 */
export async function settleDateRequest(t: Queryable, actor: Actor, orderId: string, how: string): Promise<boolean> {
  const o = await t.maybeOne<{ needs_review: boolean; order_number: string }>(
    `SELECT needs_review, order_number FROM customer_orders WHERE id = $1`, [orderId]);
  const pending = await t.query<{ id: string }>(
    `UPDATE approval_requests SET status = 'Approved', reviewed_by_id = $2, reviewed_date = now(), review_notes = $3
     WHERE entity_id = $1 AND status = 'Pending' AND request_type IN ('SameDayOrder','SpecialDayOrder')
     RETURNING id`, [orderId, actor.id, how]);
  if (!o?.needs_review && pending.length === 0) return false;
  await t.query(`UPDATE customer_orders SET needs_review = false WHERE id = $1`, [orderId]);
  await audit(t, actor, 'update', 'CustomerOrder', orderId, o?.order_number ?? orderId, {
    dateRequestSettled: how, approvalRequests: pending.map((r) => r.id),
  });
  return true;
}

export async function summariseOrderLines(t: Queryable, orderId: string): Promise<string> {
  const rows = await t.query<{ name: string; cases: number; loose_bottles: number; bpc: number }>(
    `SELECT p.name, oli.cases, oli.loose_bottles, p.bottles_per_case AS bpc
     FROM order_line_items oli JOIN products p ON p.id = oli.product_id
     WHERE oli.order_id = $1`,
    [orderId],
  );
  return rows
    .map((r) => (num(r.bpc) > 0 ? `${r.cases} cs ${r.name}` : `${r.loose_bottles} x ${r.name}`))
    .join(', ');
}

/**
 * Edit an order that has not been delivered yet.
 *
 * Only a Pending order can be changed. Once any of it has been delivered the
 * quantities are historical fact and an invoice exists against them, so the
 * correction belongs on the invoice (Section 5) rather than on the order -
 * editing the order at that point would silently disagree with what the
 * customer was billed.
 *
 * Re-resolves prices and totals, and re-summarises the delivery stop so the
 * driver sees the change.
 */
export async function editOrder(
  db: Db,
  actor: Actor,
  orderId: string,
  changes: {
    lines?: OrderLineInput[];
    requestedDeliveryDate?: string | null;
    discountPercent?: number;
    discountFixedCents?: Cents;
    gctExempt?: boolean;
    notes?: string | null;
    customerPo?: string | null;
    /** Change where it goes: one of their addresses, or '' / null for the main one. */
    addressId?: string | null;
    /** Switch between delivery and collection (25 Nov 2026). */
    deliveryMode?: 'Delivery' | 'Pickup';
    /** Why the complimentary water (24 Nov 2026); blank keeps the one on the order. */
    compReason?: string | null;
  },
): Promise<{ subtotalCents: Cents; gctCents: Cents; grandTotalCents: Cents; warnings: string[] }> {
  requireRole(actor, 'admin', 'user');

  return db.tx(async (t) => {
    const order = await t.maybeOne<{
      id: string; customer_id: string; status: string; order_number: string;
      discount_percent: number; requested_delivery_date: string | null;
      discount_fixed_cents: number; gct_exempt: boolean; delivery_mode: string;
      address_id: string | null; needs_review: boolean; comp_reason: string | null; order_date: string;
    }>(
      `SELECT id, customer_id, status, order_number, discount_percent,
              requested_delivery_date::text AS requested_delivery_date,
              discount_fixed_cents, gct_exempt, delivery_mode, address_id, needs_review, comp_reason,
              order_date::text AS order_date
       FROM customer_orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    if (!order) throw new RuleViolation(`order ${orderId} not found`);
    if (order.status === 'Cancelled') throw new RuleViolation('this order was cancelled');
    if (order.status !== 'Pending') {
      throw new RuleViolation(
        `this order is already ${order.status.toLowerCase()}. Correct the invoice ` +
        `instead - editing a delivered order would disagree with what was billed`,
      );
    }

    const warnings: string[] = [];

    /*
     * Delivery <-> collection (Everton, 25 Nov 2026: "I can't update an order
     * for collection if it was marked for delivery and vice versa"). Checked
     * before anything is written, so a refusal changes nothing.
     */
    const newMode = changes.deliveryMode && changes.deliveryMode !== order.delivery_mode
      ? changes.deliveryMode : null;
    if (changes.deliveryMode && !['Delivery', 'Pickup'].includes(changes.deliveryMode)) {
      throw new RuleViolation('an order is either delivered or collected');
    }
    if (newMode) {
      if (order.delivery_mode === 'Counter') {
        throw new RuleViolation('a counter sale went out at the counter; it cannot become a delivery or a collection');
      }
      if (order.needs_review) {
        throw new RuleViolation(`${order.order_number} is waiting for an administrator to approve its day under `
          + 'Needs a decision. Settle that first, then change how it goes out');
      }
      if (newMode === 'Pickup') {
        const onVan = await t.maybeOne<{ zone: string; day: string }>(
          `SELECT ds.zone, ds.delivery_date::text AS day
           FROM delivery_stops st JOIN delivery_sheets ds ON ds.id = st.delivery_sheet_id
           WHERE st.order_id = $1 AND st.stop_outcome = 'Pending' AND ds.status = 'Open' AND ds.started_at IS NOT NULL
           LIMIT 1`, [orderId]);
        if (onVan) {
          throw new RuleViolation(`${order.order_number} is on the ${onVan.zone} round for ${onVan.day}, which has `
            + 'already started, so the water may be on the truck. Take it off that round first');
        }
      } else {
        const day = (changes.requestedDeliveryDate ?? order.requested_delivery_date ?? '').slice(0, 10);
        const today = businessToday();
        if (!day) throw new RuleViolation('pick the day to deliver it');
        if (day < today) throw new RuleViolation(`${day} has passed: pick the day to deliver it`);
        const rule = await sameDayCheck(t, actor, order.customer_id, 'Delivery', day);
        if (rule.needsReview) {
          throw new RuleViolation(`it is after the ${rule.cutoff} cut-off, so a delivery today needs an `
            + 'administrator. Pick another day, or ask an administrator to change it');
        }
      }
    }

    // A line already on the order can stay even if its brand was unlinked since.
    const onIt = changes.lines
      ? (await t.query<{ product_id: string }>(
          `SELECT product_id FROM order_line_items WHERE order_id = $1`, [orderId])).map((r) => r.product_id)
      : [];
    const lines = changes.lines
      ? await resolveLines(t, order.customer_id, changes.lines, { alreadyOnIt: onIt, pricedBy: actor })
      : null;

    let compHeld = false;
    let wasHeld = false;
    if (lines) {
      // Complimentary water worked out again (24 Nov 2026): the allowance
      // without this order's own use, and one-offs an administrator already
      // approved on it stay approved.
      const day = String(changes.requestedDeliveryDate || order.requested_delivery_date || order.order_date).slice(0, 10);
      const approved = await approvedOneOffs(t, orderId);
      wasHeld = !!(await t.maybeOne(`SELECT 1 FROM order_line_items WHERE order_id = $1 AND comp_pending`, [orderId]));
      const comp = await applyComplimentary(t, actor, order.customer_id, day, lines,
        { excludeOrderId: orderId, approvedOneOff: approved });
      const reason = changes.compReason?.trim() || order.comp_reason || null;
      if (comp.oneOffUnits > 0 && !reason) {
        throw new RuleViolation('say why the water is complimentary (for example a sample, an event, a donation or goodwill)');
      }
      warnings.push(...comp.warnings);
      await t.query(`DELETE FROM order_line_items WHERE order_id = $1`, [orderId]);
      await insertOrderLines(t, orderId, comp.lines);
      if (reason !== order.comp_reason) {
        await t.query(`UPDATE customer_orders SET comp_reason = $2 WHERE id = $1`, [orderId, reason]);
      }
      compHeld = comp.lines.some((l) => l.compPending);
      if (compHeld) {
        await requestComplimentary(t, actor, {
          orderId, orderNumber: order.order_number, customerId: order.customer_id,
          valueCents: comp.pendingValueCents, reason, afterTheFact: false,
        });
        await t.query(`UPDATE customer_orders SET needs_review = true WHERE id = $1`, [orderId]);
        // Off a round that has not started: it goes out once approved.
        await t.query(
          `DELETE FROM delivery_stops st USING delivery_sheets ds
           WHERE st.order_id = $1 AND st.stop_outcome = 'Pending' AND ds.id = st.delivery_sheet_id AND ds.started_at IS NULL`,
          [orderId]);
        warnings.push(`${order.order_number} has complimentary water, so it is waiting for an administrator under `
          + 'Needs a decision. It goes out once approved.');
      } else if (wasHeld) {
        await closeComplimentaryRequests(t, actor, orderId, 'no complimentary water waiting after the order was changed');
      }
    }

    // Recalculate from whatever the lines now are, using the same shared
    // calculation as invoicing.
    const current = await t.query<{ line_total: number; units: number; unit_price: number }>(
      `SELECT CASE WHEN p.bottles_per_case > 0
                   THEN oli.cases * oli.price_per_case_cents
                   ELSE oli.loose_bottles * oli.price_per_bottle_cents END AS line_total,
              CASE WHEN p.bottles_per_case > 0 THEN oli.cases ELSE oli.loose_bottles END AS units,
              CASE WHEN p.bottles_per_case > 0 THEN oli.price_per_case_cents
                   ELSE oli.price_per_bottle_cents END AS unit_price
       FROM order_line_items oli JOIN products p ON p.id = oli.product_id
       WHERE oli.order_id = $1`,
      [orderId],
    );
    const fixed = changes.discountFixedCents !== undefined
      ? Math.max(0, Math.round(Number(changes.discountFixedCents) || 0))
      : (changes.discountPercent !== undefined ? 0 : num(order.discount_fixed_cents));
    const discountPercent = fixed > 0 ? 0 : (changes.discountPercent ?? num(order.discount_percent));
    const gctExempt = changes.gctExempt ?? order.gct_exempt;
    const totals = computeTotals(
      current.map((l) => ({ lineTotal: num(l.line_total), units: num(l.units), unitPrice: num(l.unit_price) })), discountPercent, !gctExempt, fixed,
    );

    await t.query(
      `UPDATE customer_orders
       SET requested_delivery_date = COALESCE($2::date, requested_delivery_date),
           discount_percent = $3, notes = COALESCE($4, notes),
           subtotal_cents = $5, discount_amount_cents = $6,
           gct_cents = $7, grand_total_cents = $8,
           discount_fixed_cents = $9, gct_exempt = $10
       WHERE id = $1`,
      [orderId, changes.requestedDeliveryDate ?? null, discountPercent,
       changes.notes ?? null, totals.subtotal, totals.discountAmount,
       totals.gct, totals.grandTotal, fixed, gctExempt],
    );

    // A changed discount needs an administrator again (19 Nov 2026); taking
    // it off, or an admin's own change, settles it.
    const discountChanged = discountPercent !== num(order.discount_percent) || fixed !== num(order.discount_fixed_cents);
    if (discountChanged) {
      const hasDiscount = discountPercent > 0 || fixed > 0;
      if (!hasDiscount || actor.role === 'admin') {
        await t.query(`UPDATE customer_orders SET discount_status = 'Approved' WHERE id = $1`, [orderId]);
        await closeOrderDiscountRequests(t, actor, orderId,
          hasDiscount ? `discount set by ${actor.name}, an administrator` : 'discount taken off');
      } else {
        await t.query(`UPDATE customer_orders SET discount_status = 'Pending' WHERE id = $1`, [orderId]);
        await requestOrderDiscount(t, actor, {
          orderId, orderNumber: order.order_number, customerId: order.customer_id,
          pct: discountPercent, fixed, amountCents: totals.discountAmount, reason: null,
        });
        warnings.push(`The discount on ${order.order_number} is waiting for an administrator to approve it.`);
      }
    }

    if (changes.customerPo !== undefined) {
      await t.query(`UPDATE customer_orders SET customer_po = $2 WHERE id = $1`,
        [orderId, changes.customerPo?.trim() || null]);
    }
    let addressId = order.address_id;
    if (changes.addressId !== undefined) {
      addressId = changes.addressId || null;
      if (addressId) {
        const a = await t.maybeOne<{ customer_id: string; active: boolean; is_delivery: boolean }>(
          `SELECT customer_id, active, is_delivery FROM customer_addresses WHERE id = $1`, [addressId],
        );
        if (!a || a.customer_id !== order.customer_id || !a.active || !a.is_delivery) {
          throw new RuleViolation('that delivery address is not one of this customer\'s');
        }
      }
      await t.query(`UPDATE customer_orders SET address_id = $2 WHERE id = $1`, [orderId, addressId]);
    }

    let modeNote: { from: string; to: string; round?: string | null } | null = null;
    if (newMode === 'Pickup') {
      // Off any round that has not started, and no delivery address.
      const stop = await t.maybeOne<{ id: string; zone: string; day: string }>(
        `SELECT st.id, ds.zone, ds.delivery_date::text AS day
         FROM delivery_stops st JOIN delivery_sheets ds ON ds.id = st.delivery_sheet_id
         WHERE st.order_id = $1 AND st.stop_outcome = 'Pending' AND ds.status = 'Open' LIMIT 1`, [orderId]);
      if (stop) await t.query(`DELETE FROM delivery_stops WHERE id = $1`, [stop.id]);
      await t.query(
        `UPDATE customer_orders SET delivery_mode = 'Pickup', address_id = NULL,
           off_round_at = NULL, off_round_note = NULL WHERE id = $1`, [orderId]);
      addressId = null;
      modeNote = { from: 'Delivery', to: 'Collection', round: stop ? `${stop.zone} round, ${stop.day}` : null };
      warnings.push(`${order.order_number} is now a collection${stop ? `, taken off the ${stop.zone} round for ${stop.day}` : ''}.`);
    } else if (newMode === 'Delivery') {
      await t.query(`UPDATE customer_orders SET delivery_mode = 'Delivery' WHERE id = $1`, [orderId]);
      const day = (changes.requestedDeliveryDate ?? order.requested_delivery_date ?? '').slice(0, 10);
      const placed = await placeOnDeliverySheet(t, orderId, order.customer_id, day, addressId);
      warnings.push(...placed.warnings);
      let round: string | null = null;
      if (placed.sheetId) {
        const to = await t.one<{ zone: string; day: string }>(
          `SELECT zone, delivery_date::text AS day FROM delivery_sheets WHERE id = $1`, [placed.sheetId]);
        round = `${to.zone} round, ${to.day}`;
        warnings.push(`${order.order_number} is now a delivery, on the ${to.zone} round for ${to.day}.`);
      } else {
        warnings.push(`${order.order_number} is now a delivery but is not on a round yet; it shows under Deliveries with no round.`);
      }
      modeNote = { from: 'Collection', to: 'Delivery', round };
    }

    // Keep the driver's stop description in step with the change.
    const summary = await summariseOrderLines(t, orderId);
    await t.query(
      `UPDATE delivery_stops SET line_items_summary = $2
       WHERE order_id = $1 AND stop_outcome = 'Pending'`,
      [orderId, summary],
    );

    /*
     * A new delivery date (or address) moves the order to the right round
     * (team feedback, 1 Oct 2026, point 9: the date changed on the order but
     * the stop stayed on the old round). The pending stop comes off whatever
     * round it was on and the order is placed again, exactly as a new order
     * would be. A round already on the road keeps the stop, with a warning,
     * because the water may be on the van.
     */
    const newDate = changes.requestedDeliveryDate ?? null;
    const dateMoved = !!newDate && newDate !== order.requested_delivery_date;
    const addressMoved = changes.addressId !== undefined && addressId !== order.address_id;
    // For the audit log (27 Oct 2026): a moved order says from where to where.
    let movedFrom: string | null = null;
    let movedTo: string | null = null;
    if ((dateMoved || addressMoved) && order.delivery_mode === 'Delivery' && !newMode && !order.needs_review && !compHeld) {
      const current = await t.maybeOne<{ id: string; started: boolean; zone: string; day: string }>(
        `SELECT st.id, (ds.started_at IS NOT NULL) AS started, ds.zone, ds.delivery_date::text AS day
         FROM delivery_stops st JOIN delivery_sheets ds ON ds.id = st.delivery_sheet_id
         WHERE st.order_id = $1 AND st.stop_outcome = 'Pending' AND ds.status = 'Open'
         ORDER BY ds.delivery_date DESC LIMIT 1`,
        [orderId],
      );
      if (current?.started) {
        warnings.push(
          `The ${current.zone} round for ${current.day} has already started, so ${order.order_number} `
          + 'was left on it. Take it off that round first if it is not going today.',
        );
      } else {
        if (current) {
          await t.query(`DELETE FROM delivery_stops WHERE id = $1`, [current.id]);
          movedFrom = `${current.zone} round, ${current.day}`;
        }
        const placed = await placeOnDeliverySheet(t, orderId, order.customer_id,
          newDate ?? order.requested_delivery_date, addressId);
        warnings.push(...placed.warnings);
        if (placed.sheetId) {
          const to = await t.one<{ zone: string; day: string }>(
            `SELECT zone, delivery_date::text AS day FROM delivery_sheets WHERE id = $1`, [placed.sheetId]);
          movedTo = `${to.zone} round, ${to.day}`;
        }
      }
    }

    // No longer waiting on complimentary water (and nothing else holds it):
    // it goes on its round now.
    if (wasHeld && !compHeld) {
      const otherWait = await t.maybeOne(
        `SELECT 1 FROM approval_requests WHERE entity_id = $1 AND status = 'Pending'
           AND request_type IN ('SameDayOrder','SpecialDayOrder')`, [orderId]);
      if (!otherWait) {
        await t.query(`UPDATE customer_orders SET needs_review = false WHERE id = $1`, [orderId]);
        const onRound = await t.maybeOne(`SELECT 1 FROM delivery_stops WHERE order_id = $1`, [orderId]);
        if (order.delivery_mode === 'Delivery' && !onRound) {
          const placed = await placeOnDeliverySheet(t, orderId, order.customer_id,
            changes.requestedDeliveryDate ?? order.requested_delivery_date, addressId);
          warnings.push(...placed.warnings);
        }
      }
    }

    await audit(t, actor, 'update', 'CustomerOrder', orderId, order.order_number, {
      linesReplaced: !!changes.lines,
      discountPercent,
      grandTotalCents: totals.grandTotal,
      ...(dateMoved ? { deliveryDateFrom: String(order.requested_delivery_date ?? '').slice(0, 10) || null, deliveryDateTo: newDate } : {}),
      ...(movedFrom || movedTo ? { roundFrom: movedFrom, roundTo: movedTo } : {}),
      ...(modeNote ? { howFrom: modeNote.from, howTo: modeNote.to, round: modeNote.round ?? null } : {}),
    });

    return {
      subtotalCents: totals.subtotal,
      gctCents: totals.gct,
      grandTotalCents: totals.grandTotal,
      warnings,
    };
  });
}

/** Cancel a Pending order and drop it off any route it was placed on. */
export async function cancelOrder(
  db: Db,
  actor: Actor,
  orderId: string,
  reason?: string,
): Promise<void> {
  requireRole(actor, 'admin', 'user');

  await db.tx(async (t) => {
    const order = await t.one<{ status: string; order_number: string }>(
      `SELECT status, order_number FROM customer_orders WHERE id = $1 FOR UPDATE`, [orderId],
    );
    if (order.status !== 'Pending') {
      throw new RuleViolation(
        `only a pending order can be cancelled; this one is ${order.status.toLowerCase()}`,
      );
    }
    await t.query(
      `UPDATE customer_orders SET status = 'Cancelled' WHERE id = $1`, [orderId],
    );
    await t.query(
      `DELETE FROM delivery_stops WHERE order_id = $1 AND stop_outcome = 'Pending'`,
      [orderId],
    );
    await audit(t, actor, 'update', 'CustomerOrder', orderId, order.order_number, {
      status: 'Cancelled', reason: reason ?? null,
    });
  });
}

/**
 * What happened to an order on the way (7 Oct 2026, points 8 and 9), oldest
 * first: each move to another day ("Rescheduled from Mon 5 Oct to Wed 7
 * Oct", and why) and each part delivery ("Part delivered on ..., the rest on
 * ..."). Shown on the office's Orders screen and on the customer's portal.
 */
export const ORDER_EVENTS = `(
  SELECT COALESCE(json_agg(json_build_object(
           'kind', CASE WHEN ev.rescheduled_to IS NOT NULL THEN 'Rescheduled' ELSE 'Part delivered' END,
           'from', ev.day, 'to', COALESCE(ev.rescheduled_to, ev.remainder_to)::text,
           'reason', ev.reschedule_reason) ORDER BY ev.day, ev.created), '[]'::json)
    FROM (SELECT s9.rescheduled_to, s9.remainder_to, s9.reschedule_reason,
                 d9.delivery_date::text AS day, d9.created_at AS created
            FROM delivery_stops s9 JOIN delivery_sheets d9 ON d9.id = s9.delivery_sheet_id
           WHERE s9.order_id = o.id
             AND ((s9.stop_outcome = 'Rescheduled' AND s9.rescheduled_to IS NOT NULL)
                  OR (s9.stop_outcome = 'Delivered' AND s9.remainder_to IS NOT NULL))) ev)`;

/**
 * Mark an order ready by hand, or take that back (15 Oct 2026). A delivery is
 * also Ready once its round's load is logged; this is for a collection, or a
 * delivery the office has prepared before the load is entered.
 */
export async function setOrderReady(db: Db, actor: Actor, orderId: string, ready: boolean): Promise<void> {
  requireRole(actor, 'admin', 'user');
  await db.tx(async (t) => {
    const o = await t.one<{ status: string; order_number: string }>(
      `SELECT status, order_number FROM customer_orders WHERE id = $1 FOR UPDATE`, [orderId]);
    if (o.status !== 'Pending' && ready) throw new RuleViolation(`${o.order_number} is ${o.status.toLowerCase()}`);
    await t.query(
      `UPDATE customer_orders SET ready_at = CASE WHEN $2 THEN now() END, ready_by_name = CASE WHEN $2 THEN $3 END,
              seen_at = COALESCE(seen_at, now())
       WHERE id = $1`, [orderId, ready, actor.name]);
    await audit(t, actor, 'update', 'CustomerOrder', orderId, o.order_number, { markedReady: ready });
  });
}

/** Online orders the office has now seen on the Orders screen: they stop counting as new. */
export async function markOrdersSeen(db: Db, actor: Actor, ids: readonly string[]): Promise<{ marked: number }> {
  requireRole(actor, 'admin', 'user');
  if (!ids.length) return { marked: 0 };
  const r = await db.query<{ id: string }>(
    `UPDATE customer_orders SET seen_at = now() WHERE id = ANY($1::uuid[]) AND seen_at IS NULL RETURNING id`, [[...ids]]);
  return { marked: r.length };
}

/** Orders for the office list, newest first. */
export async function listOrders(
  db: Db,
  opts: {
    status?: string; customerId?: string; limit?: number;
    /** A date range, on the delivery date (default) or the day it was placed. */
    from?: string | null; to?: string | null; dateBy?: 'delivery' | 'placed';
  } = {},
) {
  /*
   * Besides the order itself, what the Orders screen needs to say where it
   * stands without opening it: what is on it ("120 cs 500ml, 4 x 5 Gallon"),
   * the round it is on (the latest stop for it, if any), whether it came from
   * a standing order, and the business day to judge "missed" and "today"
   * against.
   */
  return db.query(
    `SELECT o.*, c.name AS customer_name, c.delivery_zone AS customer_zone, c.email AS customer_email,
            -- Where it goes (7 Dec 2026): the extra address picked on the
            -- order, else the main one. Several-address customers like Broken
            -- Plate could not tell their orders apart on the list.
            ${DELIVER_TO_SQL},
            EXISTS (SELECT 1 FROM order_line_items cx WHERE cx.order_id = o.id AND cx.comp_pending) AS comp_waiting,
            EXISTS (SELECT 1 FROM order_line_items cx WHERE cx.order_id = o.id AND cx.complimentary) AS has_complimentary,
            c.invoice_cycle AS customer_invoice_cycle,
            business_today() AS today,
            -- Delivered or collected but on no invoice yet: a weekly / monthly
            -- customer's order waiting for its period invoice (3 Nov 2026).
            -- The same test cycles.pendingDeliveries uses.
            (EXISTS (SELECT 1 FROM delivery_stops sx
                      WHERE sx.order_id = o.id AND sx.stop_outcome = 'Delivered' AND sx.invoice_id IS NULL)
             OR ((o.delivery_mode = 'Pickup' OR o.recorded_late)
                 AND o.status IN ('Delivered','Partially Delivered')
                 AND NOT EXISTS (SELECT 1 FROM invoice_orders io WHERE io.order_id = o.id))
            ) AS awaiting_invoice,
            -- The last order-confirmation email, sent or tried (27 Oct 2026).
            (SELECT json_build_object('at', ae.created_at, 'to', ae.sent_to, 'ok', ae.ok, 'detail', ae.detail)
               FROM auto_emails ae WHERE ae.kind = 'OrderPlaced' AND ae.period_key = o.order_number
              ORDER BY ae.created_at DESC LIMIT 1) AS confirmation_email,
            (SELECT string_agg(
                      CASE WHEN oli.cases > 0 AND oli.loose_bottles > 0
                             THEN oli.cases || ' cs + ' || oli.loose_bottles || ' '
                           WHEN oli.cases > 0 THEN oli.cases || ' cs '
                           ELSE oli.loose_bottles || ' x ' END || p.name,
                      ', ' ORDER BY p.name)
               FROM order_line_items oli JOIN products p ON p.id = oli.product_id
              WHERE oli.order_id = o.id) AS lines_summary,
            st.id AS stop_id, st.stop_outcome, ds.id AS sheet_id, ds.zone AS sheet_zone,
            ds.delivery_date AS sheet_date, ds.status AS sheet_status,
            -- A delivery order with no round (25 Nov 2026), and why it came off one.
            ${NEEDS_ROUND_SQL} AS needs_round, o.off_round_note,
            -- Its invoice, for the order number to open (3 Dec 2026): the
            -- latest one not voided.
            (SELECT io.invoice_id FROM invoice_orders io JOIN invoices iv ON iv.id = io.invoice_id
              WHERE io.order_id = o.id AND iv.lifecycle <> 'Cancelled'
              ORDER BY iv.invoice_date DESC, iv.created_at DESC LIMIT 1) AS invoice_id,
            (ds.started_at IS NOT NULL) AS sheet_started,
            -- The office logged the truck load for its round: Ready (15 Oct 2026).
            (SELECT rl.loaded_at FROM round_loads rl WHERE rl.delivery_sheet_id = ds.id) AS load_logged_at,
            ${ORDER_EVENTS} AS events,
            CASE WHEN o.status = 'Partially Delivered' THEN (
              SELECT string_agg(
                       CASE WHEN p.bottles_per_case > 0
                            THEN GREATEST(oli.cases - oli.delivered_cases, 0) || ' cs '
                            ELSE GREATEST(oli.loose_bottles - oli.delivered_loose, 0) || ' x ' END || p.name,
                       ', ' ORDER BY p.name)
                FROM order_line_items oli JOIN products p ON p.id = oli.product_id
               WHERE oli.order_id = o.id AND oli.delivered_total < oli.total_bottles) END AS remaining_summary
     FROM customer_orders o
     JOIN customers c ON c.id = o.customer_id
     LEFT JOIN customer_addresses ca ON ca.id = o.address_id
     LEFT JOIN LATERAL (
       SELECT s2.* FROM delivery_stops s2 JOIN delivery_sheets d2 ON d2.id = s2.delivery_sheet_id
        WHERE s2.order_id = o.id ORDER BY d2.delivery_date DESC, d2.created_at DESC LIMIT 1
     ) st ON true
     LEFT JOIN delivery_sheets ds ON ds.id = st.delivery_sheet_id
     WHERE ($1::text IS NULL OR o.status = $1)
       AND ($2::uuid IS NULL OR o.customer_id = $2::uuid)
       AND ($4::date IS NULL OR (CASE WHEN $6 THEN o.order_date
                                      ELSE COALESCE(o.requested_delivery_date, o.order_date) END) >= $4::date)
       AND ($5::date IS NULL OR (CASE WHEN $6 THEN o.order_date
                                      ELSE COALESCE(o.requested_delivery_date, o.order_date) END) <= $5::date)
     ORDER BY o.created_at DESC
     LIMIT $3`,
    [opts.status ?? null, opts.customerId ?? null, opts.limit ?? 100,
     opts.from ?? null, opts.to ?? null, opts.dateBy === 'placed'],
  );
}

export async function getOrder(db: Db, orderId: string) {
  const order = await db.maybeOne(`SELECT o.*, ${ORDER_EVENTS} AS events FROM customer_orders o WHERE o.id = $1`, [orderId]);
  if (!order) return null;
  const lines = await db.query(
    `SELECT oli.*, p.name AS product_name, p.bottles_per_case
     FROM order_line_items oli JOIN products p ON p.id = oli.product_id
     WHERE oli.order_id = $1 ORDER BY p.name`,
    [orderId],
  );
  return { ...order, lines };
}

/**
 * Recalculate an order's status from what its lines have actually had
 * delivered. Called after each delivery touches the order.
 */
export async function refreshOrderStatus(t: Queryable, orderId: string): Promise<string> {
  const agg = await t.one<{ ordered: number; delivered: number }>(
    `SELECT COALESCE(SUM(total_bottles),0)::int AS ordered,
            COALESCE(SUM(delivered_total),0)::int AS delivered
     FROM order_line_items WHERE order_id = $1`,
    [orderId],
  );
  const current = await t.one<{ status: string; closed_short_at: string | null }>(
    `SELECT status, closed_short_at FROM customer_orders WHERE id = $1`, [orderId],
  );
  if (current.status === 'Cancelled') return current.status;

  // Closed short (27 Nov 2026): some went, nothing more is coming.
  const status = num(agg.delivered) === 0
    ? 'Pending'
    : num(agg.delivered) >= num(agg.ordered) || current.closed_short_at
      ? 'Delivered'
      : 'Partially Delivered';

  await t.query(`UPDATE customer_orders SET status = $2 WHERE id = $1`, [orderId, status]);
  return status;
}

/* ------------------------------------------------------------------ */
/* 5-gallon bottles bought (Everton, 7 Oct 2026, point 13)             */
/* ------------------------------------------------------------------ */

/**
 * The product that IS the 5-gallon bottle, sold on its own when a customer
 * hands over fewer empties than the full bottles they take. Its price is set
 * on the Products screen like any other ($1,200 to start); nothing here
 * knows the figure.
 */
export async function bottleChargeProduct(t: Queryable): Promise<{
  id: string; name: string; price_per_bottle_cents: number; active: boolean;
}> {
  const found = await t.maybeOne<{ id: string; name: string; price_per_bottle_cents: number; active: boolean }>(
    `SELECT id, name, price_per_bottle_cents, active FROM products
     WHERE is_bottle_charge ORDER BY active DESC, created_at LIMIT 1`,
  );
  if (found) return found;
  // First use (or first start): put it on the Products screen at $1,200,
  // where the office changes it like any other price.
  return t.one(
    `INSERT INTO products (name, size, bottles_per_case, price_per_case_cents,
                           price_per_bottle_cents, is_returnable, is_bottle_charge)
     VALUES ('5-gallon bottle', '5gal', 0, 0, 120000, false, true)
     RETURNING id, name, price_per_bottle_cents, active`,
  );
}

/** Full 5-gallon (returnable) bottles on a set of lines. */
async function returnableBottles(t: Queryable, lines: readonly OrderLineInput[]): Promise<number> {
  let n = 0;
  for (const l of lines) {
    const p = await t.maybeOne<{ is_returnable: boolean; bottles_per_case: number }>(
      `SELECT is_returnable, bottles_per_case FROM products WHERE id = $1`, [l.productId],
    );
    if (p?.is_returnable) n += totalBottles(num(p.bottles_per_case), l.cases ?? 0, l.looseBottles ?? 0);
  }
  return n;
}

/**
 * The lines as ordered, plus bottles for any shortfall in empties. A line
 * for the bottle the office typed in themselves is left as it is.
 */
export async function withBottleShortfall(
  t: Queryable, lines: readonly OrderLineInput[], emptiesExpected: number | null,
): Promise<OrderLineInput[]> {
  if (emptiesExpected === null) return [...lines];
  const short = (await returnableBottles(t, lines)) - emptiesExpected;
  if (short <= 0) return [...lines];
  const bottle = await bottleChargeProduct(t);
  if (!bottle.active) return [...lines];
  if (lines.some((l) => l.productId === bottle.id)) return [...lines];
  return short > 0 ? [...lines, { productId: bottle.id, looseBottles: short }] : [...lines];
}

/** Recalculate an order's stored totals from its lines (same sum as invoicing). */
export async function recomputeOrderTotals(t: Queryable, orderId: string): Promise<void> {
  const o = await t.one<{ discount_percent: number; discount_fixed_cents: number; gct_exempt: boolean }>(
    `SELECT discount_percent, discount_fixed_cents, gct_exempt FROM customer_orders WHERE id = $1`, [orderId],
  );
  const current = await t.query<{ line_total: number; units: number; unit_price: number }>(
    `SELECT CASE WHEN p.bottles_per_case > 0
                 THEN oli.cases * oli.price_per_case_cents
                 ELSE oli.loose_bottles * oli.price_per_bottle_cents END AS line_total,
            CASE WHEN p.bottles_per_case > 0 THEN oli.cases ELSE oli.loose_bottles END AS units,
            CASE WHEN p.bottles_per_case > 0 THEN oli.price_per_case_cents
                 ELSE oli.price_per_bottle_cents END AS unit_price
     FROM order_line_items oli JOIN products p ON p.id = oli.product_id
     WHERE oli.order_id = $1`, [orderId],
  );
  const fixed = num(o.discount_fixed_cents);
  const totals = computeTotals(current.map((l) => ({ lineTotal: num(l.line_total), units: num(l.units), unitPrice: num(l.unit_price) })),
    fixed > 0 ? 0 : num(o.discount_percent), !o.gct_exempt, fixed);
  await t.query(
    `UPDATE customer_orders SET subtotal_cents = $2, discount_amount_cents = $3,
       gct_cents = $4, grand_total_cents = $5 WHERE id = $1`,
    [orderId, totals.subtotal, totals.discountAmount, totals.gct, totals.grandTotal],
  );
}

/**
 * The driver adds the bottle charge at the door (fewer empties than
 * expected): n more "5-gallon bottle" on the order, at the customer's price
 * for it. Returns the order line it went on.
 */
export async function addBottleChargeLine(
  t: Queryable, orderId: string, quantity: number,
): Promise<{ orderLineId: string; productId: string } | null> {
  const n = Math.max(0, Math.round(Number(quantity) || 0));
  if (n === 0) return null;
  const bottle = await bottleChargeProduct(t);
  const order = await t.one<{ customer_id: string }>(`SELECT customer_id FROM customer_orders WHERE id = $1`, [orderId]);
  const existing = await t.maybeOne<{ id: string }>(
    `SELECT id FROM order_line_items WHERE order_id = $1 AND product_id = $2 LIMIT 1`, [orderId, bottle.id],
  );
  let lineId: string;
  if (existing) {
    await t.query(
      `UPDATE order_line_items SET loose_bottles = loose_bottles + $2, total_bottles = total_bottles + $2
       WHERE id = $1`, [existing.id, n],
    );
    lineId = existing.id;
  } else {
    const [r] = await resolveLines(t, order.customer_id, [{ productId: bottle.id, looseBottles: n }]);
    const row = await t.one<{ id: string }>(
      `INSERT INTO order_line_items
         (order_id, product_id, cases, loose_bottles, total_bottles,
          price_per_case_cents, price_per_bottle_cents, price_tier)
       VALUES ($1,$2,0,$3,$3,$4,$5,$6) RETURNING id`,
      [orderId, bottle.id, n, r.pricePerCaseCents, r.pricePerBottleCents, r.priceTier],
    );
    lineId = row.id;
  }
  await recomputeOrderTotals(t, orderId);
  return { orderLineId: lineId, productId: bottle.id };
}

/* ------------------------------------------------------------------ */
/* Deliveries over more than one stop (7 Oct 2026, point 9)            */
/* ------------------------------------------------------------------ */

/**
 * What the order's lines have had delivered, from every stop recorded
 * Delivered. Always recounted from the stops rather than added to, so a
 * correction to one stop cannot leave the order's figure out of step.
 * Orders that never go on a round (counter, collection) set their own.
 */
export async function recomputeDelivered(t: Queryable, orderId: string): Promise<void> {
  await t.query(
    `UPDATE order_line_items oli
     SET delivered_cases = COALESCE(d.cases, 0), delivered_loose = COALESCE(d.loose, 0),
         delivered_total = COALESCE(d.total, 0)
     FROM order_line_items x
     LEFT JOIN (
       SELECT sl.order_line_id, SUM(sl.cases)::int AS cases, SUM(sl.loose_bottles)::int AS loose,
              SUM(sl.total_bottles)::int AS total
       FROM delivery_stop_lines sl JOIN delivery_stops st ON st.id = sl.stop_id
       WHERE st.order_id = $1 AND st.stop_outcome = 'Delivered'
       GROUP BY sl.order_line_id
     ) d ON d.order_line_id = x.id
     WHERE oli.id = x.id AND x.order_id = $1`,
    [orderId],
  );
}

/** "2 cs 500ml, 1 x 5 Gallon" for what is still to come. */
export async function summariseRemaining(t: Queryable, orderId: string): Promise<string> {
  const rows = await t.query<{ name: string; cases: number; loose: number; bpc: number }>(
    `SELECT p.name, GREATEST(oli.cases - oli.delivered_cases, 0) AS cases,
            GREATEST(oli.loose_bottles - oli.delivered_loose, 0) AS loose, p.bottles_per_case AS bpc
     FROM order_line_items oli JOIN products p ON p.id = oli.product_id
     WHERE oli.order_id = $1 AND oli.delivered_total < oli.total_bottles`, [orderId],
  );
  return rows
    .filter((r) => num(r.cases) > 0 || num(r.loose) > 0)
    .map((r) => (num(r.bpc) > 0 ? `${num(r.cases)} cs ${r.name}` : `${num(r.loose)} x ${r.name}`))
    .join(', ');
}

/**
 * Delivered short, nothing more to come (Everton, 27 Nov 2026). The order
 * reads Delivered with what was handed over; the rest is never sent. Any stop
 * still waiting for the rest on an open round comes off it. Used by the
 * driver's "they took less, nothing more to come", by a settlement correction
 * and by Orders › Close it short.
 */
export async function closeShortIn(
  t: Queryable, actor: Actor, orderId: string, note: string,
): Promise<{ orderNumber: string; status: string; stopsRemoved: number }> {
  const o = await t.maybeOne<{ order_number: string; status: string }>(
    `SELECT order_number, status FROM customer_orders WHERE id = $1 FOR UPDATE`, [orderId]);
  if (!o) throw new RuleViolation('that order no longer exists');
  if (o.status !== 'Partially Delivered') {
    throw new RuleViolation(o.status === 'Pending'
      ? `nothing on ${o.order_number} has been delivered yet, so cancel it instead`
      : `${o.order_number} is ${o.status.toLowerCase()}`);
  }
  await t.query(
    `UPDATE customer_orders SET closed_short_at = now(), closed_short_note = $2,
            off_round_at = NULL, off_round_note = NULL
     WHERE id = $1`, [orderId, note]);
  // The rest waiting on a round (nothing recorded on it yet) comes off.
  const waiting = await t.query<{ id: string }>(
    `SELECT st.id FROM delivery_stops st JOIN delivery_sheets ds ON ds.id = st.delivery_sheet_id
     WHERE st.order_id = $1 AND ds.status = 'Open' AND st.stop_outcome = 'Pending'
       AND st.invoice_id IS NULL AND st.settled_at IS NULL AND COALESCE(st.payment_amount_cents, 0) = 0`, [orderId]);
  if (waiting.length) await t.query(`DELETE FROM delivery_stops WHERE id = ANY($1::uuid[])`, [waiting.map((w) => w.id)]);
  const status = await refreshOrderStatus(t, orderId);
  await audit(t, actor, 'update', 'CustomerOrder', orderId, o.order_number, {
    closedShort: note, ...(waiting.length ? { restTakenOffRound: waiting.length } : {}),
  });
  return { orderNumber: o.order_number, status, stopsRemoved: waiting.length };
}

export async function closeShort(db: Db, actor: Actor, orderId: string, reason?: string | null) {
  requireRole(actor, 'admin', 'user');
  const why = reason?.trim();
  return db.tx((t) => closeShortIn(t, actor, orderId,
    `Closed short by ${actor.name}${why ? `: ${why}` : ': nothing more to come'}`));
}
