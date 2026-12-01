import { useState } from 'react';
import { api } from '../lib/api';
import { money, date as day, todayInJamaica } from '../lib/format';
import { readSheets } from '../lib/sheetfile';
import { readQbOpenInvoices, type QbList } from '../lib/qbOpenInvoices.ts';

/**
 * Replace QuickBooks balances… (Everton, 30 Nov 2026). The office reconciles
 * a customer in QuickBooks and exports their open invoices; that list
 * replaces the QuickBooks lines brought across at go-live. Invoices raised in
 * the app and payments stay as they are. Administrators only.
 *
 * Choose the file -> Check (shows what will happen) -> Replace.
 */

interface Row {
  reference: string; number: string; date: string; dueDate: string; openCents: number;
  amountCents: number | null; action: 'keep' | 'change' | 'add'; was: { date: string; openCents: number } | null;
}
interface Preview {
  customerName: string; asOf: string; rows: Row[];
  voids: Array<{ number: string; reference: string | null; date: string; openCents: number; paidCents: number }>;
  releasedCents: number; onAccountCents: number; balanceBeforeCents: number; balanceAfterCents: number;
  listTotalCents: number; warnings: string[];
  applied?: Array<{ invoiceNumber: string; appliedCents: number }>;
}

/** The last day of last month: the usual "as at" for a reconciled list. */
function lastMonthEnd(today = todayInJamaica()): string {
  const [y, m] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
}

const ACTION: Record<Row['action'], string> = { keep: 'Stays as it is', change: 'Changed', add: 'Added' };

export default function OpeningReplaceDialog({ customerId, customerName, onClose, onDone }: {
  customerId: string; customerName: string; onClose: () => void; onDone: (msg: string) => void;
}) {
  const [list, setList] = useState<QbList | null>(null);
  const [fileName, setFileName] = useState('');
  const [asOf, setAsOf] = useState(lastMonthEnd());
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const otherName = list?.customers.find((n) => n.trim().toLowerCase() !== customerName.trim().toLowerCase());

  async function choose(file: File | undefined) {
    setList(null); setPreview(null); setError(null);
    if (!file) return;
    setFileName(file.name);
    try {
      const l = readQbOpenInvoices(await readSheets(file));
      setList(l);
      if (l.errors.length) setError(l.errors.join(' '));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That file could not be read');
    }
  }

  async function send(dryRun: boolean) {
    if (!list) return;
    setBusy(true); setError(null);
    try {
      const r = await api.post<Preview>(`/api/customers/${customerId}/opening-balances/replace`, {
        asOf, note, dryRun, items: list.items,
      });
      if (dryRun) setPreview(r);
      else {
        const went = (r.applied ?? []).reduce((s, x) => s + x.appliedCents, 0);
        onDone(`QuickBooks balances for ${r.customerName} replaced from the list as at ${day(asOf)}: `
          + `${r.rows.filter((x) => x.action === 'add').length} added, ${r.rows.filter((x) => x.action === 'change').length} changed, `
          + `${r.voids.length} voided. Balance ${money(r.balanceBeforeCents)} → ${money(r.balanceAfterCents)}`
          + (went > 0 ? `; ${money(went)} on their account put on their oldest invoices.` : '.'));
        onClose();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not do that');
    } finally { setBusy(false); }
  }

  const ready = !!list && list.items.length > 0 && list.errors.length === 0 && !!asOf;

  return (
    <div className="dialog-back" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="dialog opening-replace-dialog" role="dialog" aria-modal="true" aria-labelledby="or-title">
        <p id="or-title" className="dialog-q">Replace QuickBooks balances for {customerName}</p>
        <p className="dialog-more">
          Choose the reconciled QuickBooks list of their open invoices (.xls, .xlsx or .csv). It replaces the
          QuickBooks invoices brought across at go-live. Invoices raised in the app and payments stay as they are.
        </p>

        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <div className="field grow">
            <label htmlFor="or-file">QuickBooks list</label>
            <input id="or-file" type="file" accept=".xls,.xlsx,.csv" disabled={busy}
                   onChange={(e) => choose(e.target.files?.[0])} />
          </div>
          <div className="field">
            <label htmlFor="or-asof">As at</label>
            <input id="or-asof" type="date" value={asOf} max={todayInJamaica()} disabled={busy}
                   onChange={(e) => { setAsOf(e.target.value); setPreview(null); }} />
          </div>
        </div>

        {list && list.items.length > 0 && !preview && (
          <p className="small" style={{ margin: '8px 0 0' }}>
            {fileName}: {list.items.length} open {list.items.length === 1 ? 'invoice' : 'invoices'},{' '}
            {money(list.items.reduce((s, x) => s + x.openCents, 0))} in all.
          </p>
        )}
        {otherName && (
          <div className="notice warn" style={{ marginTop: 8 }}>
            This list is for <strong>{otherName}</strong>, not {customerName}. Check you have the right file.
          </div>
        )}
        {list && list.skipped.length > 0 && (
          <p className="muted small" style={{ margin: '6px 0 0' }}>Left out: {list.skipped.join('; ')}.</p>
        )}

        {preview && (
          <div className="or-preview">
            <table>
              <thead>
                <tr><th>QuickBooks</th><th>Date</th><th className="num">Open</th><th>In the app</th></tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.number}>
                    <td>{r.reference}</td>
                    <td>{day(r.date)}</td>
                    <td className="num">{money(r.openCents)}</td>
                    <td className="small">
                      {r.number} · {ACTION[r.action]}
                      {r.action === 'change' && r.was && (
                        <span className="muted"> (was {money(r.was.openCents)}{r.was.date !== r.date ? `, ${day(r.was.date)}` : ''})</span>
                      )}
                    </td>
                  </tr>
                ))}
                {preview.voids.map((v) => (
                  <tr key={v.number} className="muted">
                    <td>{v.reference ?? '—'}</td>
                    <td>{day(v.date)}</td>
                    <td className="num">{money(v.openCents)}</td>
                    <td className="small" style={{ color: 'var(--bad)' }}>
                      {v.number} · Voided, not on the list{v.paidCents > 0 ? ` (${money(v.paidCents)} paid on it moves)` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.warnings.map((w) => <p key={w} className="muted small" style={{ margin: '4px 0' }}>{w}.</p>)}
            {(preview.releasedCents + preview.onAccountCents) > 0 && (
              <p className="small" style={{ margin: '6px 0' }}>
                {money(preview.releasedCents + preview.onAccountCents)} paid by them goes on their oldest open invoices.
              </p>
            )}
            <p className="st-preview" style={{ marginBottom: 0 }}>
              Balance {money(preview.balanceBeforeCents)} → <strong>{money(preview.balanceAfterCents)}</strong>
            </p>
            <div className="field" style={{ marginTop: 8 }}>
              <label htmlFor="or-note">Note for the history (optional)</label>
              <input id="or-note" value={note} onChange={(e) => setNote(e.target.value)} disabled={busy}
                     placeholder="e.g. reconciled by Luckie" />
            </div>
          </div>
        )}

        {error && <div className="notice error" style={{ marginTop: 8 }}>{error}</div>}

        <div className="dialog-actions">
          <button type="button" className="secondary" onClick={onClose} disabled={busy}>Cancel</button>
          {!preview
            ? <button type="button" disabled={!ready || busy} onClick={() => send(true)}>{busy ? 'Checking…' : 'Check'}</button>
            : <button type="button" disabled={busy} onClick={() => send(false)}>{busy ? 'Replacing…' : 'Replace'}</button>}
        </div>
      </div>
    </div>
  );
}
