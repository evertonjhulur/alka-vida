/** A place picked in the address search, and our address boxes from it (10 Dec 2026). See components/PlaceSearch.tsx. */

export interface PickedPlace {
  lat: number; lng: number; address: string; line1: string; town: string; parish: string;
  /** The suggestion's main words, e.g. "Sovereign Centre" or "12 Hope Road". */
  name?: string;
}

export interface AddressBoxes { addressLine1: string; addressLine2: string; city: string; parish: string }

/**
 * Our address boxes from a place picked in the search (10 Dec 2026): the
 * street on line 1; a business, plaza or landmark name on line 2 (or on
 * line 1 when Google has no street for it); then town and parish. Line 2 is
 * kept as it was when the place has no name of its own.
 */
export function addressFromPlace(p: PickedPlace, keep: Partial<AddressBoxes> = {}): AddressBoxes {
  const street = p.line1.trim();
  const name = (p.name ?? '').trim();
  const same = (a: string, b: string) => !!a && !!b && (a.toLowerCase().includes(b.toLowerCase()) || b.toLowerCase().includes(a.toLowerCase()));
  const named = name && !same(name, street) && !/^\d/.test(name) ? name : '';
  const line1 = street || name || p.address.split(',')[0]?.trim() || '';
  return {
    addressLine1: line1,
    addressLine2: street && named ? named : (keep.addressLine2 ?? ''),
    city: p.town || (p.parish ? '' : keep.city ?? ''),
    parish: p.parish || keep.parish || '',
  };
}
