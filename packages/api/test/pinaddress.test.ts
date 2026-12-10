/**
 * An accepted address search fills the address too, not just the pin
 * (Everton, 10 Dec 2026). From the forms, a searched pin never replaces one
 * a person placed.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setupFixture, type Fixture } from './helpers.ts';
import { setCustomerPin, customerPins } from '../src/services/locations.ts';
import { saveAddress } from '../src/services/customers.ts';

let f: Fixture;
before(async () => { f = await setupFixture(); });
after(async () => { await f.close(); });

describe('Pin and address from the map search', () => {
  test('main address: pin and the address boxes saved together', async () => {
    await setCustomerPin(f.db, f.office, f.customerId, {
      lat: 18.0234, lng: -76.7801,
      address: { addressLine1: '106 Hope Road', addressLine2: 'Sovereign Centre', city: 'Liguanea', parish: 'St Andrew' },
    });
    const c = await f.db.one<Record<string, unknown>>(
      `SELECT address_line1, address_line2, city, parish, delivery_address, lat, location_source FROM customers WHERE id = $1`, [f.customerId]);
    assert.equal(c.address_line1, '106 Hope Road');
    assert.equal(c.address_line2, 'Sovereign Centre');
    assert.equal(c.city, 'Liguanea');
    assert.equal(c.parish, 'St Andrew');
    assert.equal(c.delivery_address, '106 Hope Road, Sovereign Centre, Liguanea, St Andrew');
    assert.equal(Number(c.lat), 18.0234);
    assert.equal(c.location_source, 'Office');
    const pins = await customerPins(f.db, f.customerId);
    assert.equal((pins[0] as Record<string, unknown>).address_line1, '106 Hope Road');
  });

  test('an extra address, and a first line is required', async () => {
    const { id } = await saveAddress(f.db, f.office, f.customerId, null, { label: 'Warehouse', addressLine1: 'Old street', isDelivery: true } as never);
    await setCustomerPin(f.db, f.office, f.customerId, {
      addressId: id, lat: 17.99, lng: -76.85, address: { addressLine1: '7 Marcus Garvey Drive', city: 'Kingston 11', parish: 'Kingston' },
    });
    const a = await f.db.one<Record<string, unknown>>(`SELECT address_line1, address_line2, city, parish, lat FROM customer_addresses WHERE id = $1`, [id]);
    assert.equal(a.address_line1, '7 Marcus Garvey Drive');
    assert.equal(a.address_line2, null);
    assert.equal(a.parish, 'Kingston');
    await assert.rejects(() => setCustomerPin(f.db, f.office, f.customerId, {
      addressId: id, lat: 17.99, lng: -76.85, address: { addressLine1: '  ', city: 'x' },
    }), /first line/);
  });

  test('from the forms, a person-placed pin is kept; an approximate one is replaced', async () => {
    // The main pin is an Office one from the first test.
    const kept = await setCustomerPin(f.db, f.office, f.customerId, { lat: 18.1, lng: -76.9, keepPersonPin: true });
    assert.equal(kept.kept, true);
    let c = await f.db.one<{ lat: number }>(`SELECT lat FROM customers WHERE id = $1`, [f.customerId]);
    assert.equal(Number(c.lat), 18.0234);

    await f.db.query(`UPDATE customers SET location_source = 'Approximate' WHERE id = $1`, [f.customerId]);
    const moved = await setCustomerPin(f.db, f.office, f.customerId, { lat: 18.1, lng: -76.9, keepPersonPin: true });
    assert.equal(moved.kept, false);
    c = await f.db.one<{ lat: number }>(`SELECT lat FROM customers WHERE id = $1`, [f.customerId]);
    assert.equal(Number(c.lat), 18.1);
  });
});
