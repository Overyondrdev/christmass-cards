// Admin list filters: the pure logic behind the "All clients" filter bar (no DOM), shared by public/admin.js and
// the tests. Filtering is client-side: the admin page already loads every client (GET /api/clients?scope=all).

/** Every filter the bar has, with its "show everything" value. The keys are also the URL query parameters. */
export const FILTER_KEYS = ['q', 'added_by', 'verify', 'status', 'department', 'country', 'upload'];
export const emptyFilters = () => Object.fromEntries(FILTER_KEYS.map((k) => [k, '']));

/**
 * Does this address need its uploader to verify / confirm it?
 * Derived from the stored status, no new data: `needs_review` means the address check flagged it (the street or
 * postal code couldn't be found, or a correction was suggested and the person kept what they typed) and nobody on
 * the card team has marked it as checked yet (that sets `reviewed`). `verified`, `reviewed` and `unverified`
 * ("basic check passed", counted as ready to send) don't.
 */
export const needsVerification = (c) => c.status === 'needs_review';

/** The display name for a staff email: from the Yondr directory if we have it, else the email. */
export const personName = (email, names = {}) => (names[email] && names[email].trim()) || email;

/**
 * The people who added clients, from the data itself: [{ email, name, total, needs }], sorted by name.
 * `names` maps email -> directory name (may be empty).
 */
export function uploaders(items, names = {}) {
  const by = new Map();
  for (const c of items) {
    const p = by.get(c.added_by) || { email: c.added_by, name: personName(c.added_by, names), total: 0, needs: 0 };
    p.total += 1;
    if (needsVerification(c)) p.needs += 1;
    by.set(c.added_by, p);
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.email.localeCompare(b.email));
}

/** Does one client pass the filters? `except` skips one key (for counts like "Needs verification (N)"). */
export function matches(c, f, except = '') {
  const on = (k) => k !== except && f[k];
  if (on('added_by') && c.added_by !== f.added_by) return false;
  if (on('verify') && !needsVerification(c)) return false;
  if (on('status') && c.status !== f.status) return false;
  if (on('country') && c.country !== f.country) return false;
  if (on('upload') && String(c.upload_id) !== f.upload) return false;
  if (on('department') && (f.department === 'Not set' ? c.department : c.department !== f.department)) return false;
  if (on('q')) {
    const q = f.q.toLowerCase();
    const text = [c.name, c.company, c.title, c.line1, c.city, c.region, c.postal_code, c.added_by, c.email, c.department].join(' ').toLowerCase();
    if (!text.includes(q)) return false;
  }
  return true;
}
export const applyFilters = (items, f, except = '') => items.filter((c) => matches(c, f, except));

/** Filters from a URL query string (unknown keys ignored), so a filtered view can be shared as a link. */
export function filtersFromQuery(search) {
  const p = new URLSearchParams(search);
  const f = emptyFilters();
  for (const k of FILTER_KEYS) if (p.get(k)) f[k] = p.get(k).slice(0, 200);
  if (f.added_by) f.added_by = f.added_by.toLowerCase();
  if (f.verify) f.verify = '1';
  return f;
}
/** The query string for these filters ('' when none are set). */
export function filtersToQuery(f) {
  const p = new URLSearchParams();
  for (const k of FILTER_KEYS) if (f[k]) p.set(k, f[k]);
  const s = p.toString();
  return s ? '?' + s : '';
}

/**
 * A mailto: link to ask an uploader to confirm their flagged addresses. Staff email only in the "to"; the subject
 * never contains client data; the body lists recipient names and towns (never client emails) so they know which.
 */
export function confirmMailto(person, flagged, appUrl = 'https://cards.overyondrdev.com') {
  const first = person.name && person.name !== person.email ? person.name.split(/\s+/)[0] : '';
  const n = flagged.length;
  const shown = flagged.slice(0, 25).map((c) => `- ${c.name}${c.company ? ', ' + c.company : ''} (${[c.city, c.country].filter(Boolean).join(', ')})`);
  const more = n > shown.length ? [`- …and ${n - shown.length} more`] : [];
  const body = [
    `Hi${first ? ' ' + first : ''},`, '',
    n ? `The address check flagged ${n === 1 ? 'one of the addresses' : `${n} of the addresses`} you added for the Yondr Christmas cards. Could you check ${n === 1 ? 'it' : 'them'} and correct or confirm ${n === 1 ? 'it' : 'them'}?`
      : 'A quick question about the addresses you added for the Yondr Christmas cards.',
    ...(n ? ['', ...shown, ...more] : []), '',
    `You can see and edit them at ${appUrl} (flagged ones say "Needs a look").`, '', 'Thank you!',
  ].join('\n');
  const subject = n ? 'Christmas cards: please confirm ' + (n === 1 ? 'an address' : `${n} addresses`) : 'Christmas card addresses';
  return `mailto:${encodeURIComponent(person.email).replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Plain-text list of addresses (for "Copy list"): one block per client, no client emails. */
export function addressListText(list, lines) {
  return list.map((c) => {
    const issues = ((c.verification && c.verification.issues) || []).map((i) => '  ! ' + i.message);
    return [c.name + (c.company ? ' — ' + c.company : ''), '  ' + lines(c).join(', '), ...issues, `  Added by ${c.added_by}`].join('\n');
  }).join('\n\n');
}
