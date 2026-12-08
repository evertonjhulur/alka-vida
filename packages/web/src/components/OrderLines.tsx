import { useState, type ReactNode } from 'react';
import { money } from '../lib/format';
import { unitCount } from '../lib/charges';

/**
 * An invoice that covers several orders, one row per order (Everton,
 * 7 Dec 2026): its date, SO number, how it went, how much, and its total;
 * its products underneath, a click away. The grouping comes from the server
 * (services/invoicegroups.ts), the same one the PDF prints, so the page and
 * the PDF never disagree. Used on the office's invoice page and the portal's.
 */

export interface OrderGroupView {
  orderId: string | null;
  orderNumber: string | null;
  date: string;
  how: string;
  customerPo: string | null;
  lineIds: string[];
  grossCents: number;
  discountCents: number;
  amountCents: number;
}

export interface OrderGroupsView {
  discountsOnOrders: boolean;
  groups: OrderGroupView[];
}

type LineLike = Record<string, unknown> & { id?: string };

const n = (v: unknown) => Number(v ?? 0) || 0;

/** "7 cases of 4", "1 bottle", "3 deliveries". */
function quantity(l: LineLike): string {
  if (l.is_charge) return unitCount(n(l.loose_bottles), l.charge_unit as string | null);
  const bpc = n(l.bottles_per_case);
  if (bpc > 0) return `${n(l.cases)} ${n(l.cases) === 1 ? 'case' : 'cases'} of ${bpc}`;
  return `${n(l.loose_bottles)} ${n(l.loose_bottles) === 1 ? 'bottle' : 'bottles'}`;
}

/** "Collected · 5 items · 55 cases": the same words as the PDF. */
function summary(g: OrderGroupView, lines: LineLike[]): string {
  let cases = 0; let loose = 0;
  for (const l of lines) {
    if (l.is_charge || l.is_bottle_charge) continue;
    cases += n(l.cases); loose += n(l.loose_bottles);
  }
  const count = `${lines.length} ${lines.length === 1 ? 'item' : 'items'}`;
  const qty = [cases > 0 ? `${cases} ${cases === 1 ? 'case' : 'cases'}` : '',
    loose > 0 ? `${loose} ${loose === 1 ? 'bottle' : 'bottles'}` : ''].filter(Boolean).join(' + ');
  return [g.how, count, qty].filter(Boolean).join(' · ');
}

export default function OrderLines({ grouped, lines, dateText, placeOf }: {
  grouped: OrderGroupsView;
  lines: LineLike[];
  dateText: (iso: string) => string;
  /** "To: Alti" under an order, when the invoice covers several places. */
  placeOf?: (orderId: string) => string | undefined;
}) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  const byId = new Map(lines.map((l) => [String(l.id ?? ''), l]));
  const all = open.size === grouped.groups.length;
  const toggle = (k: number) => setOpen((s) => {
    const next = new Set(s);
    if (next.has(k)) next.delete(k); else next.add(k);
    return next;
  });

  return (
    <>
      <div className="order-lines-bar">
        <span className="muted small">{grouped.groups.length} orders on this invoice</span>
        <button type="button" className="link-button small"
                onClick={() => setOpen(all ? new Set() : new Set(grouped.groups.map((_, k) => k)))}>
          {all ? 'Hide all products' : 'Show all products'}
        </button>
      </div>
      <div className="table-scroll">
        <table className="paper-lines order-lines">
          <thead>
            <tr><th>Date</th><th>Order</th><th>Details</th><th className="num">Amount</th></tr>
          </thead>
          <tbody>
            {grouped.groups.map((g, k) => {
              const its = g.lineIds.map((id) => byId.get(id)).filter(Boolean) as LineLike[];
              const shown = open.has(k);
              const place = g.orderId && placeOf ? placeOf(g.orderId) : undefined;
              const rows: ReactNode[] = [
                <tr key={`o${k}`} className="order-row">
                  <td className="small">{dateText(g.date)}</td>
                  <td><strong>{g.orderNumber ?? '-'}</strong></td>
                  <td>
                    {summary(g, its)}
                    {(g.customerPo || place) && (
                      <div className="muted small">
                        {[g.customerPo ? `Your PO ${g.customerPo}` : '', place ? `To: ${place}` : ''].filter(Boolean).join(' · ')}
                      </div>
                    )}
                    <div>
                      <button type="button" className="link-button small" aria-expanded={shown} onClick={() => toggle(k)}>
                        {shown ? 'Hide products' : `Show ${its.length === 1 ? 'product' : `${its.length} products`}`}
                      </button>
                    </div>
                  </td>
                  <td className="num"><strong>{money(g.amountCents)}</strong></td>
                </tr>,
              ];
              if (shown) {
                rows.push(
                  <tr key={`p${k}`} className="order-items">
                    <td />
                    <td colSpan={3}>
                      <table>
                        <tbody>
                          {its.map((l, j) => {
                            const cased = n(l.bottles_per_case) > 0;
                            const unit = cased ? n(l.price_per_case_cents) : n(l.price_per_bottle_cents);
                            const each = cased ? n(l.value_per_case_cents) : n(l.value_per_bottle_cents);
                            const units = cased ? n(l.cases) : n(l.loose_bottles);
                            return (
                              <tr key={j}>
                                <td>{String(l.product_name ?? '')}</td>
                                <td>{quantity(l)}</td>
                                <td className="num">{l.complimentary
                                  ? <span title={(l.comp_reason as string) ?? undefined}><span className="chip ok">Complimentary</span>
                                      {each > 0 && <span className="muted small"> value {money(each * units)}</span>}</span>
                                  : `× ${money(unit)}`}</td>
                                <td className="num">{money(n(l.line_total_cents))}</td>
                              </tr>
                            );
                          })}
                          {g.discountCents > 0 && (
                            <tr><td>Discount</td><td /><td /><td className="num">−{money(g.discountCents)}</td></tr>
                          )}
                        </tbody>
                      </table>
                    </td>
                  </tr>,
                );
              }
              return rows;
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
