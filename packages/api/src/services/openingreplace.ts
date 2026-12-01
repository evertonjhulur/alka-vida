/**
 * Replace a customer's QuickBooks opening balances (Everton, 30 Nov 2026).
 *
 * At go-live each customer's open QuickBooks invoices came across as opening
 * lines (OB-<QuickBooks number>, services/imports.ts). When the office
 * reconciles a customer in QuickBooks, the reconciled open-invoice list
 * REPLACES those lines; everything raised in the app since go-live, and every
 * payment, stays as the app has it. Disputes are sorted in QuickBooks.
 *
 * Against the list, each of the customer's live opening lines is
 *   - kept      : OB-<number> is on the list at the same date and amount;
 *   - changed   : OB-<number> is on the list, but the date or amount differs;
 *   - voided    : not on the list (paid in QuickBooks, or a line that was
 *                 standing in for another number);
 * and each list invoice with no OB-<number> line yet is added.
 *
 * Money: payments and credit sitting on lines that change or go are taken
 * off them first, then everything on the account goes on the open invoices
 * oldest first (the office's usual rule). The balance owed moves only by the
 * difference in the QuickBooks figures.
 *
 * Administrators only. Run with dryRun first to see what it will do.
 */

import type { Db, Queryable } from '../db/index.ts';
import type { Actor } from './core.ts';
import { audit, num, requireRole, termsDays } from './core.ts';
import { RuleViolation } from '@alka/shared';
import { applyOnAccountOldestFirst } from './payments.ts';
import { applyCreditAcrossTx } from './creditapply.ts';

export interface ReplaceItem {
  /** The QuickBooks invoice number. */
  reference: string;
  /** yyyy-mm-dd */
  date: string;
  dueDate?: string | null;
  /** The QuickBooks invoice total, for the note (optional). */
  amountCents?: number | null;
  /** What is still open on it in QuickBooks. */
  openCents: number;
}

export interface ReplaceInput {
  items: ReplaceItem[];
  /** The date the list is as of (yyyy-mm-dd). */
  asOf: string;
  /** Anything to add to the reason kept in the history. */
  note?: string | null;
  dryRun?: boolean;
}

export interface ReplaceRow {
  reference: string;
  number: string;
  date: string;
  dueDate: string;
  openCents: number;
  amountCents: number | null;
  action: 'keep' | 'change' | 'add';
  was: { date: string; openCents: number } | null;
}

export interface ReplaceVoid {
  number: string;
  reference: string | null;
  date: string;
  openCents: number;
  paidCents: number;
}

export interface ReplaceResult {
  dryRun: boolean;
  customerName: string;
  asOf: string;
  rows: ReplaceRow[];
  voids: ReplaceVoid[];
  /** Payments and credit taken off lines that change or go, to be put back oldest first. */
  releasedCents: number;
  /** Money on their account now that is not against any invoice. */
  onAccountCents: number;
  balanceBeforeCents: number;
  balanceAfterCents: number;
  listTotalCents: number;
  warnings: string[];
  /** After applying: where the money went. */
  applied?: Array<{ invoiceNumber: string; appliedCents: number }>;
}

const money = (c: number) => `J$${(c / 100).toLocaleString('en-JM', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const isDay = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));

function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
}

interface Line {
  id: string; invoice_number: string; invoice_date: string; due_date: string | null;
  grand_total_cents: number; opening_reference: string | null; paid_cents: number; created_at: string;
}

async function openingLines(t: Queryable, customerId: string, lock: boolean): Promise<Line[]> {
  return t.query<Line>(
    `SELECT i.id, i.invoice_number, i.invoice_date::text AS invoice_date, i.due_date::text AS due_date,
            i.grand_total_cents, i.opening_reference, l.amount_paid_cents AS paid_cents, i.created_at::text AS created_at
     FROM invoices i JOIN invoice_ledger l ON l.invoice_id = i.id
     WHERE i.customer_id = $1 AND i.is_opening_balance AND NOT i.is_credit_note AND i.lifecycle <> 'Cancelled'
       AND NOT EXISTS (SELECT 1 FROM invoice_line_items x WHERE x.invoice_id = i.id)
     ORDER BY i.invoice_date, i.invoice_number
     ${lock ? 'FOR UPDATE OF i' : ''}`, [customerId],
  );
}

/** The list, tidied and checked. */
function cleanItems(items: unknown): ReplaceItem[] {
  if (!Array.isArray(items) || items.length === 0) {
    throw new RuleViolation('the list has no invoices in it - to clear every QuickBooks balance, void the lines instead');
  }
  if (items.length > 2000) throw new RuleViolation('that list is too long for one customer');
  const seen = new Set<string>();
  return items.map((raw, i) => {
    const it = (raw ?? {}) as Record<string, unknown>;
    const reference = String(it.reference ?? '').trim().replace(/^#/, '');
    const where = `row ${i + 1}${reference ? ` (${reference})` : ''}`;
    if (!reference) throw new RuleViolation(`${where} has no QuickBooks invoice number`);
    if (!/^[A-Za-z0-9-]{1,30}$/.test(reference)) throw new RuleViolation(`${where}: "${reference}" is not an invoice number`);
    if (seen.has(reference.toLowerCase())) throw new RuleViolation(`invoice ${reference} is on the list twice`);
    seen.add(reference.toLowerCase());
    if (!isDay(it.date)) throw new RuleViolation(`${where} has no date the app can read`);
    if (it.dueDate !== undefined && it.dueDate !== null && it.dueDate !== '' && !isDay(it.dueDate)) {
      throw new RuleViolation(`${where} has a due date the app cannot read`);
    }
    const open = Math.round(Number(it.openCents));
    if (!Number.isSafeInteger(open) || open <= 0) {
      throw new RuleViolation(`${where}: what is still open must be more than nothing (a paid invoice is left off the list)`);
    }
    const amt = it.amountCents === undefined || it.amountCents === null || it.amountCents === '' ? null : Math.round(Number(it.amountCents));
    if (amt !== null && (!Number.isSafeInteger(amt) || amt < open)) {
      throw new RuleViolation(`${where}: the invoice total is less than what is still open on it`);
    }
    return { reference, date: it.date, dueDate: isDay(it.dueDate) ? it.dueDate : null, amountCents: amt, openCents: open };
  });
}

const noteFor = (ref: string, open: number, amount: number | null) =>
  `Opening balance brought across from QuickBooks invoice ${ref}`
  + (amount !== null && amount !== open ? ` (invoice total ${money(amount)}, ${money(open)} still open)` : '') + '.';

async function plan(t: Queryable, customerId: string, input: ReplaceInput, lock: boolean) {
  const cust = await t.maybeOne<{ name: string; is_walk_in: boolean; payment_terms: string | null }>(
    `SELECT name, is_walk_in, payment_terms FROM customers WHERE id = $1`, [customerId]);
  if (!cust) throw new RuleViolation('that customer no longer exists');
  if (cust.is_walk_in) throw new RuleViolation('a walk-in record has no QuickBooks balances');
  if (!isDay(input.asOf)) throw new RuleViolation('choose the date the QuickBooks list is as of');
  const items = cleanItems(input.items);
  const lines = await openingLines(t, customerId, lock);

  // Their QuickBooks lines' usual days to pay, for new lines with no due date.
  const offsets = lines.filter((l) => l.due_date).map((l) => daysBetween(l.invoice_date, l.due_date!));
  const counts = new Map<number, number>();
  for (const o of offsets) counts.set(o, (counts.get(o) ?? 0) + 1);
  const usual = offsets.length
    ? [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0]
    : termsDays(cust.payment_terms);

  const warnings: string[] = [];
  const rows: ReplaceRow[] = [];
  const used = new Set<string>();
  const taken = new Set<string>();
  for (const it of items) {
    const want = `OB-${it.reference}`;
    const line = lines.find((l) => l.invoice_number.toLowerCase() === want.toLowerCase());
    if (line) {
      used.add(line.id);
      const was = { date: line.invoice_date, openCents: num(line.grand_total_cents) };
      const same = was.date === it.date && was.openCents === it.openCents && (line.opening_reference ?? '') === it.reference;
      const due = it.dueDate
        ?? (line.due_date ? addDays(it.date, daysBetween(line.invoice_date, line.due_date)) : addDays(it.date, usual));
      rows.push({
        reference: it.reference, number: line.invoice_number, date: it.date, dueDate: due,
        openCents: it.openCents, amountCents: it.amountCents ?? null,
        action: same && (!it.dueDate || it.dueDate === line.due_date) ? 'keep' : 'change', was,
      });
      continue;
    }
    // A new line. OB-<number> may already exist (a voided one): then -2, -3 ...
    let number = want; let n = 1;
    while (taken.has(number.toLowerCase())
      || await t.maybeOne(`SELECT 1 FROM invoices WHERE lower(invoice_number) = lower($1)`, [number])) {
      n += 1; number = `${want}-${n}`;
    }
    taken.add(number.toLowerCase());
    if (number !== want) warnings.push(`${want} was used before (now void), so invoice ${it.reference} comes in as ${number}`);
    rows.push({
      reference: it.reference, number, date: it.date, dueDate: it.dueDate ?? addDays(it.date, usual),
      openCents: it.openCents, amountCents: it.amountCents ?? null, action: 'add', was: null,
    });
  }
  const voids: ReplaceVoid[] = lines.filter((l) => !used.has(l.id)).map((l) => ({
    number: l.invoice_number, reference: l.opening_reference, date: l.invoice_date,
    openCents: num(l.grand_total_cents), paidCents: num(l.paid_cents),
  }));
  for (const v of voids) {
    if (v.reference && items.some((i) => i.reference === v.reference)) {
      warnings.push(`${v.number} was standing in for QuickBooks ${v.reference}: it is voided and ${v.reference} comes in under its own number`);
    }
  }
  const changing = rows.filter((r) => r.action === 'change');
  const releasedCents = voids.reduce((s, v) => s + v.paidCents, 0)
    + changing.reduce((s, r) => s + num(lines.find((l) => l.invoice_number === r.number)?.paid_cents), 0);

  const bal = await t.maybeOne<{ b: number }>(
    `SELECT COALESCE(balance_cents, 0) AS b FROM customer_balances WHERE customer_id = $1`, [customerId]);
  const before = num(bal?.b);
  const removed = voids.reduce((s, v) => s + v.openCents, 0) + changing.reduce((s, r) => s + (r.was?.openCents ?? 0), 0);
  const added = rows.filter((r) => r.action !== 'keep').reduce((s, r) => s + r.openCents, 0);
  const onAccount = await t.one<{ c: number }>(
    `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS c FROM payments p
     WHERE p.customer_id = $1 AND p.invoice_id IS NULL AND p.status = 'Confirmed' AND NOT p.is_reversal AND p.amount_cents > 0
       AND NOT EXISTS (SELECT 1 FROM payments r WHERE r.reverses_payment_id = p.id)`, [customerId]);

  const result: ReplaceResult = {
    dryRun: true, customerName: cust.name, asOf: input.asOf, rows, voids,
    releasedCents, onAccountCents: num(onAccount.c),
    balanceBeforeCents: before, balanceAfterCents: before - removed + added,
    listTotalCents: items.reduce((s, i) => s + i.openCents, 0), warnings,
  };
  return { result, lines, items };
}

export async function replaceOpeningBalances(
  db: Db, actor: Actor, customerId: string, input: ReplaceInput,
): Promise<ReplaceResult> {
  requireRole(actor, 'admin');
  if (input.dryRun) return (await plan(db, customerId, input, false)).result;

  return db.tx(async (t) => {
    const { result, lines } = await plan(t, customerId, input, true);
    const why = `Replaced by the reconciled QuickBooks open-invoice list as at ${input.asOf}`
      + (String(input.note ?? '').trim() ? `: ${String(input.note).trim()}` : '');
    const lineOf = (number: string) => lines.find((l) => l.invoice_number === number)!;

    // 1. Money off the lines that change or go.
    const touched = [
      ...result.voids.map((v) => lineOf(v.number)),
      ...result.rows.filter((r) => r.action === 'change').map((r) => lineOf(r.number)),
    ];
    for (const l of touched) {
      const moved = await t.query<{ id: string; amount_cents: number; receipt_number: string | null }>(
        `UPDATE payments SET invoice_id = NULL WHERE invoice_id = $1 RETURNING id, amount_cents, receipt_number`, [l.id]);
      for (const p of moved) {
        await audit(t, actor, 'adjust', 'Payment', p.id, p.receipt_number ?? p.id, {
          movedToCredit: true, from: l.invoice_number, amountCents: num(p.amount_cents), reason: why,
        });
      }
      const credits = await t.query<{ id: string; amount_cents: number }>(
        `DELETE FROM credit_applications WHERE invoice_id = $1 RETURNING id, amount_cents`, [l.id]);
      if (credits.length) {
        await audit(t, actor, 'update', 'Invoice', l.id, l.invoice_number, {
          creditUnapplied: credits.reduce((s, c) => s + num(c.amount_cents), 0), reason: why,
        });
      }
    }

    // 2. Lines not on the list are voided.
    for (const v of result.voids) {
      const l = lineOf(v.number);
      await t.query(
        `UPDATE invoices SET lifecycle = 'Cancelled', updated_at = now(),
                notes = concat_ws(E'\\n', NULLIF(notes, ''), $2::text) WHERE id = $1`,
        [l.id, `Voided by ${actor.name}: not on the reconciled QuickBooks list as at ${input.asOf}`]);
      await audit(t, actor, 'update', 'Invoice', l.id, l.invoice_number, {
        lifecycle: 'Cancelled', voided: true, reason: why, quickbooks: l.opening_reference,
      });
    }

    // 3. Lines on the list with a different date or amount.
    for (const r of result.rows.filter((x) => x.action === 'change')) {
      const l = lineOf(r.number);
      await t.query(
        `UPDATE invoices SET invoice_date = $2::date, due_date = $3::date, subtotal_cents = $4, grand_total_cents = $4,
                gct_cents = 0, discount_amount_cents = 0, discount_percent = 0, discount_fixed_cents = 0,
                opening_reference = $5, notes = $6, updated_at = now()
         WHERE id = $1`,
        [l.id, r.date, r.dueDate, r.openCents, r.reference, noteFor(r.reference, r.openCents, r.amountCents)]);
      await audit(t, actor, 'update', 'Invoice', l.id, l.invoice_number, {
        reason: why, quickbooks: r.reference,
        before: { invoiceDate: l.invoice_date, dueDate: l.due_date, grandTotalCents: num(l.grand_total_cents) },
        after: { invoiceDate: r.date, dueDate: r.dueDate, grandTotalCents: r.openCents },
      });
    }

    // 4. List invoices not in the app yet.
    for (const r of result.rows.filter((x) => x.action === 'add')) {
      const inv = await t.one<{ id: string }>(
        `INSERT INTO invoices
           (invoice_number, invoice_date, due_date, sent_date, customer_id, lifecycle,
            subtotal_cents, gct_cents, grand_total_cents, is_opening_balance, opening_reference, notes)
         VALUES ($1,$2,$3,$2,$4,'Sent',$5,0,$5,true,$6,$7) RETURNING id`,
        [r.number, r.date, r.dueDate, customerId, r.openCents, r.reference, noteFor(r.reference, r.openCents, r.amountCents)]);
      await audit(t, actor, 'create', 'Invoice', inv.id, r.number, {
        openingBalance: true, quickbooks: r.reference, amountCents: r.openCents, reason: why,
      });
    }

    // 5. Money on the account goes on the open invoices, oldest first; then unused credit notes.
    const applied = await applyOnAccountOldestFirst(t, actor, customerId);
    await applyCreditAcrossTx(t, actor, { customerId, quiet: true });

    const after = await t.maybeOne<{ b: number }>(
      `SELECT COALESCE(balance_cents, 0) AS b FROM customer_balances WHERE customer_id = $1`, [customerId]);
    await audit(t, actor, 'update', 'Customer', customerId, result.customerName, {
      openingBalancesReplaced: true, asOf: input.asOf, reason: why,
      kept: result.rows.filter((r) => r.action === 'keep').map((r) => r.number),
      changed: result.rows.filter((r) => r.action === 'change').map((r) => r.number),
      added: result.rows.filter((r) => r.action === 'add').map((r) => r.number),
      voided: result.voids.map((v) => v.number),
      balanceBeforeCents: result.balanceBeforeCents, balanceAfterCents: num(after?.b),
      summary: `QuickBooks opening balances for ${result.customerName} replaced from the list as at ${input.asOf}: `
        + `balance ${money(result.balanceBeforeCents)} → ${money(num(after?.b))}.`,
    });
    return { ...result, dryRun: false, balanceAfterCents: num(after?.b), applied };
  });
}
