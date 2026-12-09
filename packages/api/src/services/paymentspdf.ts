/**
 * The Payments report as a printable PDF (Everton, 8 Dec 2026): summary by
 * method and by where it came in, totals by day, then every payment.
 * Same look as the Complimentary and End of day PDFs.
 */

import PDFDocument from 'pdfkit';
import type { Queryable } from '../db/index.ts';
import { methodWords, paymentsReport, SOURCE_WORDS } from './paymentsreport.ts';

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
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
};
const longDay = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

type Col = { label: string; w: number; right?: boolean };

export async function renderPaymentsPdf(
  db: Queryable, from: string | null, to: string | null,
): Promise<{ filename: string; pdf: Buffer }> {
  const r = await paymentsReport(db, from, to);
  const doc = new PDFDocument({ size: 'LETTER', margin: L, bufferPages: true });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const finished = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const period = r.from && r.to ? (r.from === r.to ? longDay(r.from) : `${longDay(r.from)} to ${longDay(r.to)}`)
    : r.from ? `From ${longDay(r.from)}` : r.to ? `Up to ${longDay(r.to)}` : 'All dates';

  let y = 36;
  doc.font(R).fontSize(8).fillColor(MUTED).text(`Alka Vida · printed ${new Date().toLocaleString('en-GB', { timeZone: 'America/Jamaica', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`,
    L + W - 220, 40, { width: 220, align: 'right' });
  doc.font(B).fontSize(17).fillColor(BLUE).text('Payments received', L, y);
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
  line(`Money received (${t.count} payment${t.count === 1 ? '' : 's'}, ${t.customers} customer${t.customers === 1 ? '' : 's'})`, cash(t.moneyCents), true);
  for (const m of r.byMethod) {
    line(`${methodWords(m.method)} (${m.count})${m.money ? '' : ': not money, not in the total'}`, cash(m.cents));
  }
  if (r.bySource.length) {
    y += 4;
    for (const s of r.bySource) line(`${s.label} (${s.count})`, cash(s.cents));
  }
  if (r.unsettled.length) {
    const u = r.unsettled.reduce((a, x) => a + x.cents, 0);
    line('Still with drivers: rounds not settled yet, not in the figures', cash(u));
    for (const x of r.unsettled) note(`${x.round}, ${dayWords(x.day)}: ${cash(x.cents)} from ${x.stops} stop${x.stops === 1 ? '' : 's'}`);
  }
  note('Cash a driver collects counts on the day of the delivery. Reversed payments, opening credits and rounding adjustments are left out.');

  if (r.bySource.length) {
    heading('By where it came in');
    const money = r.methods.filter((m) => r.byMethod.find((x) => x.method === m)?.money);
    const mw = Math.floor(300 / Math.max(money.length, 1));
    table([
      { label: 'Where', w: 160 },
      ...money.map((m) => ({ label: methodWords(m), w: mw, right: true })),
      { label: 'Total', w: W - 160 - mw * money.length, right: true },
    ], r.bySource.map((s) => [s.label, ...money.map((m) => (s.byMethod[m] ? cash(s.byMethod[m]) : '-')), cash(s.cents)]),
    ['Total', ...money.map((m) => cash(r.byMethod.find((x) => x.method === m)?.cents ?? 0)), cash(t.moneyCents)]);
  }

  heading('By day');
  if (r.byDay.length) {
    const mw = Math.floor(330 / Math.max(r.methods.length, 1));
    table([
      { label: 'Day', w: 80 },
      { label: 'Payments', w: 50, right: true },
      ...r.methods.map((m) => ({ label: methodWords(m), w: mw, right: true })),
      { label: 'Money in', w: W - 130 - mw * r.methods.length, right: true },
    ], r.byDay.map((d) => [dayWords(d.day), String(d.count), ...r.methods.map((m) => (d.byMethod[m] ? cash(d.byMethod[m]) : '-')), cash(d.moneyCents)]),
    ['Total', String(t.count), ...r.methods.map((m) => cash(r.byMethod.find((x) => x.method === m)?.cents ?? 0)), cash(t.moneyCents)]);
  } else note('No payments in this period.');

  if (r.lines.length) {
    heading('Every payment');
    table([
      { label: 'Day', w: 58 }, { label: 'Receipt', w: 62 }, { label: 'Customer', w: 110 }, { label: 'How', w: 68 },
      { label: 'Where', w: 80 }, { label: 'Reference / against', w: 100 }, { label: 'Amount', w: 62, right: true },
    ], r.lines.map((l) => [
      dayWords(l.day) + (l.recordedDay !== l.day ? `\nrecorded ${dayWords(l.recordedDay)}` : ''),
      l.receiptNumber ?? '-', l.customer + (l.isReversal ? ' (reversal)' : ''), methodWords(l.method),
      l.source === 'Driver' ? `Driver${l.round ? `, ${l.round}` : ''}` : SOURCE_WORDS[l.source].replace(' from the customer', ''),
      [l.reference, l.against.length ? l.against.join(', ') : 'On account'].filter(Boolean).join('\n'),
      cash(l.amountCents),
    ]), ['', '', `${r.lines.length} payment${r.lines.length === 1 ? '' : 's'}`, '', '', '', cash(t.moneyCents + t.notMoneyCents)]);
  }

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font(R).fontSize(7.5).fillColor(MUTED)
      .text(`Payments received · ${period} · page ${i + 1} of ${range.count}`, L, 762, { width: W, align: 'right', lineBreak: false });
  }
  doc.end();
  const tag = r.from && r.to ? (r.from === r.to ? r.from : `${r.from}-to-${r.to}`) : 'all';
  return { filename: `payments-${tag}.pdf`, pdf: await finished };
}
