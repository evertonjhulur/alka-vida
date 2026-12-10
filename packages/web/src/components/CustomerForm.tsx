import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import PlaceSearch, { addressFromPlace } from './PlaceSearch';

/**
 * Adding or editing a customer (Everton's revisions, 30 Sep 2026).
 *
 * It starts with the one question that decides the rest - a business or a
 * person - then asks for what that kind of customer has. The delivery zone
 * is a choice from the managed list, and shows the days that round runs; the
 * customer's own delivery days start from those and can be several. Billing
 * carries the price list, terms, how often they are invoiced (every delivery,
 * or one invoice a week or a month, due on receipt) and GCT exemption.
 *
 * Shared by the Customers list ("Add customer") and the Details tab of a
 * customer's own page, so the two can never ask different questions.
 */

export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export const PARISHES = [
  'Kingston', 'St Andrew', 'St Thomas', 'Portland', 'St Mary', 'St Ann',
  'Trelawny', 'St James', 'Hanover', 'Westmoreland', 'St Elizabeth',
  'Manchester', 'Clarendon', 'St Catherine',
] as const;
const PAYMENT_TERMS = ['Due on receipt', 'Cash on delivery', 'Net 15', 'Net 30', 'Net 60', 'Net 90'] as const;
const CYCLES: Array<[string, string, string]> = [
  ['PerDelivery', 'Every delivery', 'An invoice each time goods go out.'],
  ['Weekly', 'Once a week', 'One invoice each Monday for the week before (Mon–Sun), listing every delivery. Due by their payment terms.'],
  ['Monthly', 'Once a month', 'One invoice on the 1st for the month before, listing every delivery. Due by their payment terms.'],
];

interface Zone { id: string; name: string; retired_at: string | null; run_days: string[] | null }
interface Tier { id: string; name: string }

export interface CustomerFormValues {
  accountType: 'Corporate' | 'Individual' | '';
  name: string; contactPerson: string; phone: string; email: string;
  /** Copy addresses for emails, comma-separated (send screen, 28 Oct 2026). */
  ccEmails: string;
  addressLine1: string; addressLine2: string; city: string; parish: string;
  /** Where an accepted address search put it (10 Dec 2026): saved as the main pin after the customer is saved. */
  pickedPin?: { lat: number; lng: number } | null;
  /** Optional name for the main address, e.g. "Head office" (reminders, 25 Nov 2026). */
  addressLabel: string;
  deliveryAddress: string;
  deliveryZone: string; deliveryDays: string[]; routeSequence: string;
  priceTierId: string; paymentTerms: string; invoiceCycle: string;
  gctExempt: boolean; gctExemptRef: string;
  autoStatements: boolean; autoReminders: boolean;
  /** Statements by location (7 Dec 2026). */
  statementsByLocation: boolean;
  notes: string;
  deliveryInstructions: string; whatsapp: string;
  orderEmails: boolean; offers: boolean;
  cancelEmails: boolean; serviceEmails: boolean;
  /** Pays in full at the counter, no part payment (7 Oct 2026, point 12). */
  isWalkIn: boolean;
}

export const BLANK_CUSTOMER: CustomerFormValues = {
  accountType: '', name: '', contactPerson: '', phone: '', email: '', ccEmails: '',
  addressLine1: '', addressLine2: '', city: '', parish: '', addressLabel: '', deliveryAddress: '',
  deliveryZone: '', deliveryDays: [], routeSequence: '0',
  priceTierId: '', paymentTerms: '', invoiceCycle: 'PerDelivery',
  gctExempt: false, gctExemptRef: '', autoStatements: true, autoReminders: true, statementsByLocation: false, notes: '',
  deliveryInstructions: '', whatsapp: '', orderEmails: true, offers: true,
  cancelEmails: true, serviceEmails: true, isWalkIn: false,
};

/** A customer row from the API, as the form's values. */
export function customerToForm(c: Record<string, unknown>): CustomerFormValues {
  const s = (k: string) => (c[k] as string | null) ?? '';
  const hasParts = !!(c.address_line1 || c.city || c.parish);
  return {
    accountType: (c.account_type as 'Corporate' | 'Individual') ?? 'Corporate',
    // "No Email" or similar typed in the upload is not an address: it opens
    // blank, so the rest of the record can be saved (4 Dec 2026).
    name: s('name'), contactPerson: s('contact_person'), phone: s('phone'),
    email: s('email').includes('@') ? s('email') : '',
    ccEmails: s('cc_emails'),
    // Before addresses came in parts the whole thing sat in one line; it
    // opens in line 1 so nothing is lost.
    addressLine1: hasParts ? s('address_line1') : s('delivery_address'),
    addressLine2: s('address_line2'), city: s('city'), parish: s('parish'),
    addressLabel: s('address_label'),
    deliveryAddress: s('delivery_address'),
    deliveryZone: s('delivery_zone'),
    deliveryDays: Array.isArray(c.delivery_days) && (c.delivery_days as string[]).length
      ? c.delivery_days as string[] : (c.default_delivery_day ? [c.default_delivery_day as string] : []),
    routeSequence: String(c.route_sequence ?? 0),
    priceTierId: s('price_tier_id'), paymentTerms: s('payment_terms'),
    invoiceCycle: (c.invoice_cycle as string) || 'PerDelivery',
    gctExempt: !!c.gct_exempt, gctExemptRef: s('gct_exempt_ref'),
    autoStatements: c.auto_statements !== false, autoReminders: c.auto_reminders !== false,
    statementsByLocation: !!c.statements_by_location,
    notes: s('notes'),
    deliveryInstructions: s('delivery_instructions'), whatsapp: s('whatsapp'),
    orderEmails: c.order_emails !== false, offers: !c.marketing_opt_out,
    cancelEmails: c.cancel_emails !== false, serviceEmails: c.service_emails !== false,
    isWalkIn: !!c.is_walk_in,
  };
}

/** The form's values as the API wants them. */
export function formToPayload(f: CustomerFormValues) {
  return {
    accountType: f.accountType || 'Corporate',
    name: f.name.trim(),
    contactPerson: f.accountType === 'Individual' ? null : (f.contactPerson || null),
    phone: f.phone, email: f.email,
    ccEmails: f.ccEmails.trim() || null,
    addressLine1: f.addressLine1 || null, addressLine2: f.addressLine2 || null,
    city: f.city || null, parish: f.parish || null,
    addressLabel: f.addressLabel.trim() || null,
    deliveryZone: f.deliveryZone || null,
    deliveryDays: f.deliveryDays,
    routeSequence: Number(f.routeSequence) || 0,
    priceTierId: f.priceTierId || null,
    // Weekly / monthly customers keep the terms the office sets (3 Nov 2026);
    // left blank, their period invoice is due on receipt.
    paymentTerms: f.paymentTerms || (f.invoiceCycle !== 'PerDelivery' ? 'Due on receipt' : null),
    invoiceCycle: f.invoiceCycle,
    gctExempt: f.gctExempt, gctExemptRef: f.gctExempt ? (f.gctExemptRef || null) : null,
    autoStatements: f.autoStatements, autoReminders: f.autoReminders,
    statementsByLocation: f.statementsByLocation,
    notes: f.notes || null,
    deliveryInstructions: f.deliveryInstructions || null,
    whatsapp: f.whatsapp || null,
    orderEmails: f.orderEmails, marketingOptOut: !f.offers,
    cancelEmails: f.cancelEmails, serviceEmails: f.serviceEmails,
    isWalkIn: f.isWalkIn,
  };
}

/**
 * One part of the form, for the tabs on a customer's Details (UX review,
 * 11 Oct 2026: the whole form was one 2,100px page). Each part saves the
 * whole record, with the other parts as they were last saved. Adding a
 * customer shows every part on one page.
 */
export type CustomerFormPart = 'contact' | 'billing' | 'emails';

export default function CustomerForm({
  initial, isNew, busy, onSubmit, onCancel, submitLabel, part,
}: {
  initial: CustomerFormValues;
  isNew: boolean;
  busy: boolean;
  onSubmit: (v: CustomerFormValues) => void;
  onCancel?: () => void;
  submitLabel?: string;
  part?: CustomerFormPart;
}) {
  const shows = (k: CustomerFormPart) => !part || part === k;
  const [f, setF] = useState<CustomerFormValues>(initial);
  const [zones, setZones] = useState<Zone[]>([]);
  const [tiers, setTiers] = useState<Tier[]>([]);

  useEffect(() => {
    api.get<Zone[]>('/api/zones').then(setZones).catch(() => {});
    api.get<Tier[]>('/api/price-tiers').then(setTiers).catch(() => {});
  }, []);
  useEffect(() => { setF(initial); }, [initial]);
  /** The price list was picked by hand on this new customer, so the type no longer sets it. */
  const [tierTouched, setTierTouched] = useState(false);

  /**
   * A NEW customer starts on the price list for their kind (19 Nov 2026):
   * a person on "Retail", a business on "Corporate" - the same lists the
   * portal's sign-up uses, found by name, so a renamed "Retail - held" is
   * left to the customers already on it. Staff can still pick another.
   */
  function chooseType(k: 'Corporate' | 'Individual') {
    const listFor = tiers.find((t) => t.name.trim().toLowerCase() === (k === 'Individual' ? 'retail' : 'corporate'));
    setF((v) => ({
      ...v, accountType: k,
      ...(isNew && !tierTouched && listFor ? { priceTierId: listFor.id } : {}),
    }));
  }

  const set = <K extends keyof CustomerFormValues>(k: K, v: CustomerFormValues[K]) =>
    setF((cur) => ({ ...cur, [k]: v }));
  const zone = zones.find((z) => z.name === f.deliveryZone);
  const zoneDays = zone?.run_days ?? [];

  /** Choosing a zone fills in the days it runs, unless days were already picked. */
  function chooseZone(name: string) {
    const z = zones.find((x) => x.name === name);
    setF((cur) => ({
      ...cur, deliveryZone: name,
      deliveryDays: cur.deliveryDays.length === 0 && z?.run_days?.length ? [...z.run_days] : cur.deliveryDays,
    }));
  }
  const toggleDay = (d: string) => setF((cur) => ({
    ...cur,
    deliveryDays: cur.deliveryDays.includes(d)
      ? cur.deliveryDays.filter((x) => x !== d)
      : DAYS.filter((x) => x === d || cur.deliveryDays.includes(x)),
  }));
  const offRound = f.deliveryDays.filter((d) => zoneDays.length && !zoneDays.includes(d));
  const business = f.accountType !== 'Individual';

  const submit = (e: React.FormEvent) => { e.preventDefault(); onSubmit(f); };

  return (
    <form onSubmit={submit} className="customer-form">
      {shows('contact') && (
      <div className="field">
        <span className="label">What kind of customer?</span>
        <div className="seg" role="group" aria-label="Customer type">
          {([['Corporate', 'A business'], ['Individual', 'A person']] as const).map(([k, label]) => (
            <button key={k} type="button" className={f.accountType === k ? 'active' : ''}
                    aria-pressed={f.accountType === k} onClick={() => chooseType(k)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      )}

      {isNew && !f.accountType ? (
        <p className="muted small">Choose one to carry on.</p>
      ) : (
        <>
          {shows('contact') && (<>
          <fieldset className="form-block">
            <legend>{business ? 'The business' : 'The person'}</legend>
            <div className="row">
              <div className="field grow">
                <label htmlFor="cf-name">{business ? 'Business name *' : 'Full name *'}</label>
                <input id="cf-name" required value={f.name} onChange={(e) => set('name', e.target.value)} />
              </div>
              {business && (
                <div className="field grow">
                  <label htmlFor="cf-contact">Contact person</label>
                  <input id="cf-contact" value={f.contactPerson}
                         onChange={(e) => set('contactPerson', e.target.value)} />
                </div>
              )}
            </div>
            <div className="row">
              <div className="field">
                <label htmlFor="cf-phone">Phone *</label>
                <input id="cf-phone" required value={f.phone} onChange={(e) => set('phone', e.target.value)} />
              </div>
              <div className="field grow">
                {/* Optional for now (4 Dec 2026): some customers have no email. */}
                <label htmlFor="cf-email">Email</label>
                <input id="cf-email" type="email" value={f.email}
                       placeholder={isNew ? 'Leave blank if they have none' : 'None on file'}
                       onChange={(e) => set('email', e.target.value)} />
                {!f.email.trim() && (
                  <div className="muted small" style={{ marginTop: 4 }}>
                    No email: no emailed invoices, statements or reminders, and no website access. Send things by WhatsApp or print them.
                  </div>
                )}
              </div>
              <div className="field">
                <label htmlFor="cf-wa">WhatsApp (if not the phone)</label>
                <input id="cf-wa" type="tel" value={f.whatsapp} onChange={(e) => set('whatsapp', e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="cf-cc">Copy emails to (Cc)</label>
              <input id="cf-cc" value={f.ccEmails} style={{ width: '100%', maxWidth: 520 }}
                     placeholder="e.g. accounts@company.com, manager@company.com"
                     onChange={(e) => set('ccEmails', e.target.value)} />
              <div className="muted small" style={{ marginTop: 4 }}>Optional. These addresses are put in Cc when invoices, statements and other emails go to this customer. They can be removed on any one email.</div>
            </div>
          </fieldset>

          <fieldset className="form-block">
            <legend>Where we deliver</legend>
            <div className="field">
              <label htmlFor="cf-alabel">Name for this address (optional)</label>
              <input id="cf-alabel" value={f.addressLabel} placeholder="Head office, Home…" style={{ maxWidth: 320 }}
                     onChange={(e) => set('addressLabel', e.target.value)} />
              <div className="muted small" style={{ marginTop: 4 }}>Used in order reminders, e.g. "delivering to Head office, 12 Hope Road".</div>
            </div>
            <div style={{ marginBottom: 8 }}>
              <PlaceSearch id="cf-find" label="Search for the address (fills the boxes below)"
                           onPick={(p) => setF((x) => ({ ...x, ...addressFromPlace(p, x), pickedPin: { lat: p.lat, lng: p.lng } }))} />
              {f.pickedPin && <div className="muted small" style={{ marginTop: 4 }}>The map pin is saved with it, unless one was already placed by hand or by the driver.</div>}
            </div>
            <div className="row">
              <div className="field grow">
                <label htmlFor="cf-a1">Address</label>
                <input id="cf-a1" value={f.addressLine1} placeholder="Street and number"
                       onChange={(e) => set('addressLine1', e.target.value)} />
              </div>
              <div className="field grow">
                <label htmlFor="cf-a2">Address line 2</label>
                <input id="cf-a2" value={f.addressLine2} placeholder="Building, plaza, suite"
                       onChange={(e) => set('addressLine2', e.target.value)} />
              </div>
            </div>
            <div className="row">
              <div className="field">
                <label htmlFor="cf-city">Town or district</label>
                <input id="cf-city" value={f.city} onChange={(e) => set('city', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="cf-parish">Parish</label>
                <select id="cf-parish" value={f.parish} onChange={(e) => set('parish', e.target.value)}>
                  <option value="">Choose…</option>
                  {PARISHES.map((p) => <option key={p}>{p}</option>)}
                  {f.parish && !PARISHES.includes(f.parish as typeof PARISHES[number])
                    && <option>{f.parish}</option>}
                </select>
              </div>
              <div className="field">
                <label htmlFor="cf-zone">Delivery zone</label>
                <select id="cf-zone" value={f.deliveryZone} onChange={(e) => chooseZone(e.target.value)}>
                  <option value="">None (collects or walks in)</option>
                  {zones.filter((z) => !z.retired_at || z.name === f.deliveryZone).map((z) => (
                    <option key={z.id} value={z.name}>
                      {z.name}{z.run_days?.length ? ` — ${z.run_days.join(', ')}` : ''}
                    </option>
                  ))}
                  {f.deliveryZone && !zones.some((z) => z.name === f.deliveryZone) && (
                    <option value={f.deliveryZone}>{f.deliveryZone} (not a listed zone)</option>
                  )}
                </select>
              </div>
              <div className="field">
                <label htmlFor="cf-seq">Visit order on the round</label>
                <input id="cf-seq" type="number" min="0" style={{ width: 110 }} value={f.routeSequence}
                       onChange={(e) => set('routeSequence', e.target.value)} />
              </div>
            </div>
            <div className="field">
              <span className="label">Delivery days</span>
              <div className="day-picks" role="group" aria-label="Delivery days">
                {DAYS.map((d) => (
                  <button key={d} type="button" aria-pressed={f.deliveryDays.includes(d)}
                          className={`day-pick${f.deliveryDays.includes(d) ? ' on' : ''}${zoneDays.includes(d) ? ' runs' : ''}`}
                          onClick={() => toggleDay(d)}>{d}</button>
                ))}
              </div>
              <div className="muted small" style={{ marginTop: 4 }}>
                {zone
                  ? zoneDays.length
                    ? <>The {zone.name} round runs {zoneDays.join(', ')} (underlined). Pick as many days as they take deliveries.</>
                    : <>The {zone.name} round has no set days yet (set them under Delivery zones).</>
                  : 'Choose a zone to see the days its round runs.'}
              </div>
              {offRound.length > 0 && (
                <div className="notice warn" style={{ marginTop: 8, marginBottom: 0 }}>
                  The {zone?.name} round does not run on {offRound.join(', ')}. Orders for those days
                  start a round of their own.
                </div>
              )}
            </div>
            {!f.deliveryZone && (
              <div className="notice warn" style={{ marginBottom: 0 }}>
                Without a delivery zone their delivery orders cannot go on a round by themselves.
                Leave it blank only for customers who collect or walk in.
              </div>
            )}
            <div className="field" style={{ marginTop: 12 }}>
              <label htmlFor="cf-di">Delivery notes for the driver</label>
              <input id="cf-di" style={{ width: '100%' }} value={f.deliveryInstructions}
                     placeholder="Gate code, where to leave it, who to ask for"
                     onChange={(e) => set('deliveryInstructions', e.target.value)} />
              <div className="muted small">Shown on the delivery round under their order. The customer can change it in their portal profile.</div>
            </div>
          </fieldset>

          <div className="field">
            <label htmlFor="cf-notes">Notes</label>
            <input id="cf-notes" style={{ width: '100%' }} value={f.notes}
                   onChange={(e) => set('notes', e.target.value)} />
          </div>
          </>)}

          {shows('billing') && (<>
          <fieldset className="form-block">
            <legend>Prices and billing</legend>
            <div className="row">
              <div className="field">
                <label htmlFor="cf-tier">Price list</label>
                <select id="cf-tier" value={f.priceTierId} onChange={(e) => { setTierTouched(true); set('priceTierId', e.target.value); }}>
                  <option value="">List price</option>
                  {tiers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="cf-terms">Payment terms</label>
                <select id="cf-terms" value={f.paymentTerms || (f.invoiceCycle !== 'PerDelivery' ? 'Due on receipt' : '')}
                        onChange={(e) => set('paymentTerms', e.target.value)}>
                  {f.invoiceCycle === 'PerDelivery' && <option value="">Not set</option>}
                  {PAYMENT_TERMS.map((t) => <option key={t} value={t}>{t}</option>)}
                  {f.paymentTerms && !PAYMENT_TERMS.includes(f.paymentTerms as typeof PAYMENT_TERMS[number])
                    && <option value={f.paymentTerms}>{f.paymentTerms}</option>}
                </select>
              </div>
            </div>
            <div className="field">
              <span className="label">How often we invoice them</span>
              <div className="seg seg-small" role="group" aria-label="Invoice cycle">
                {CYCLES.map(([k, label]) => (
                  <button key={k} type="button" className={f.invoiceCycle === k ? 'active' : ''}
                          aria-pressed={f.invoiceCycle === k} onClick={() => set('invoiceCycle', k)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="muted small" style={{ marginTop: 4 }}>
                {CYCLES.find(([k]) => k === f.invoiceCycle)?.[2]}
              </div>
            </div>
            <div className="row" style={{ alignItems: 'center' }}>
              <label className="check">
                <input type="checkbox" checked={f.gctExempt}
                       onChange={(e) => set('gctExempt', e.target.checked)} />
                GCT exempt
              </label>
              {f.gctExempt && (
                <div className="field grow" style={{ marginBottom: 0, maxWidth: 360 }}>
                  <label htmlFor="cf-gref">Exemption certificate or letter no.</label>
                  <input id="cf-gref" value={f.gctExemptRef} placeholder="Printed on their invoices"
                         onChange={(e) => set('gctExemptRef', e.target.value)} />
                </div>
              )}
            </div>
            <label className="check" style={{ marginTop: 8 }}>
              <input type="checkbox" checked={f.isWalkIn} onChange={(e) => set('isWalkIn', e.target.checked)} />
              Walk-in: pays in full at the counter (no part payment, no account)
            </label>
            {/* Statements by location (7 Dec 2026): a company with several addresses, like Broken Plate. */}
            <label className="check" style={{ marginTop: 8 }}>
              <input type="checkbox" checked={f.statementsByLocation}
                     onChange={(e) => set('statementsByLocation', e.target.checked)} />
              Statements by location
            </label>
            <div className="muted small" style={{ marginTop: 2, marginLeft: 26 }}>
              Their statement shows what each address owes, with each address's invoices and payments under its own
              heading. Each address can also get a statement of its own, and weekly or monthly invoices are raised
              one per address.
            </div>
          </fieldset>
          </>)}

          {shows('emails') && (
          <fieldset className="form-block">
            <legend>Emails we send them on our own</legend>
            <label className="check">
              <input type="checkbox" checked={f.orderEmails}
                     onChange={(e) => set('orderEmails', e.target.checked)} />
              Order confirmations (placed, delivered, moved to another day)
            </label>
            <label className="check">
              <input type="checkbox" checked={f.cancelEmails}
                     onChange={(e) => set('cancelEmails', e.target.checked)} />
              Order cancelled
            </label>
            <label className="check">
              <input type="checkbox" checked={f.serviceEmails}
                     onChange={(e) => set('serviceEmails', e.target.checked)} />
              Service announcements (closures, holidays, delivery-day changes)
            </label>
            <label className="check">
              <input type="checkbox" checked={f.offers}
                     onChange={(e) => set('offers', e.target.checked)} />
              News and special offers
            </label>
            <label className="check">
              <input type="checkbox" checked={f.autoStatements}
                     onChange={(e) => set('autoStatements', e.target.checked)} />
              Monthly statement, when they owe something
            </label>
            <label className="check">
              <input type="checkbox" checked={f.autoReminders}
                     onChange={(e) => set('autoReminders', e.target.checked)} />
              Reminders when an invoice is overdue
            </label>
            <p className="muted small" style={{ margin: '4px 0 0' }}>
              Statements and reminders only go when switched on under Settings › Emails &amp; ordering.
            </p>
          </fieldset>
          )}

          <div className="row">
            <button disabled={busy || !f.accountType}>
              {busy ? 'Saving…' : submitLabel ?? (isNew ? 'Add customer' : 'Save changes')}
            </button>
            {onCancel && <button type="button" className="secondary" onClick={onCancel}>Cancel</button>}
          </div>
        </>
      )}
    </form>
  );
}
