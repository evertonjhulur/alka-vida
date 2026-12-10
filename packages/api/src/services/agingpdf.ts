/**
 * Aged receivables as a printable PDF (Everton, 10 Dec 2026): as at any day,
 * QuickBooks columns. "All" prints the summary by customer and then every
 * open invoice by customer; one age column prints just its invoices.
 * Landscape, same look as the Payments and Complimentary PDFs.
 */

import PDFDocument from 'pdfkit';
import type { Queryable } from '../db/index.ts';
import { AGE_ORDER, AGE_WORDS, agingSchedule, type AgeBucket } from './aging.ts';

const BLUE = '#0E76BC';
const INK = '#1F2937';
const SOFT = '#4B5563';
const MUTED = '#6B7280';
const RULE = '#C9D3DD';
const HEAD_BG = '#EAF3FB';
const R = 'Helvetica';
const B = 'Helvetica-Bold';
const L = 36;
const W = 720;
const BOTTOM = 556;

const cash = (cents: number) => {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  return `${neg ? '-' : ''}$${Math.floor(abs / 100).toLocaleString('en-JM')}.${String(abs % 100).padStart(2, '0')}`;
};
const dash = (cents: number) => (cents ? cash(cents) : '-');
const longDay = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

type Col = { label: string; w: number; right?: boolean };

export async function renderAgingPdf(
  db: Queryable, asAt: string | null, age: AgeBucket | 'all',
): Promise<{ filename: string; pdf: Buffer }> {
  const r = await agingSchedule(db, asAt);
  const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margin: L, bufferPages: true });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const finished = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const asOfWords = `As at ${longDay(r.asOf)}`;
  const title = age === 'all' ? 'Aged receivables' : `Aged receivables: ${AGE_WORDS[age]}${age === 'current' ? '' : ' days past due'}`;

  let y = 36;
  doc.font(R).fontSize(8).fillColor(MUTED).text(`Alka Vida · printed ${new Date().toLocaleString('en-GB', { timeZone: 'America/Jamaica', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`,
    L + W - 220, 40, { width: 220, align: 'right' });
  doc.font(B).fontSize(17).fillColor(BLUE).text(title, L, y);
  doc.font(R).fontSize(10).fillColor(SOFT).text(asOfWords, L, doc.y + 2);
  y = doc.y + 14;

  const need = (h: number) => { if (y + h > BOTTOM) { doc.addPage(); y = 40; } };
  const heading = (t: string) => {
    need(40);
    doc.font(B).fontSize(12).fillColor(BLUE).text(t, L, y);
    y = doc.y + 4;
    doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.8).strokeColor(BLUE).stroke();
    y += 6;
  };
  const note = (t: string) => {
    need(14);
    doc.font(R).fontSize(8).fillColor(MUTED).text(t, L, y, { width: W });
    y = doc.y + 6;
  };
  const table = (cols: Col[], rows: Array<{ cells: string[]; bold?: boolean; shade?: boolean }>) => {
    const head = () => {
      doc.save().rect(L, y, W, 16).fill(HEAD_BG).restore();
      let x = L;
      doc.font(B).fontSize(7.5).fillColor(INK);
      for (const c of cols) { doc.text(c.label, x + 3, y + 4, { width: c.w - 6, align: c.right ? 'right' : 'left' }); x += c.w; }
      y += 16;
    };
    need(34); head();
    for (const row of rows) {
      doc.font(row.bold ? B : R).fontSize(8);
      const h = Math.max(...cols.map((c, i) => doc.heightOfString(row.cells[i] ?? '', { width: c.w - 6 }))) + 6;
      if (y + h > BOTTOM) { doc.addPage(); y = 40; head(); }
      if (row.shade) doc.save().rect(L, y, W, h).fill('#F6F8FA').restore();
      let x = L;
      doc.fillColor(INK);
      cols.forEach((c, i) => { doc.font(row.bold ? B : R).fontSize(8).text(row.cells[i] ?? '', x + 3, y + 3, { width: c.w - 6, align: c.right ? 'right' : 'left' }); x += c.w; });
      y += h;
      doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.4).strokeColor(RULE).stroke();
    }
    y += 8;
  };

  const t = r.totals;
  const bucketCents = (o: { currentCents: number; d30Cents: number; d60Cents: number; d90Cents: number; d91Cents: number }, k: AgeBucket) =>
    k === 'current' ? o.currentCents : k === 'd30' ? o.d30Cents : k === 'd60' ? o.d60Cents : k === 'd90' ? o.d90Cents : o.d91Cents;
  const invCols: Col[] = [
    { label: 'Invoice', w: 110 }, { label: 'Invoice date', w: 90 }, { label: 'Due', w: 90 },
    { label: 'Days past due', w: 80, right: true }, { label: 'Age', w: 80, right: true }, { label: 'Total', w: 90, right: true },
    { label: 'Paid', w: 90, right: true }, { label: 'Open balance', w: W - 630, right: true },
  ];
  const invRows = (list: typeof r.invoices) => {
    const out: Array<{ cells: string[]; bold?: boolean; shade?: boolean }> = [];
    const ids: string[] = [];
    for (const i of list) if (!ids.includes(i.customerId)) ids.push(i.customerId);
    for (const id of ids) {
      const mine = list.filter((i) => i.customerId === id);
      out.push({ cells: [`${mine[0].customer}  (${mine.length})`, '', '', '', '', '', '', cash(mine.reduce((a, i) => a + i.balanceCents, 0))], bold: true, shade: true });
      for (const i of mine) {
        out.push({ cells: [
          i.number + (i.openingBalance ? '\nfrom QuickBooks' : '') + (i.voidedSince ? '\nvoided since' : ''),
          longDay(i.invoiceDate), i.dueDate ? longDay(i.dueDate) : '-',
          i.daysLate > 0 ? String(i.daysLate) : '-', AGE_WORDS[i.bucket],
          cash(i.totalCents), dash(i.paidCents), cash(i.balanceCents),
        ] });
      }
    }
    out.push({ cells: [`${list.length} invoice${list.length === 1 ? '' : 's'}`, '', '', '', '', '', '', cash(list.reduce((a, i) => a + i.balanceCents, 0))], bold: true });
    return out;
  };

  if (age === 'all') {
    heading('Summary by customer');
    const cw = 66;
    table([
      { label: 'Customer', w: W - cw * 8 },
      ...AGE_ORDER.map((k) => ({ label: AGE_WORDS[k], w: cw, right: true })),
      { label: 'Open invoices', w: cw, right: true }, { label: 'Credit', w: cw, right: true }, { label: 'Net owed', w: cw, right: true },
    ], [
      ...r.customers.map((c) => ({ cells: [
        c.name + (c.active ? '' : ' (inactive)'),
        ...AGE_ORDER.map((k) => dash(bucketCents(c, k))),
        dash(c.openCents), dash(c.creditCents), cash(c.netCents),
      ] })),
      { cells: [`Total (${r.customers.length} customers)`, ...AGE_ORDER.map((k) => cash(bucketCents(t, k))),
        cash(t.openCents), cash(t.creditCents), cash(t.netCents)], bold: true },
    ]);
    note('Each invoice is aged by days past its own due date. Payments count on the day they were paid (a driver\'s collection on the day of the delivery). ' +
      'Credit is money on account and credit notes not yet put against an invoice; net owed is each customer\'s balance on the day.');
    if (r.invoices.length) {
      heading('Open invoices');
      table(invCols, invRows(r.invoices));
    }
  } else {
    const list = r.invoices.filter((i) => i.bucket === age);
    if (list.length) table(invCols, invRows(list));
    else note('Nothing in this column.');
  }

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font(R).fontSize(7.5).fillColor(MUTED)
      .text(`${title} · ${asOfWords} · page ${i + 1} of ${range.count}`, L, 576, { width: W, align: 'right', lineBreak: false });
  }
  doc.end();
  return { filename: `aged-receivables-${r.asOf}${age === 'all' ? '' : `-${age}`}.pdf`, pdf: await finished };
}
