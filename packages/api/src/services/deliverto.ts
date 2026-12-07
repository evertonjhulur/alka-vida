/**
 * Where an order was delivered (7 Dec 2026).
 *
 * Everton, using Broken Plate (main address on Barbican Road, plus Alti and
 * Eggs And…): the app records which address each order goes to (the "Deliver
 * to" picked on the order), but the Orders list never showed it, and the
 * invoice's "Ship to" always printed the main address, so an invoice for Alti
 * said Barbican Road. This is the one place that answers "where did this
 * order go", for the Orders list, the invoice screen and the invoice PDF.
 *
 * Statements by location (phase 2 of sub-accounts) are NOT built yet; they
 * will group by the same thing.
 */

import type { Queryable } from '../db/index.ts';

/**
 * As SQL, over `o` (customer_orders), `c` (its customer) and `ca` (its extra
 * address, LEFT JOINed on o.address_id). Collections and counter sales go
 * nowhere: all three come back null.
 *   deliver_label    the extra address's name, else the main address's own
 *                    optional name (customers.address_label), else null
 *   deliver_address  the street address
 *   deliver_main     true when it goes to the main address
 */
export const DELIVER_TO_SQL = `
  CASE WHEN o.delivery_mode = 'Delivery' THEN
    CASE WHEN ca.id IS NOT NULL THEN NULLIF(btrim(ca.label), '') ELSE NULLIF(btrim(c.address_label), '') END
  END AS deliver_label,
  CASE WHEN o.delivery_mode = 'Delivery' THEN
    CASE WHEN ca.id IS NOT NULL
      THEN NULLIF(concat_ws(', ', NULLIF(btrim(ca.address_line1), ''), NULLIF(btrim(ca.address_line2), ''),
                            NULLIF(btrim(ca.city), '')), '')
      ELSE NULLIF(btrim(c.delivery_address), '') END
  END AS deliver_address,
  CASE WHEN o.delivery_mode = 'Delivery' THEN ca.id IS NULL END AS deliver_main`;

/** One place an invoice's deliveries went to, with the orders that went there. */
export interface ShipPlace {
  label: string | null;
  address: string | null;
  /** The customer's main address (not one of the extra ones). */
  main: boolean;
  orderIds: string[];
}

/**
 * The places an invoice's delivery orders went to: the orders linked to it,
 * plus the orders its lines came from (a weekly / monthly invoice carries
 * each delivery as its own lines). Main address first, then by name.
 * Empty for a collection, a counter sale, an opening balance or a credit
 * note: the caller keeps the main address then, as before.
 */
export async function invoiceShipTo(db: Queryable, invoiceId: string): Promise<ShipPlace[]> {
  const rows = await db.query<{
    order_id: string; deliver_label: string | null; deliver_address: string | null; deliver_main: boolean;
    place_key: string;
  }>(
    `SELECT o.id AS order_id, ${DELIVER_TO_SQL}, COALESCE(o.address_id::text, 'main') AS place_key
       FROM customer_orders o
       JOIN customers c ON c.id = o.customer_id
       LEFT JOIN customer_addresses ca ON ca.id = o.address_id
      WHERE o.delivery_mode = 'Delivery'
        AND o.id IN (SELECT io.order_id FROM invoice_orders io WHERE io.invoice_id = $1
                     UNION
                     SELECT li.order_id FROM invoice_line_items li
                      WHERE li.invoice_id = $1 AND li.order_id IS NOT NULL)
      ORDER BY (o.address_id IS NOT NULL), ca.label, o.order_number`, [invoiceId],
  );
  const byKey = new Map<string, ShipPlace>();
  for (const r of rows) {
    const had = byKey.get(r.place_key);
    if (had) { had.orderIds.push(r.order_id); continue; }
    byKey.set(r.place_key, {
      label: r.deliver_label, address: r.deliver_address, main: !!r.deliver_main, orderIds: [r.order_id],
    });
  }
  return [...byKey.values()];
}

/** "Alti, 1 Belmont Road"; just the address with no name; the name alone with no address. */
export function placeLine(p: { label: string | null; address: string | null; main?: boolean }): string {
  const label = p.label?.trim() || '';
  const address = p.address?.trim() || '';
  if (label && address) return `${label}, ${address}`;
  return label || address || (p.main ? 'Main address' : 'Address not on file');
}

/** The short name to tag an invoice line with when an invoice covers several places. */
export function placeTag(p: { label: string | null; address: string | null; main?: boolean }): string {
  return p.label?.trim() || p.address?.trim() || (p.main ? 'Main address' : 'Other address');
}

/* ------------------------------------------------------------------ */
/* Statements by location (7 Dec 2026)                                 */
/* ------------------------------------------------------------------ */

/** The main address. */
export const PLACE_MAIN = 'main';
/** A weekly / monthly invoice raised before the account was kept by location, covering more than one. */
export const PLACE_SEVERAL = 'several';
/** Money on the account and not against any invoice, and credit not tied to one location. */
export const PLACE_ACCOUNT = 'account';

export interface Place {
  /** 'main', 'several', 'account', or the extra address's id. */
  key: string;
  name: string;
  address: string | null;
  contact: string | null;
  /** Where this location's own statement goes; null = the account's email. */
  email: string | null;
}

export interface AccountPlaces {
  places: Map<string, Place>;
  /** Invoice or credit note id -> place key. */
  placeOf: Map<string, string>;
}

/**
 * Which location every invoice and credit note on the account belongs to.
 *   Invoice      where its delivery orders went: one address -> that one;
 *                more than one -> 'several'; none (a collection, a counter
 *                sale, a QuickBooks opening balance) -> the main address.
 *   Credit note  the location of the invoice it is against (or was first
 *                applied to); against the account -> 'account'.
 * Payments follow the invoice they were applied to (statement code).
 */
export async function accountPlaces(db: Queryable, customerId: string): Promise<AccountPlaces> {
  const c = await db.one<{
    address_label: string | null; delivery_address: string | null; contact_person: string | null;
  }>(`SELECT address_label, delivery_address, contact_person FROM customers WHERE id = $1`, [customerId]);
  const places = new Map<string, Place>();
  places.set(PLACE_MAIN, {
    key: PLACE_MAIN, name: c.address_label?.trim() || 'Main address',
    address: c.delivery_address?.trim() || null, contact: c.contact_person?.trim() || null, email: null,
  });
  const extras = await db.query<{
    id: string; label: string; address_line1: string | null; address_line2: string | null; city: string | null;
    contact_person: string | null; statement_email: string | null;
  }>(
    `SELECT id, label, address_line1, address_line2, city, contact_person, statement_email
       FROM customer_addresses WHERE customer_id = $1 ORDER BY label`, [customerId]);
  for (const a of extras) {
    const address = [a.address_line1, a.address_line2, a.city].map((x) => (x ?? '').trim()).filter(Boolean).join(', ');
    places.set(a.id, {
      key: a.id, name: a.label?.trim() || 'Other address', address: address || null,
      contact: a.contact_person?.trim() || null, email: a.statement_email?.trim() || null,
    });
  }
  places.set(PLACE_SEVERAL, { key: PLACE_SEVERAL, name: 'More than one location', address: null, contact: null, email: null });
  places.set(PLACE_ACCOUNT, { key: PLACE_ACCOUNT, name: 'On the account', address: null, contact: null, email: null });

  const placeOf = new Map<string, string>();
  const inv = await db.query<{ id: string; keys: string[] | null }>(
    `WITH x AS (
       SELECT io.invoice_id, io.order_id FROM invoice_orders io JOIN invoices i ON i.id = io.invoice_id
        WHERE i.customer_id = $1
       UNION
       SELECT li.invoice_id, li.order_id FROM invoice_line_items li JOIN invoices i ON i.id = li.invoice_id
        WHERE i.customer_id = $1 AND li.order_id IS NOT NULL
     )
     SELECT i.id,
            (SELECT array_agg(DISTINCT COALESCE(o.address_id::text, 'main'))
               FROM x JOIN customer_orders o ON o.id = x.order_id
              WHERE x.invoice_id = i.id AND o.delivery_mode = 'Delivery') AS keys
       FROM invoices i WHERE i.customer_id = $1 AND NOT i.is_credit_note`, [customerId]);
  for (const r of inv) {
    const keys = (r.keys ?? []).map((k) => (places.has(k) ? k : PLACE_MAIN));
    const distinct = [...new Set(keys)];
    placeOf.set(r.id, distinct.length === 0 ? PLACE_MAIN : distinct.length === 1 ? distinct[0] : PLACE_SEVERAL);
  }
  const notes = await db.query<{ id: string; target: string | null }>(
    `SELECT i.id, COALESCE(i.linked_invoice_id,
              (SELECT a.invoice_id FROM credit_applications a WHERE a.credit_note_id = i.id
                ORDER BY a.created_at LIMIT 1)) AS target
       FROM invoices i WHERE i.customer_id = $1 AND i.is_credit_note`, [customerId]);
  for (const r of notes) placeOf.set(r.id, (r.target && placeOf.get(r.target)) || PLACE_ACCOUNT);
  return { places, placeOf };
}

/** Main address first, then the other addresses by name, then the two catch-alls. */
export function placeOrder(a: Place, b: Place): number {
  const rank = (p: Place) => (p.key === PLACE_MAIN ? 0 : p.key === PLACE_SEVERAL ? 2 : p.key === PLACE_ACCOUNT ? 3 : 1);
  return rank(a) - rank(b) || a.name.localeCompare(b.name);
}
