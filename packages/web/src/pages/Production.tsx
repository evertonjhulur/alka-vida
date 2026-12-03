import { Fragment, useEffect, useState } from 'react';
import { api, getSession } from '../lib/api';
import { money, date, when, todayInJamaica } from '../lib/format';

interface Product { id: string; name: string; bottles_per_case: number; is_bottle_charge?: boolean; is_charge?: boolean; is_returnable?: boolean;
  brand_id?: string | null; brand_name?: string | null }

/** One size on a batch entry (2 Dec 2026): several sizes share one batch number. */
interface Line { key: number; productId: string; cases: string; loose: string; scrapped: string }
let nextKey = 1;
const newLine = (): Line => ({ key: nextKey++, productId: '', cases: '', loose: '', scrapped: '' });

interface Feasibility {
  canProduce: boolean;
  estimatedCostCents: number;
  /** 5-gallon products: the empties this run draws on (jug cycle, 3 Nov 2026). Never blocks. */
  empties: { onRecord: number; needed: number; short: number; material: string } | null;
  /** Sizes with no recipe (batch entry): they can be neither costed nor recorded. */
  noRecipe?: string[];
  components: Array<{
    rawMaterialId: string; name: string; unitOfMeasure: string;
    required: number; onHand: number; shortfall: number; estimatedCostCents: number;
  }>;
}

interface Run {
  id: string; batch_date: string; operator: string | null; product_name: string | null;
  /** PR-0001 (13 Nov 2026). */
  run_number?: number | null;
  /** The batch number printed on the goods (13 Nov 2026). */
  batch_code?: string | null;
  cases: number; loose_bottles: number; total_bottles: number;
  material_cost_cents: number; status: string; jugs_scrapped?: number;
  /** For the Edit panel (11 Nov 2026). */
  bottles_per_case?: number; is_returnable?: boolean;
}

export default function Production() {
  const [products, setProducts] = useState<Product[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  /** The sizes on this entry; one batch number, operator and day for all of them. */
  const [lines, setLines] = useState<Line[]>([newLine()]);
  /** Recent runs: find by batch number or product. */
  const [find, setFind] = useState('');
  const [operator, setOperator] = useState('');
  /** The day it was made (team feedback, point 19); blank = today. */
  const [madeOn, setMadeOn] = useState('');
  /** 5-gallon runs: jugs taken from the empties but found unusable. */
  /** The batch number on the goods; follows the same brand's run that day until typed over (13 Nov 2026). */
  const [batch, setBatch] = useState('');
  const [batchTouched, setBatchTouched] = useState(false);
  const [batchHint, setBatchHint] = useState<{ suggested: string | null; brand: string | null;
    sameDay: Array<{ brand: string | null; batchCode: string; products: string[] }> } | null>(null);
  const [check, setCheck] = useState<Feasibility | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Delete… or Edit… open on a run (admins; 11 Nov 2026). */
  const [fixing, setFixing] = useState<{
    id: string; mode: 'delete' | 'edit'; reason: string;
    /** Refused because the bottles have gone out: offer "it was never made" (12 Nov 2026). */
    short?: boolean;
    date: string; operator: string; cases: string; loose: string; scrapped: string; batch: string;
  } | null>(null);
  const isAdmin = getSession()?.role === 'admin';

  function openFix(r: Run, mode: 'delete' | 'edit') {
    setError(null); setMsg(null);
    setFixing({ id: r.id, mode, reason: '', date: String(r.batch_date).slice(0, 10), operator: r.operator ?? '',
      cases: String(Number(r.cases) || 0), loose: String(Number(r.loose_bottles) || 0), scrapped: String(Number(r.jugs_scrapped) || 0),
      batch: r.batch_code ?? '' });
  }

  async function saveFix() {
    if (!fixing) return;
    setBusy(true); setError(null); setMsg(null);
    try {
      if (fixing.mode === 'delete') {
        let r: { bottles: number; productName: string; stockAfter: number };
        try {
          r = await api.post(`/api/production/${fixing.id}/delete`, { reason: fixing.reason.trim(), evenIfShort: !!fixing.short });
        } catch (err) {
          const m = err instanceof Error ? err.message : '';
          if (!fixing.short && /cannot be deleted unless you confirm/.test(m)) {
            setFixing({ ...fixing, short: true });
            setError(m);
            return;
          }
          throw err;
        }
        setMsg(`Run deleted: ${r.bottles} ${r.productName} taken back off stock, and the materials (and any empties) put back.`
          + (r.stockAfter < 0 ? ` ${r.productName} stock is now ${r.stockAfter}: count it on Stock › Count to set the true figure.` : ''));
      } else {
        const r = await api.post<{ bottles: number; productName: string; redone: boolean }>(
          `/api/production/${fixing.id}/edit`, {
            productionDate: fixing.date || null, operator: fixing.operator,
            cases: Math.max(0, Math.round(Number(fixing.cases) || 0)),
            looseBottles: Math.max(0, Math.round(Number(fixing.loose) || 0)),
            jugsScrapped: Math.max(0, Math.round(Number(fixing.scrapped) || 0)),
            // Only when changed, so an older run without one can still be edited.
            ...((runs.find((x) => x.id === fixing.id)?.batch_code ?? '') !== fixing.batch.trim() ? { batchCode: fixing.batch } : {}),
            reason: fixing.reason.trim() || null,
          });
        setMsg(r.redone ? `Run changed to ${r.bottles} ${r.productName}; stock and materials adjusted to match.` : 'Run changed.');
      }
      setFixing(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the run');
    } finally { setBusy(false); }
  }


  const byId = (id: string) => products.find((p) => p.id === id);
  const bpcOf = (id: string) => Number(byId(id)?.bottles_per_case) || 0;
  const bottlesOf = (l: Line) => (bpcOf(l.productId) > 0
    ? (Number(l.cases) || 0) * bpcOf(l.productId) + (Number(l.loose) || 0)
    : (Number(l.loose) || 0));
  const chosen = lines.filter((l) => l.productId);
  const first = chosen[0] ? byId(chosen[0].productId) : undefined;
  const bottles = lines.reduce((a, l) => a + (l.productId ? bottlesOf(l) : 0), 0);
  const setLine = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  /** One brand per entry: the brand of the other sizes already picked, if any. */
  const brandLock = (key: number): { id: string; name: string | null } | null => {
    const other = lines.find((l) => l.key !== key && l.productId);
    const p = other ? byId(other.productId) : undefined;
    return p ? { id: p.brand_id ?? '', name: p.brand_name ?? null } : null;
  };

  async function load() {
    // The bottle charge is a price, not something the plant makes.
    setProducts((await api.get<Product[]>('/api/products')).filter((p) => !p.is_bottle_charge && !p.is_charge));
    setRuns(await api.get<Run[]>('/api/production'));
  }
  useEffect(() => { load().catch((e) => setError(e.message)); }, []);

  // The batch number the same brand used that day (13 Nov 2026), from the first size picked.
  const firstId = first?.id ?? '';
  useEffect(() => {
    if (!firstId) { setBatchHint(null); return; }
    api.get<NonNullable<typeof batchHint>>(`/api/production/batch-suggestion?productId=${firstId}${madeOn ? `&day=${madeOn}` : ''}`)
      .then(setBatchHint).catch(() => setBatchHint(null));
  }, [firstId, madeOn]);
  const batchShown = batchTouched ? batch : (batchHint?.suggested ?? '');
  const needsBatch = chosen.some((l) => bpcOf(l.productId) > 0);

  // Check the recipes of every size together against stock before anything is committed.
  const wanted = chosen.map((l) => ({ productId: l.productId, bottles: bottlesOf(l), jugsScrapped: Number(l.scrapped) || 0 }))
    .filter((l) => l.bottles > 0);
  const wantedKey = JSON.stringify(wanted);
  useEffect(() => {
    if (wanted.length === 0) { setCheck(null); return; }
    api.post<Feasibility>('/api/production/set-feasibility', { lines: wanted })
      .then(setCheck)
      .catch(() => setCheck(null));
  }, [wantedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const emptyLines = chosen.filter((l) => bottlesOf(l) <= 0);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null); setMsg(null);
    try {
      const result = await api.post<{
        runs: Array<{ productName: string; bottles: number }>;
        bottlesProduced: number; materialCostCents: number;
        empties?: { drawn: number; scrapped: number; left: number } | null;
      }>(
        '/api/production/set',
        {
          lines: chosen.map((l) => ({
            productId: l.productId,
            cases: bpcOf(l.productId) > 0 ? Number(l.cases) || 0 : 0,
            looseBottles: Number(l.loose) || 0,
            jugsScrapped: byId(l.productId)?.is_returnable ? (Number(l.scrapped) || 0) : 0,
          })),
          operator: operator || undefined,
          productionDate: madeOn || null,
          batchCode: batchShown.trim() || null,
        },
      );
      const e = result.empties;
      const sizes = result.runs.map((r) => `${r.productName} ${r.bottles}`).join(', ');
      setMsg(
        `Recorded ${result.runs.length === 1 ? '1 size' : `${result.runs.length} sizes`}`
        + `${batchShown.trim() ? ` on batch ${batchShown.trim()}` : ''}: ${sizes} bottles. Materials cost `
        + `${money(result.materialCostCents)}, drawn from the oldest stock batches first.`
        + (e ? ` ${e.drawn} empties used${e.scrapped ? ` (${e.scrapped} scrapped)` : ''}; `
          + `${e.left} left on record${e.left < 0 ? ' - below zero: record the empties brought back, or count them' : ''}.` : ''),
      );
      setLines([newLine()]); setMadeOn(''); setBatch(''); setBatchTouched(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record the production run');
    } finally { setBusy(false); }
  }

  const q = find.trim().toLowerCase();
  const shownRuns = q
    ? runs.filter((r) => (r.batch_code ?? '').toLowerCase().includes(q) || (r.product_name ?? '').toLowerCase().includes(q))
    : runs;

  return (
    <>
      <h1>Production</h1>
      <p className="subtitle">
        A run consumes raw materials from the oldest batches first and adds the
        finished bottles to stock. A 5-gallon run also uses one empty jug per jug filled.
        Enter every size made on one batch number together: each size is saved as its own run.
      </p>

      {error && <div className="notice error">{error}</div>}
      {msg && <div className="notice ok">{msg}</div>}

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>New production run</h2>
        <form onSubmit={run}>
          <div className="row">
            <div className="field">
              <label htmlFor="bn">Batch number{needsBatch ? '' : ' (optional)'}</label>
              <input id="bn" value={batchShown} style={{ width: 150 }} required={needsBatch}
                     onChange={(e) => { setBatchTouched(true); setBatch(e.target.value); }} />
              {!batchTouched && batchHint?.suggested && (
                <div className="muted small">Same as the {batchHint.brand ?? 'other'} run that day.</div>
              )}
              {batchTouched && batchHint?.suggested && batchShown.trim() && batchShown.trim() !== batchHint.suggested && (
                <div className="small bad-text">The {batchHint.brand ?? 'other'} run that day used {batchHint.suggested}.</div>
              )}
            </div>
            <div className="field">
              <label htmlFor="op">Operator</label>
              <input id="op" value={operator} onChange={(e) => setOperator(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="pd">Production date</label>
              <input id="pd" type="date" value={madeOn} max={todayInJamaica()}
                     onChange={(e) => setMadeOn(e.target.value)} />
              <div className="muted small">Blank means today.</div>
            </div>
          </div>

          <table className="run-lines" style={{ marginTop: 8 }}>
            <thead>
              <tr><th>Product and size</th><th>Cases</th><th>Loose bottles</th><th className="num">Bottles</th><th aria-label="Remove" /></tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const p = byId(l.productId);
                const lbpc = bpcOf(l.productId);
                const lock = brandLock(l.key);
                const taken = new Set(lines.filter((x) => x.key !== l.key).map((x) => x.productId));
                const options = products.filter((x) => !taken.has(x.id) && (!lock || (x.brand_id ?? '') === lock.id));
                return (
                  <Fragment key={l.key}>
                    <tr>
                      <td style={{ minWidth: 240 }}>
                        <select aria-label={`Size ${i + 1}`} required={i === 0} value={l.productId} style={{ width: '100%' }}
                                onChange={(e) => setLine(l.key, { productId: e.target.value, cases: '', loose: '', scrapped: '' })}>
                          <option value="">Select a product…</option>
                          {options.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>
                      </td>
                      <td>
                        {p && lbpc > 0 ? (
                          <>
                            <input type="number" min="0" aria-label={`${p.name} cases`} style={{ width: 100 }} value={l.cases}
                                   onChange={(e) => setLine(l.key, { cases: e.target.value })} />
                            <div className="muted small">{lbpc} a case</div>
                          </>
                        ) : <span className="muted small">{p ? 'in bottles' : ''}</span>}
                      </td>
                      <td>
                        <input type="number" min="0" aria-label={p ? `${p.name} ${lbpc > 0 ? 'loose bottles' : 'bottles'}` : `Size ${i + 1} bottles`}
                               style={{ width: 110 }} value={l.loose} disabled={!p}
                               placeholder={p && lbpc === 0 ? 'bottles' : ''}
                               onChange={(e) => setLine(l.key, { loose: e.target.value })} />
                      </td>
                      <td className="num">{p ? bottlesOf(l) : ''}</td>
                      <td className="num">
                        {lines.length > 1 && (
                          <button type="button" className="link-button bad-text" aria-label={`Remove size ${i + 1}`}
                                  onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>Remove</button>
                        )}
                      </td>
                    </tr>
                    {p?.is_returnable && (
                      <tr>
                        <td colSpan={5}>
                          <div className="field" style={{ margin: '0 0 4px' }}>
                            <label htmlFor={`js-${l.key}`}>Jugs scrapped on this run</label>
                            <input id={`js-${l.key}`} type="number" min="0" style={{ width: 150 }} value={l.scrapped}
                                   onChange={(e) => setLine(l.key, { scrapped: e.target.value })} />
                            <div className="muted small">Taken from the empties but found unusable: a business loss.</div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          <div className="row" style={{ alignItems: 'center', gap: 12, marginTop: 6 }}>
            <button type="button" className="secondary" disabled={lines.some((l) => !l.productId)}
                    onClick={() => setLines((ls) => [...ls, newLine()])}>+ Add another size</button>
            {first && (
              <span className="muted small">
                {first.brand_name ? `${first.brand_name} sizes only` : 'Same brand only'}: other brands have batch numbers of their own, so enter them separately.
              </span>
            )}
          </div>

          {bottles > 0 && (
            <p className="small">
              Total output: <strong>{bottles} bottles</strong>
              {chosen.length > 1 && <> across {chosen.length} sizes</>}
            </p>
          )}

          {check?.empties && (() => {
            const need = check.empties.needed;
            const short = Math.max(need - check.empties.onRecord, 0);
            return (
              <div className={`notice ${short > 0 ? 'warn' : 'info'}`}>
                This run uses <strong>{need}</strong> empt{need === 1 ? 'y' : 'ies'} from the{' '}
                {check.empties.material} ({check.empties.onRecord} on record).
                {short > 0 && (
                  <> That is {short} more than on record. It will still be saved — empties brought back
                    mid-round are recorded when the round is settled — but if the figure stays below zero,
                    count the empties.</>
                )}
              </div>
            );
          })()}

          {check && (
            <>
              <h2>Materials required</h2>
              <table>
                <thead>
                  <tr>
                    <th>Material</th><th className="num">Needed</th>
                    <th className="num">In stock</th><th className="num">Short by</th>
                    <th className="num">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {check.components.map((c) => (
                    <tr key={c.rawMaterialId}>
                      <td>{c.name}</td>
                      <td className="num">{c.required} {c.unitOfMeasure}</td>
                      <td className="num">{c.onHand}</td>
                      <td className="num">
                        {c.shortfall > 0
                          ? <span className="chip bad">{c.shortfall}</span>
                          : <span className="muted">—</span>}
                      </td>
                      <td className="num">{money(c.estimatedCostCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="total-line grand" style={{ maxWidth: 320, marginLeft: 'auto' }}>
                <span>Estimated material cost</span>
                <span>{money(check.estimatedCostCents)}</span>
              </div>

              {(check.noRecipe?.length ?? 0) > 0 && (
                <div className="notice warn">
                  {check.noRecipe!.join(', ')} {check.noRecipe!.length === 1 ? 'has' : 'have'} no bill of material, so nothing can be costed or
                  consumed. Set one up before running production.
                </div>
              )}
              {!check.canProduce && check.components.length > 0 && (
                <div className="notice warn">
                  There is not enough stock for this run. Receive more of the short
                  materials, or reduce the quantity.
                </div>
              )}
            </>
          )}

          {emptyLines.length > 0 && (
            <p className="small bad-text">Enter how many were made of {emptyLines.map((l) => byId(l.productId)?.name).join(', ')}, or remove {emptyLines.length === 1 ? 'that size' : 'those sizes'}.</p>
          )}
          <button disabled={busy || !check?.canProduce || emptyLines.length > 0 || (needsBatch && !batchShown.trim())} style={{ marginTop: 12 }}>
            {busy ? 'Recording…' : chosen.length > 1 ? `Record ${chosen.length} sizes` : 'Record production run'}
          </button>
        </form>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2 style={{ marginTop: 0 }}>Recent runs</h2>
          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="rr-find">Find batch or product</label>
            <input id="rr-find" value={find} placeholder="e.g. 2611" onChange={(e) => setFind(e.target.value)} />
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th>Date</th><th>Product</th><th>Batch</th><th>Operator</th>
              <th className="num">Output</th><th className="num">Material cost</th><th>Status</th>
              {isAdmin && <th aria-label="Actions" />}
            </tr>
          </thead>
          <tbody>
            {shownRuns.map((r) => (
              <Fragment key={r.id}>
              <tr>
                <td>{when(r.batch_date)}{r.run_number ? <div className="muted small">PR-{String(r.run_number).padStart(4, '0')}</div> : null}</td>
                <td>{r.product_name ?? '—'}</td>
                <td>{r.batch_code ?? <span className="muted">—</span>}</td>
                <td className="muted">{r.operator ?? '—'}</td>
                <td className="num">
                  {Number(r.total_bottles)} bottles
                  {Number(r.cases) > 0 && (
                    <div className="muted small">{Number(r.cases)} cases</div>
                  )}
                  {Number(r.jugs_scrapped) > 0 && (
                    <div className="muted small">{Number(r.jugs_scrapped)} jugs scrapped</div>
                  )}
                </td>
                <td className="num">{money(Number(r.material_cost_cents))}</td>
                <td><span className="chip ok">{r.status}</span></td>
                {isAdmin && (
                  <td className="num tx-nowrap">
                    {r.status === 'Completed' && fixing?.id !== r.id && (
                      <>
                        <button type="button" className="as-link small" onClick={() => openFix(r, 'edit')}>Edit…</button>{' '}
                        <button type="button" className="link-button bad-text" onClick={() => openFix(r, 'delete')}>Delete…</button>
                      </>
                    )}
                  </td>
                )}
              </tr>
              {fixing?.id === r.id && (
                <tr>
                  <td colSpan={isAdmin ? 8 : 7}>
                    <div className="panel" style={{ margin: '4px 0 8px', background: 'var(--surface-2, #f7f9fc)' }}>
                      {fixing.mode === 'delete' ? (
                        <>
                          <strong>Delete this run?</strong>
                          <p className="small" style={{ margin: '4px 0 8px' }}>
                            {Number(r.total_bottles)} {r.product_name} come back off stock and the materials{r.is_returnable ? ' and empties' : ''} go
                            back. Use it for a run entered twice or by mistake.
                          </p>
                        </>
                      ) : (
                        <>
                          <strong>Change this run</strong>
                          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                            <div className="field"><label htmlFor="fx-date">Production date</label>
                              <input id="fx-date" type="date" max={todayInJamaica()} value={fixing.date}
                                     onChange={(e) => setFixing({ ...fixing, date: e.target.value })} /></div>
                            {Number(r.bottles_per_case) > 0 && (
                              <div className="field"><label htmlFor="fx-cases">Cases</label>
                                <input id="fx-cases" inputMode="numeric" style={{ width: 90 }} value={fixing.cases}
                                       onChange={(e) => setFixing({ ...fixing, cases: e.target.value })} /></div>
                            )}
                            <div className="field"><label htmlFor="fx-loose">{Number(r.bottles_per_case) > 0 ? 'Loose bottles' : 'Bottles'}</label>
                              <input id="fx-loose" inputMode="numeric" style={{ width: 90 }} value={fixing.loose}
                                     onChange={(e) => setFixing({ ...fixing, loose: e.target.value })} /></div>
                            {r.is_returnable && (
                              <div className="field"><label htmlFor="fx-scr">Jugs scrapped</label>
                                <input id="fx-scr" inputMode="numeric" style={{ width: 90 }} value={fixing.scrapped}
                                       onChange={(e) => setFixing({ ...fixing, scrapped: e.target.value })} /></div>
                            )}
                            <div className="field"><label htmlFor="fx-batch">Batch number</label>
                              <input id="fx-batch" style={{ width: 130 }} value={fixing.batch}
                                     onChange={(e) => setFixing({ ...fixing, batch: e.target.value })} /></div>
                            <div className="field"><label htmlFor="fx-op">Operator</label>
                              <input id="fx-op" value={fixing.operator}
                                     onChange={(e) => setFixing({ ...fixing, operator: e.target.value })} /></div>
                          </div>
                          <p className="muted small" style={{ margin: '2px 0 6px' }}>
                            A new quantity adjusts stock and materials to match, as if it had been entered that way.
                            To change the product, delete the run and enter it again.
                          </p>
                        </>
                      )}
                      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                        <div className="field" style={{ flex: '1 1 260px' }}>
                          <label htmlFor="fx-why">{fixing.mode === 'delete' ? 'Why (required)' : 'Why (optional)'}</label>
                          <input id="fx-why" placeholder={fixing.mode === 'delete' ? 'e.g. entered twice' : 'e.g. wrong date'}
                                 value={fixing.reason} onChange={(e) => setFixing({ ...fixing, reason: e.target.value })} />
                        </div>
                        <button type="button" className={fixing.mode === 'delete' ? 'danger-soft' : undefined}
                                disabled={busy || (fixing.mode === 'delete' && !fixing.reason.trim())} onClick={saveFix}>
                          {fixing.mode === 'delete' ? (fixing.short ? 'It was never made: delete anyway' : 'Delete run') : 'Save changes'}</button>
                        <button type="button" className="secondary" onClick={() => setFixing(null)}>Cancel</button>
                      </div>
                    </div>
                  </td>
                </tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {runs.length === 0 && <p className="muted">No production runs recorded yet.</p>}
        {runs.length > 0 && shownRuns.length === 0 && <p className="muted">No runs match "{find.trim()}".</p>}
      </div>
    </>
  );
}
