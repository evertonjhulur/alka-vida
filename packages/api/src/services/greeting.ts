/**
 * The name a customer is greeted by (Everton, 26 Nov 2026, first for the
 * WhatsApp order reminders; 30 Nov 2026 also the emails' {name} blank).
 */

const COURTESY = /^(mr|mrs|ms|miss|mstr)\.?$/i;
const STANDING = /^(dr|fr|rev|revd|pastor|pst|prof|sis|bro|deacon|deaconess|deconess)\.?$/i;

/**
 * How the reminder greets them (Everton, 26 Nov 2026): the first name, which
 * feels personal, not the full name or the company. "Andrea Fullwood/Will
 * Arcwelding" -> "Andrea"; "ALAN WILES" -> "Alan"; "Ms. Alicia Brown" ->
 * "Alicia". A title that IS the greeting stays with the surname: "Ms. Frasier",
 * "Dr. Kevin Harvey" -> "Dr. Harvey", "Fr. Clifton Harris" -> "Fr. Harris".
 */
export function greetingName(raw: string | null | undefined): string {
  const first = String(raw ?? '').split(/[\/&]|\band\b/i)[0].replace(/\([^)]*\)/g, ' ').trim();
  const words = first.split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  const tidy = (w: string) => (w === w.toUpperCase() && /[A-Z]{2}/.test(w)
    ? w.charAt(0) + w.slice(1).toLowerCase() : w);
  const t = words[0];
  if (STANDING.test(t) && words.length > 1) {
    const title = t.replace(/\.?$/, '.');
    return `${title.charAt(0).toUpperCase()}${title.slice(1).toLowerCase()} ${tidy(words[words.length - 1])}`;
  }
  if (COURTESY.test(t)) {
    if (words.length === 2) return `${t.replace(/\.?$/, '.')} ${tidy(words[1])}`;
    if (words.length > 2) return tidy(words[1]);
    return '';
  }
  return tidy(t);
}


/**
 * Who an email to this customer greets: the contact person's first name; an
 * individual with no contact person, their own; a business with none, nobody
 * ("Good day,").
 */
export function customerGreeting(c: { name: string; contact_person?: string | null; account_type?: string | null }): string {
  return greetingName(c.contact_person) || (c.account_type === 'Individual' ? greetingName(c.name) : '');
}
