// Admin list filters: the pure logic behind the "All clients" filter bar (no DOM), shared by public/admin.js and
// the tests. Filtering is client-side: the admin page already loads every client (GET /api/clients?scope=all).

/** Every filter the bar has, with its "show everything" value. The keys are also the URL query parameters. */
export const FILTER_KEYS = ['q', 'added_by', 'verify', 'status', 'department', 'country', 'upload', 'archived'];
/** The Archived filter: '' = hide archived (default), 'only' = just the archived ones, 'include' = everything. */
export const ARCHIVED = { '': 'Hide archived', only: 'Archived only', include: 'Include archived' };
/** Removed clients are archived (never deleted); this is how the list tells them apart. */
export const isArchived = (c) => !!c.archived_at;
export const emptyFilters = () => Object.fromEntries(FILTER_KEYS.map((k) => [k, '']));

/**
 * Does this address need its uploader to verify / confirm it?
 * Derived from the stored status, no new data: `needs_review` means the address check flagged it (the street or
 * postal code couldn't be found, or a correction was suggested and the person kept what they typed) and nobody on
 * the card team has marked it as checked yet (that sets `reviewed`). `verified`, `reviewed` and `unverified`
 * ("basic check passed", counted as ready to send) don't.
 */
export const needsVerification = (c) => c.status === 'needs_review' && !c.archived_at;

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
  const archived = except === 'archived' ? 'include' : f.archived || '';
  if (archived === 'only' ? !isArchived(c) : archived !== 'include' && isArchived(c)) return false;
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
  if (!(f.archived in ARCHIVED)) f.archived = '';
  return f;
}
/** The query string for these filters ('' when none are set). */
export function filtersToQuery(f) {
  const p = new URLSearchParams();
  for (const k of FILTER_KEYS) if (f[k]) p.set(k, f[k]);
  const s = p.toString();
  return s ? '?' + s : '';
}

const plural = (n, one, many) => (n === 1 ? one : many);

/** A deadline (YYYY-MM-DD, from the admin settings) as "Friday 12 December 2026". */
export function deadlineText(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return '';
  const d = new Date(iso + 'T12:00:00Z'); // built by hand so every browser writes it the same way
  const day = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()];
  const month = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getUTCMonth()];
  return `${day} ${d.getUTCDate()} ${month} ${d.getUTCFullYear()}`;
}

/** Why the check flagged an address, in plain words, from what it stored. */
export function flagReason(c, lines) {
  const v = c.verification || {};
  const issues = (v.issues || []).map((i) => String(i.message || '').trim()).filter(Boolean);
  if (v.suggestion && (v.changed || []).length) issues.push(`The check suggested this instead: ${lines(v.suggestion).join(', ')}.`);
  return issues.length ? issues.join(' ') : 'The address check couldn’t confirm this address.';
}

/** The numbered list of addresses in question: name, organisation, full address as stored, and the reason. */
export function verifyList(flagged, lines) {
  return flagged.map((c, i) => [
    `${i + 1}. ${c.name}${c.company ? ', ' + c.company : ''}`,
    ...lines(c).map((l) => '   ' + l),
    `   Why it was flagged: ${flagReason(c, lines)}`,
  ].join('\n')).join('\n\n');
}

/**
 * A ready-to-send message asking a colleague to confirm or correct their flagged addresses. The admin copies it and
 * sends it however they like (nothing is sent from the app). Uses only stored facts: the list's deadline from the
 * settings (only if it's today or later and the list is open). Never includes client email addresses.
 * Returns { subject, body, list, text } — `text` is "Subject: …", a blank line, then the body.
 */
export function verifyMessage({ person, flagged, lines, settings = {}, today = new Date().toISOString().slice(0, 10), appUrl = 'https://cards.overyondrdev.com' }) {
  const n = flagged.length;
  const first = person.name && person.name !== person.email ? person.name.trim().split(/\s+/)[0] : '';
  const subject = `Please confirm ${n === 1 ? 'a Christmas card address' : `${n} Christmas card addresses`}`;
  const list = verifyList(flagged, lines);
  const it = plural(n, 'it', 'each one');
  const due = !settings.closed && settings.deadline && settings.deadline >= today ? deadlineText(settings.deadline) : '';
  const body = [
    `Hi ${first || 'there'},`,
    '',
    `The card team is getting the Yondr Christmas cards ready. Our address check couldn’t confirm ${plural(n, 'one of the addresses', `${n} of the addresses`)} you added, and we’d like to make sure every card reaches the right place.`,
    '',
    `Could you reply to confirm or correct ${it}?`,
    '',
    list,
    '',
    ...(due ? [`The list closes on ${due}, so a reply before then would be a great help.`, ''] : []),
    ...(!settings.closed ? [`If it’s easier, you can also correct ${plural(n, 'it', 'them')} yourself at ${appUrl}, where ${plural(n, 'it’s', 'they’re')} marked “Needs a look”.`, ''] : []),
    'Thank you!',
    'The Yondr Christmas card team',
  ].join('\n');
  return { subject, body, list, text: `Subject: ${subject}\n\n${body}` };
}

/** Plain-text list of addresses (for "Copy list"): one block per client, no client emails. */
export function addressListText(list, lines) {
  return list.map((c) => {
    const issues = ((c.verification && c.verification.issues) || []).map((i) => '  ! ' + i.message);
    return [c.name + (c.company ? ' — ' + c.company : ''), '  ' + lines(c).join(', '), ...issues, `  Added by ${c.added_by}`].join('\n');
  }).join('\n\n');
}
