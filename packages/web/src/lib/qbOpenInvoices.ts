/**
 * A QuickBooks "open invoices" list (Everton, 30 Nov 2026: the reconciled
 * Rubis and MOH lists), read into the lines that replace a customer's
 * QuickBooks opening balances.
 *
 * The export has a title line or two, then a header row - Date, Type, No.,
 * Customer, Memo, [Balance,] Amount, Status - then one row per invoice.
 * Where there is a Balance column it is what is still open; without one the
 * Amount is.
 */

import { centsFrom, headerKey, isoFrom, type Table } from './sheetfile.ts';

export interface QbOpenInvoice {
  reference: string;
  date: string;
  openCents: number;
  amountCents: number | null;
}

export interface QbList {
  items: QbOpenInvoice[];
  /** The customer names on the list (should be one). */
  customers: string[];
  /** Rows left out, in words (payments, credits, totals). */
  skipped: string[];
  errors: string[];
}

const pick = (keys: string[], ...want: string[]) => keys.findIndex((k) => want.includes(k));

export function readQbOpenInvoices(sheets: Record<string, Table>): QbList {
  const out: QbList = { items: [], customers: [], skipped: [], errors: [] };
  for (const table of Object.values(sheets)) {
    const h = table.findIndex((row) => {
      const keys = row.map(headerKey);
      return keys.includes('date') && (keys.includes('no') || keys.includes('num') || keys.includes('number') || keys.includes('invoiceno'));
    });
    if (h < 0) continue;
    const keys = table[h].map(headerKey);
    const col = {
      date: pick(keys, 'date', 'invoicedate'),
      type: pick(keys, 'type', 'transactiontype'),
      no: pick(keys, 'no', 'num', 'number', 'invoiceno'),
      customer: pick(keys, 'customer', 'name', 'customerfullname'),
      balance: pick(keys, 'balance', 'openbalance', 'openamount'),
      amount: pick(keys, 'amount', 'total', 'invoiceamount'),
      due: pick(keys, 'duedate'),
    };
    if (col.balance < 0 && col.amount < 0) {
      out.errors.push('The list has no Balance or Amount column.');
      return out;
    }
    const customers = new Set<string>();
    for (let i = h + 1; i < table.length; i++) {
      const row = table[i];
      const cell = (n: number) => (n >= 0 ? String(row[n] ?? '').trim() : '');
      const ref = cell(col.no);
      const first = String(row.find((x) => String(x ?? '').trim() !== '') ?? '').trim();
      if (!ref) {
        if (first && !/^total/i.test(first)) out.skipped.push(`Row ${i + 1} ("${first}") has no invoice number`);
        continue;
      }
      const type = cell(col.type);
      if (type && !/^invoice$/i.test(type)) { out.skipped.push(`${type} ${ref}`); continue; }
      const date = isoFrom(cell(col.date), true);
      const open = centsFrom(cell(col.balance >= 0 ? col.balance : col.amount));
      const amount = col.amount >= 0 ? centsFrom(cell(col.amount)) : NaN;
      if (!date) { out.errors.push(`Invoice ${ref}: the date "${cell(col.date)}" could not be read.`); continue; }
      if (!Number.isFinite(open)) { out.errors.push(`Invoice ${ref}: the amount could not be read.`); continue; }
      if (open <= 0) { out.skipped.push(`Invoice ${ref} (nothing open on it)`); continue; }
      if (cell(col.customer)) customers.add(cell(col.customer));
      out.items.push({
        reference: ref.replace(/^#/, ''), date, openCents: open,
        amountCents: Number.isFinite(amount) && amount >= open ? amount : null,
      });
    }
    out.customers = [...customers];
    return out;
  }
  out.errors.push('No list of invoices was found: the file needs a row of headings with Date and No.');
  return out;
}
