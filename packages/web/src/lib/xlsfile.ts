/**
 * Reading the old Excel format (.xls), as QuickBooks exports it (30 Nov 2026:
 * the reconciled "open invoices" lists for Rubis and MOH came as .xls).
 *
 * No library, like sheetfile.ts: an .xls is a "compound file" (a small file
 * system inside one file) holding a "Workbook" stream of BIFF8 records. Only
 * what a plain data sheet needs is read - text and number cells, and the
 * last worked-out value of a formula. Numbers come back as plain text
 * ("7590", "46310"); isoFrom() already turns an Excel day number into a date.
 */

import type { Table } from './sheetfile.ts';

const FREE = 0xffffffff;
const END_OF_CHAIN = 0xfffffffe;

/** The streams of a compound file, by name. */
function compoundStreams(buf: Uint8Array): Map<string, Uint8Array> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  if (!sig.every((b, i) => buf[i] === b)) throw new Error('That file could not be opened as an Excel workbook.');
  const sectorSize = 1 << dv.getUint16(0x1e, true);
  const miniSize = 1 << dv.getUint16(0x20, true);
  const fatCount = dv.getUint32(0x2c, true);
  const dirStart = dv.getUint32(0x30, true);
  const miniCutoff = dv.getUint32(0x38, true);
  const miniFatStart = dv.getUint32(0x3c, true);
  let difatNext = dv.getUint32(0x44, true);

  // Sector n starts after the header, which takes one sector.
  const offsetOf = (n: number) => (n + 1) * sectorSize;

  // The sectors holding the allocation table.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109 && fatSectors.length < fatCount; i++) {
    const s = dv.getUint32(0x4c + i * 4, true);
    if (s !== FREE) fatSectors.push(s);
  }
  let guard = 0;
  while (fatSectors.length < fatCount && difatNext !== END_OF_CHAIN && difatNext !== FREE && guard++ < 10000) {
    const off = offsetOf(difatNext);
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per && fatSectors.length < fatCount; i++) {
      const s = dv.getUint32(off + i * 4, true);
      if (s !== FREE) fatSectors.push(s);
    }
    difatNext = dv.getUint32(off + per * 4, true);
  }
  const fat: number[] = [];
  for (const s of fatSectors) {
    const off = offsetOf(s);
    for (let i = 0; i < sectorSize / 4; i++) fat.push(dv.getUint32(off + i * 4, true));
  }

  const chain = (start: number, table: number[]) => {
    const out: number[] = [];
    let s = start; let n = 0;
    while (s !== END_OF_CHAIN && s !== FREE && s < table.length && n++ < 1_000_000) { out.push(s); s = table[s]; }
    return out;
  };
  const readChain = (start: number, size?: number) => {
    const sectors = chain(start, fat);
    const data = new Uint8Array(sectors.length * sectorSize);
    sectors.forEach((s, i) => {
      const off = offsetOf(s);
      data.set(buf.subarray(off, Math.min(off + sectorSize, buf.length)), i * sectorSize);
    });
    return size === undefined ? data : data.subarray(0, size);
  };

  // The directory: 128-byte entries.
  const dir = readChain(dirStart);
  const ddv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  type Entry = { name: string; type: number; start: number; size: number };
  const entries: Entry[] = [];
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const nameLen = ddv.getUint16(off + 0x40, true);
    let name = '';
    for (let i = 0; i + 2 < nameLen; i += 2) name += String.fromCharCode(ddv.getUint16(off + i, true));
    entries.push({ name, type: dir[off + 0x42], start: ddv.getUint32(off + 0x74, true), size: ddv.getUint32(off + 0x78, true) });
  }
  const root = entries.find((e) => e.type === 5);
  const miniStream = root ? readChain(root.start, root.size) : new Uint8Array(0);
  const miniFat: number[] = [];
  if (miniFatStart !== END_OF_CHAIN && miniFatStart !== FREE) {
    const m = readChain(miniFatStart);
    const mdv = new DataView(m.buffer, m.byteOffset, m.byteLength);
    for (let i = 0; i + 4 <= m.length; i += 4) miniFat.push(mdv.getUint32(i, true));
  }

  const out = new Map<string, Uint8Array>();
  for (const e of entries) {
    if (e.type !== 2) continue;
    if (e.size < miniCutoff) {
      const sectors = chain(e.start, miniFat);
      const data = new Uint8Array(sectors.length * miniSize);
      sectors.forEach((s, i) => data.set(miniStream.subarray(s * miniSize, (s + 1) * miniSize), i * miniSize));
      out.set(e.name, data.subarray(0, e.size));
    } else {
      out.set(e.name, readChain(e.start, e.size));
    }
  }
  return out;
}

/** An RK number: a compact integer or float. */
function rkValue(rk: number): number {
  const div100 = (rk & 1) !== 0;
  let v: number;
  if ((rk & 2) !== 0) {
    v = rk >> 2;
  } else {
    const b = new DataView(new ArrayBuffer(8));
    b.setUint32(4, rk & 0xfffffffc, true);
    b.setUint32(0, 0, true);
    v = b.getFloat64(0, true);
  }
  return div100 ? v / 100 : v;
}

const numText = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1e6) / 1e6));

/**
 * Text split over several records (an SST and its CONTINUEs): reading a
 * string's characters across a record boundary re-reads its "wide or not"
 * flag, as BIFF8 requires.
 */
class Pieces {
  private i = 0; private p = 0;
  private readonly parts: Uint8Array[];
  constructor(parts: Uint8Array[]) { this.parts = parts; }
  private cur() {
    while (this.i < this.parts.length && this.p >= this.parts[this.i].length) { this.i++; this.p = 0; }
    return this.parts[this.i];
  }
  u8() { const c = this.cur(); if (!c) throw new Error('short'); return c[this.p++]; }
  u16() { return this.u8() | (this.u8() << 8); }
  u32() { return (this.u16() | (this.u16() << 16)) >>> 0; }
  skip(n: number) { for (let k = 0; k < n; k++) this.u8(); }
  /** At a record boundary right now? */
  private atBoundary() { return this.i < this.parts.length && this.p >= this.parts[this.i].length; }
  chars(count: number, wide: boolean): string {
    let s = '';
    let w = wide;
    for (let k = 0; k < count; k++) {
      if (k > 0 && this.atBoundary()) { this.cur(); w = (this.u8() & 1) !== 0; }
      s += String.fromCharCode(w ? this.u16() : this.u8());
    }
    return s;
  }
}

/** A BIFF8 Unicode string at `p` (cch already read). */
function unicode(pc: Pieces, cch: number): string {
  const flags = pc.u8();
  const wide = (flags & 1) !== 0;
  const rich = (flags & 8) !== 0;
  const ext = (flags & 4) !== 0;
  const runs = rich ? pc.u16() : 0;
  const extLen = ext ? pc.u32() : 0;
  const s = pc.chars(cch, wide);
  pc.skip(runs * 4 + extLen);
  return s;
}

/** Every sheet in an .xls, by name. */
export function readXls(buf: Uint8Array): Record<string, Table> {
  const streams = compoundStreams(buf);
  const wb = streams.get('Workbook') ?? streams.get('Book');
  if (!wb) throw new Error('That .xls file has no workbook inside it.');
  const dv = new DataView(wb.buffer, wb.byteOffset, wb.byteLength);

  // The records, in order.
  type Rec = { type: number; off: number; data: Uint8Array };
  const recs: Rec[] = [];
  for (let off = 0; off + 4 <= wb.length;) {
    const type = dv.getUint16(off, true);
    const len = dv.getUint16(off + 2, true);
    recs.push({ type, off, data: wb.subarray(off + 4, off + 4 + len) });
    off += 4 + len;
  }

  const sheetsAt = new Map<number, string>();
  let sst: string[] = [];
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.type === 0x0085) { // BOUNDSHEET
      const rdv = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
      const pos = rdv.getUint32(0, true);
      const kind = r.data[5];
      const pc = new Pieces([r.data.subarray(6)]);
      const cch = pc.u8();
      if (kind === 0) sheetsAt.set(pos, unicode(pc, cch));
    } else if (r.type === 0x00fc) { // SST + CONTINUE
      const parts = [r.data];
      while (recs[i + 1]?.type === 0x003c) parts.push(recs[++i].data);
      const pc = new Pieces(parts);
      pc.u32();
      const unique = pc.u32();
      sst = [];
      try {
        for (let k = 0; k < unique; k++) sst.push(unicode(pc, pc.u16()));
      } catch { /* a short table: keep what was read */ }
    }
  }

  const out: Record<string, Table> = {};
  let table: Table | null = null;
  let pendingString: [number, number] | null = null;
  const put = (row: number, col: number, v: string) => {
    if (!table) return;
    (table[row] ??= []);
    table[row][col] = v;
  };
  for (const r of recs) {
    const d = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    if (r.type === 0x0809) { // BOF
      const name = sheetsAt.get(r.off);
      table = name !== undefined ? (out[name] = []) : null;
      continue;
    }
    if (!table) continue;
    switch (r.type) {
      case 0x00fd: put(d.getUint16(0, true), d.getUint16(2, true), sst[d.getUint32(6, true)] ?? ''); break; // LABELSST
      case 0x0203: put(d.getUint16(0, true), d.getUint16(2, true), numText(d.getFloat64(6, true))); break; // NUMBER
      case 0x027e: put(d.getUint16(0, true), d.getUint16(2, true), numText(rkValue(d.getUint32(6, true)))); break; // RK
      case 0x00bd: { // MULRK
        const row = d.getUint16(0, true); const first = d.getUint16(2, true);
        const n = (r.data.length - 6) / 6;
        for (let k = 0; k < n; k++) put(row, first + k, numText(rkValue(d.getUint32(4 + k * 6 + 2, true))));
        break;
      }
      case 0x0204: { // LABEL
        const pc = new Pieces([r.data.subarray(6)]);
        put(d.getUint16(0, true), d.getUint16(2, true), unicode(pc, pc.u16()));
        break;
      }
      case 0x0205: { // BOOLERR
        if (r.data[7] === 0) put(d.getUint16(0, true), d.getUint16(2, true), r.data[6] ? 'TRUE' : 'FALSE');
        break;
      }
      case 0x0006: { // FORMULA: its last worked-out value
        const row = d.getUint16(0, true); const col = d.getUint16(2, true);
        if (d.getUint16(12, true) === 0xffff) {
          const kind = r.data[6];
          if (kind === 0) pendingString = [row, col];
          else if (kind === 1) put(row, col, r.data[8] ? 'TRUE' : 'FALSE');
        } else put(row, col, numText(d.getFloat64(6, true)));
        break;
      }
      case 0x0207: { // STRING after a text formula
        if (pendingString) {
          const pc = new Pieces([r.data]);
          put(pendingString[0], pendingString[1], unicode(pc, pc.u16()));
          pendingString = null;
        }
        break;
      }
      case 0x000a: table = null; break; // EOF
      default: break;
    }
  }
  for (const k of Object.keys(out)) {
    out[k] = Array.from(out[k], (row) => Array.from(row ?? [], (c) => c ?? ''))
      .filter((row) => row.some((c) => String(c).trim() !== ''));
  }
  return out;
}
