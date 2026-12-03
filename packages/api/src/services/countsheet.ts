/**
 * The printed stock count sheet (Everton, 2 Dec 2026): Stock › Count had a
 * count sheet on screen only, so a full physical count meant writing on
 * blank paper and typing it in afterwards.
 *
 * A paper copy to carry onto the floor: every finished good and every raw
 * material, in the same order as the screen, with blank boxes for what is
 * found. The system's figures are deliberately left OFF (a blind count), so
 * the team writes what is there rather than aiming for a number. Nothing on
 * it is read back; the figures are typed into Stock › Count, dated the day
 * of the count, where the differences show and need a reason.
 */

import PDFDocument from 'pdfkit';
import type { Db } from '../db/index.ts';
import { stockSnapshot } from './audits.ts';

const BLUE = '#0E76BC';
const INK = '#1F2937';
const SOFT = '#4B5563';
const MUTED = '#6B7280';
const RULE = '#C9D3DD';
const HEAD_BG = '#EAF3FB';
const SHADE = '#F3F4F6';
const R = 'Helvetica';
const B = 'Helvetica-Bold';

// Portrait Letter: 612 x 792.
const L = 36;
const W = 540;
const BOTTOM = 742;
const ROW = 24;

type Col = { label: string; w: number; box?: boolean };

/** Finished goods: counted the way they sit on the floor. Widths add up to W. */
const GOODS: Col[] = [
  { label: 'Product', w: 196 },
  { label: 'Bottles a case', w: 54 },
  { label: 'Full cases', w: 62, box: true },
  { label: 'Loose bottles', w: 62, box: true },
  { label: 'Damaged (bottles)', w: 62, box: true },
  { label: 'Notes', w: 104 },
];

/** Raw materials: units. Widths add up to W. */
const MATERIALS: Col[] = [
  { label: 'Material', w: 220 },
  { label: 'Count in', w: 64 },
  { label: 'Counted', w: 74, box: true },
  { label: 'Damaged', w: 74, box: true },
  { label: 'Notes', w: 108 },
];

const shortName = (n: string) => n.replace(/^Alka Vida\s+/i, '');

/** A line to write on. */
function blank(doc: PDFKit.PDFDocument, x: number, y: number, w: number): void {
  doc.save().lineWidth(0.6).strokeColor(MUTED).moveTo(x, y).lineTo(x + w, y).stroke().restore();
}

export async function renderCountSheetPdf(db: Db): Promise<{ filename: string; pdf: Buffer }> {
  const snap = await stockSnapshot(db, null);

  const doc = new PDFDocument({ size: 'LETTER', layout: 'portrait', margin: 36, bufferPages: true });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const finished = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  /** Page title; the first page also carries the date, names and how to count. */
  const top = (first: boolean): number => {
    doc.font(B).fontSize(first ? 16 : 12).fillColor(BLUE).text('Stock count sheet', L, 34, { width: W - 170 });
    doc.font(R).fontSize(8).fillColor(MUTED).text('Alka Vida · 1506 Investments Limited', L + W - 200, 36, { width: 200, align: 'right' });
    let y = doc.y + 8;
    if (!first) return y;
    doc.font(R).fontSize(9).fillColor(INK);
    let x = L;
    for (const [label, w] of [['Date of count', 150], ['Time started', 110], ['Time finished', 110]] as const) {
      doc.text(label, x, y, { lineBreak: false });
      const lw = doc.widthOfString(label) + 4;
      blank(doc, x + lw, y + 10, w - lw);
      x += w + 20;
    }
    y += 22;
    x = L;
    for (const [label, w] of [['Counted by', 250], ['Second counter', 270]] as const) {
      doc.text(label, x, y, { lineBreak: false });
      const lw = doc.widthOfString(label) + 4;
      blank(doc, x + lw, y + 10, w - lw);
      x += w + 20;
    }
    y += 24;
    const how = [
      'Count only what is at the plant. Goods still on a truck are not counted: count before the trucks load or after they are back.',
      'Finished goods: write the full cases, then the loose bottles. Count every bottle found, damaged ones included, and write in Damaged how many of those cannot be sold.',
      'Raw materials: count in the unit shown. 5-gallon empties are every jug at the plant that is not filled.',
      'Leave a line blank if it was not counted; write 0 if there is none. Then type the sheet into the app at Stock › Count, choosing the date of the count.',
    ];
    doc.save().rect(L, y, W, 4).fill(BLUE).restore();
    y += 8;
    doc.font(R).fontSize(8).fillColor(SOFT);
    for (const line of how) {
      doc.text(`•  ${line}`, L + 4, y, { width: W - 8 });
      y = doc.y + 2;
    }
    return y + 8;
  };

  const heads = (cols: Col[], y: number): number => {
    doc.save().rect(L, y, W, 22).fill(HEAD_BG).restore();
    let x = L;
    doc.font(B).fontSize(7.5).fillColor(INK);
    for (const c of cols) {
      doc.text(c.label, x + 4, y + 4, { width: c.w - 8, align: c.box ? 'center' : 'left' });
      x += c.w;
    }
    return y + 22;
  };

  /** A section title and its column heads, on a new page if they would not fit with a row or two. */
  const section = (title: string, cols: Col[], y: number, first: boolean): number => {
    if (y + 70 > BOTTOM) { doc.addPage(); y = top(false); } else if (!first) y += 14;
    doc.font(B).fontSize(11).fillColor(BLUE).text(title, L, y);
    return heads(cols, doc.y + 4);
  };

  const row = (cols: Col[], y: number, name: string, sub: string | null, second: string, greyed: Set<number>): number => {
    doc.font(B).fontSize(8.5);
    const nameH = doc.heightOfString(name, { width: cols[0].w - 8 });
    doc.font(R).fontSize(6.5);
    const subH = sub ? doc.heightOfString(sub, { width: cols[0].w - 8 }) + 1 : 0;
    const h = Math.max(ROW, nameH + subH + 10);
    let x = L;
    doc.font(B).fontSize(8.5).fillColor(INK).text(name, x + 4, y + 5, { width: cols[0].w - 8 });
    if (sub) doc.font(R).fontSize(6.5).fillColor(MUTED).text(sub, x + 4, doc.y + 1, { width: cols[0].w - 8 });
    x += cols[0].w;
    doc.font(R).fontSize(8).fillColor(SOFT).text(second, x + 4, y + 7, { width: cols[1].w - 8, align: 'center' });
    x += cols[1].w;
    for (let i = 2; i < cols.length; i++) {
      const c = cols[i];
      if (greyed.has(i)) {
        doc.save().rect(x + 6, y + 4, c.w - 12, h - 8).fill(SHADE).restore();
        doc.font(R).fontSize(7).fillColor(MUTED).text('—', x + 4, y + h / 2 - 4, { width: c.w - 8, align: 'center' });
      } else if (c.box) {
        doc.save().lineWidth(0.8).strokeColor(SOFT).rect(x + 6, y + 4, c.w - 12, h - 8).stroke().restore();
      }
      x += c.w;
    }
    y += h;
    doc.save().lineWidth(0.5).strokeColor(RULE).moveTo(L, y).lineTo(L + W, y).stroke().restore();
    return y;
  };

  let y = top(true);

  // Finished goods, in the screen's order (by name).
  y = section('Finished goods', GOODS, y, true);
  for (const g of snap.finishedGoods) {
    const cased = g.bottlesPerCase > 0;
    // The size only when the name does not already say it ("Alka Vida 1.5 L").
    const squash = (t: string) => t.toLowerCase().replace(/\s+/g, '');
    const size = g.size && !squash(g.name).includes(squash(g.size)) ? g.size : null;
    const sub = [size, cased ? null : 'count in bottles'].filter(Boolean).join(' · ') || null;
    if (y + ROW + 6 > BOTTOM) { doc.addPage(); y = heads(GOODS, top(false)); }
    y = row(GOODS, y, shortName(g.name), sub, cased ? String(g.bottlesPerCase) : '—', cased ? new Set() : new Set([2]));
  }
  if (snap.finishedGoods.length === 0) {
    doc.font(R).fontSize(8.5).fillColor(MUTED).text('No products set up.', L + 4, y + 6);
    y = doc.y + 4;
  }

  // Raw materials, by category as the screen lists them.
  y = section('Raw materials', MATERIALS, y, false);
  let category: string | null | undefined;
  for (const m of snap.rawMaterials) {
    if (m.category !== category) {
      category = m.category;
      if (y + 16 + ROW + 6 > BOTTOM) { doc.addPage(); y = heads(MATERIALS, top(false)); }
      doc.font(B).fontSize(7.5).fillColor(SOFT).text((m.category ?? 'Other').toUpperCase(), L + 4, y + 5, { characterSpacing: 0.4 });
      y = doc.y + 3;
    }
    if (y + ROW + 6 > BOTTOM) { doc.addPage(); y = heads(MATERIALS, top(false)); }
    const sub = m.isReturnableJug ? '5-gallon empties at the plant' : null;
    y = row(MATERIALS, y, m.name, sub, m.unit, new Set());
  }
  if (snap.rawMaterials.length === 0) {
    doc.font(R).fontSize(8.5).fillColor(MUTED).text('No raw materials set up.', L + 4, y + 6);
    y = doc.y + 4;
  }

  // Anything found that is not listed, then the sign-off.
  if (y + 150 > BOTTOM) { doc.addPage(); y = top(false); }
  y += 16;
  doc.font(B).fontSize(9).fillColor(INK).text('Found but not on this sheet', L, y);
  y = doc.y + 6;
  for (let i = 0; i < 3; i++) { blank(doc, L, y + 12, W); y += 18; }
  y += 18;
  doc.font(R).fontSize(9).fillColor(INK);
  for (const pair of [[['Counted by (signature)', 250], ['Checked by', 270]], [['Entered in the app by', 250], ['Date entered', 270]]] as const) {
    let x = L;
    for (const [label, w] of pair) {
      doc.text(label, x, y, { lineBreak: false });
      const lw = doc.widthOfString(label) + 4;
      blank(doc, x + lw, y + 10, w - lw);
      x += w + 20;
    }
    y += 26;
  }

  // Page numbers.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    // Writing in the bottom margin would otherwise start a new page.
    doc.page.margins.bottom = 0;
    doc.font(R).fontSize(7).fillColor(MUTED)
      .text(`Page ${i + 1} of ${range.count}   ·   Type these figures into Stock › Count, dated the day of the count.`,
        L, 760, { width: W, align: 'center', lineBreak: false });
  }
  doc.end();
  const day = (await db.one<{ d: string }>(`SELECT business_today()::text AS d`)).d;
  return { filename: `Stock count sheet ${day}.pdf`, pdf: await finished };
}
