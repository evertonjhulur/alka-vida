/** Address boxes from a picked place (10 Dec 2026). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressFromPlace } from '../src/lib/placeAddress.ts';

const base = { lat: 18, lng: -76.8, address: '', line1: '', town: '', parish: '' };

test('a street address: street on line 1, line 2 kept', () => {
  const a = addressFromPlace({ ...base, name: '12 Hope Road', line1: '12 Hope Road', town: 'Liguanea', parish: 'St Andrew', address: '12 Hope Road, Kingston' },
    { addressLine2: 'Apt 3', city: 'Old town', parish: 'Kingston' });
  assert.deepEqual(a, { addressLine1: '12 Hope Road', addressLine2: 'Apt 3', city: 'Liguanea', parish: 'St Andrew' });
});

test('a business with a street: its name on line 2', () => {
  const a = addressFromPlace({ ...base, name: 'Sovereign Centre', line1: '106 Hope Road', town: 'Liguanea', parish: 'St Andrew' });
  assert.equal(a.addressLine1, '106 Hope Road');
  assert.equal(a.addressLine2, 'Sovereign Centre');
});

test('a place with no street: its name on line 1', () => {
  const a = addressFromPlace({ ...base, name: 'Portmore Mall', line1: '', town: 'Portmore', parish: 'St Catherine', address: 'Portmore Mall, Portmore' });
  assert.equal(a.addressLine1, 'Portmore Mall');
  assert.equal(a.parish, 'St Catherine');
});
