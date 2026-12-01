/**
 * The Complimentary report as a printable PDF (Everton, 24 Nov 2026): by
 * customer, then every line itemized. Same look as the End of day PDF.
 */

import PDFDocument from 'pdfkit';
import type { Queryable } from '../db/index.ts';
import { complimentaryReport } from './complimentary.ts';
import { qtyWords } from './documents.ts';

const BLUE = '#0E76BC';
const INK = '#1F2937';
const SOFT = '#4B5563';
const MUTED = '#6B7280';
const RULE = '#C9D3DD';
const HEAD_BG = '#EAF3FB';
const R = 'Helvetica';
const B = 'Helvetica-Bold';
const L = 36;
const W = 540;
const BOTTOM = 750;

const cash = (cents: number) => {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  return `${neg ? '-' : ''}$${Math.floor(abs / 100).toLocaleString('en-JM')}.${String(abs % 100).padStart(2, '0')}`;
};
const dayWords = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const short = (n: string) => n.replace(/^Alka Vida\s+/i, '');

type Col = { label: string; w: number; right?: boolean };

export async function renderComplimentaryPdf(
  db: Queryable, from: string | null, to: string | null, customerId: string | null = null,
): Promise<{ filename: string; pdf: Buffer }> {
  const r = await complimentaryReport(db, from, to, customerId);
  const forWhom = customerId ? (r.byCustomer[0]?.customer
    ?? (await db.maybeOne<{ name: string }>(`SELECT name FROM customers WHERE id = $1`, [customerId]))?.name ?? null) : null;
  const doc = new PDFDocument({ size: 'LETTER', margin: L, bufferPages: true });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const finished = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const period = from && to ? (from === to ? dayWords(from) : `${dayWords(from)} to ${dayWords(to)}`)
    : from ? `From ${dayWords(from)}` : to ? `Up to ${dayWords(to)}` : 'All dates';

  let y = 36;
  doc.font(R).fontSize(8).fillColor(MUTED).text(`Alka Vida · printed ${new Date().toLocaleString('en-GB', { timeZone: 'America/Jamaica', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`,
    L + W - 220, 40, { width: 220, align: 'right' });
  doc.font(B).fontSize(17).fillColor(BLUE).text(forWhom ? `Complimentary water: ${forWhom}` : 'Complimentary water', L, y);
  doc.font(R).fontSize(10).fillColor(SOFT).text(period, L, doc.y + 2);
  y = doc.y + 16;

  const need = (h: number) => { if (y + h > BOTTOM) { doc.addPage(); y = 40; } };
  const heading = (t: string) => {
    need(40);
    doc.font(B).fontSize(12).fillColor(BLUE).text(t, L, y);
    y = doc.y + 4;
    doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.8).strokeColor(BLUE).stroke();
    y += 6;
  };
  const line = (label: string, value: string, bold = false) => {
    need(16);
    doc.font(bold ? B : R).fontSize(9.5).fillColor(INK).text(label, L, y, { width: W - 140 });
    doc.text(value, L + W - 140, y, { width: 140, align: 'right' });
    y += 15;
  };
  const note = (t: string) => {
    need(14);
    doc.font(R).fontSize(8).fillColor(MUTED).text(t, L, y, { width: W });
    y = doc.y + 6;
  };
  const table = (cols: Col[], rows: string[][], total?: string[]) => {
    const head = () => {
      doc.save().rect(L, y, W, 16).fill(HEAD_BG).restore();
      let x = L;
      doc.font(B).fontSize(7.5).fillColor(INK);
      for (const c of cols) { doc.text(c.label, x + 3, y + 4, { width: c.w - 6, align: c.right ? 'right' : 'left' }); x += c.w; }
      y += 16;
    };
    need(34); head();
    const draw = (cells: string[], bold: boolean) => {
      doc.font(bold ? B : R).fontSize(8);
      const h = Math.max(...cols.map((c, i) => doc.heightOfString(cells[i] ?? '', { width: c.w - 6 }))) + 6;
      if (y + h > BOTTOM) { doc.addPage(); y = 40; head(); }
      let x = L;
      doc.fillColor(INK);
      cols.forEach((c, i) => { doc.font(bold ? B : R).fontSize(8).text(cells[i] ?? '', x + 3, y + 3, { width: c.w - 6, align: c.right ? 'right' : 'left' }); x += c.w; });
      y += h;
      doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.4).strokeColor(RULE).stroke();
    };
    for (const row of rows) draw(row, false);
    if (total) draw(total, true);
    y += 8;
  };

  const t = r.totals;
  heading('Summary');
  line(`Complimentary water given (${t.items} line${t.items === 1 ? '' : 's'}, ${t.customers} customer${t.customers === 1 ? '' : 's'}), value before GCT`, cash(t.valueCents), true);
  line('Within allowances (FOC)', cash(t.allowanceValueCents));
  line('One-offs and giveaways', cash(t.oneOffValueCents));
  line(`Material cost${t.uncosted ? ' (some products have no recipe costed)' : ''}`, cash(t.costCents));
  if (t.waitingOrders) line(`Waiting for an administrator (${t.waitingOrders} order${t.waitingOrders === 1 ? '' : 's'}), not counted`, cash(t.waitingValueCents));
  note('Value is what the water would have cost the customer at their own price, before GCT. Complimentary water is not a sale.');

  if (r.byReason.length) {
    table([{ label: 'Kind / reason', w: 300 }, { label: 'Lines', w: 100, right: true }, { label: 'Value', w: 140, right: true }],
      r.byReason.map((g) => [g.reason, String(g.items), cash(g.valueCents)]));
  }

  heading('By customer');
  if (r.byCustomer.length) {
    table([{ label: 'Customer', w: 260 }, { label: 'Lines', w: 70, right: true }, { label: 'Value', w: 105, right: true }, { label: 'Material cost', w: 105, right: true }],
      r.byCustomer.map((c) => [c.customer, String(c.items), cash(c.valueCents), cash(c.costCents) + (c.uncosted ? '*' : '')]),
      ['Total', String(t.items), cash(t.valueCents), cash(t.costCents)]);
    if (t.uncosted) note('* part of it has no material cost: a product with no recipe costed.');
  } else note('No complimentary water went out in this period.');

  if (r.items.length) {
    heading('Itemized');
    table([
      { label: 'Date', w: 56 }, { label: 'Customer', w: 92 }, { label: 'Order / invoice', w: 70 }, { label: 'What', w: 82 },
      { label: 'Kind / reason', w: 112 }, { label: 'Approved', w: 72 }, { label: 'Value', w: 56, right: true },
    ], r.items.map((it) => [
      dayWords(it.date), it.customer, [it.orderNumber, it.invoiceNumber].filter(Boolean).join('\n'),
      `${qtyWords(it.bottlesPerCase, it.cases, it.bottles)} ${short(it.product)}`,
      it.kind === 'Allowance' ? `Allowance${it.reason ? `: ${it.reason}` : ''}` : (it.reason || 'One-off'),
      it.approvedBy ?? '-', cash(it.valueCents),
    ]), ['', `${r.items.length} line${r.items.length === 1 ? '' : 's'}`, '', '', '', '', cash(t.valueCents)]);
  }

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font(R).fontSize(7.5).fillColor(MUTED)
      .text(`Complimentary water · ${period} · page ${i + 1} of ${range.count}`, L, 762, { width: W, align: 'right', lineBreak: false });
  }
  doc.end();
  const tag = from && to ? (from === to ? from : `${from}-to-${to}`) : 'all';
  return { filename: `complimentary-${tag}.pdf`, pdf: await finished };
}
