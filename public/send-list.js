// Reading a mailing list for "Send the card to a list" (/admin/send): plain functions, no DOM, no network.
// Used by the page (send.js) and the tests (test/send.test.mjs).
//   - parseList: CSV / TSV / pasted cells (sheet.js) or plain pasted addresses (gmail.js) → recipients
//   - rowsToRecipients: spreadsheet rows → recipients, columns matched automatically (header or by content)
//   - prepareList: recipients → ready / duplicates / already sent / do-not-email, in that order of checks
//   - clientsToRecipients: the card list's own clients (those with an email)
// A recipient is { email, name, first, company }: email lower case, `first` for "Dear <first name>,", `company` the
// school or company (merge fields in merge.js).
import { parseDelimited } from './sheet.js';
import { isEmail, parseOne, parseRecipients, firstName } from './gmail.js';

const HEADERS = {
  email: ['email', 'e mail', 'email address', 'e mail address', 'work email', 'business email', 'mail', 'email 1', 'primary email'],
  first: ['first name', 'first', 'firstname', 'given name', 'forename'],
  last: ['last name', 'last', 'lastname', 'surname', 'family name'],
  name: ['name', 'full name', 'fullname', 'contact', 'contact name', 'client', 'client name', 'recipient', 'recipient name', 'display name', 'addressee'],
  // "School or company" on the page: whatever the person belongs to (schools and districts are most of Yondr's clients).
  company: ['company', 'company name', 'school', 'school name', 'district', 'school district', 'district name', 'institution', 'institution name',
    'university', 'college', 'academy', 'campus', 'venue', 'venue name', 'organization', 'organisation', 'organization name', 'organisation name',
    'org', 'account', 'account name', 'business', 'business name', 'employer', 'firm', 'agency', 'school or company', 'company or school'],
};
/** What each matched column is called on the page. */
export const COLUMN_LABELS = { email: 'Email', first: 'First name', last: 'Last name', name: 'Name', company: 'School or company' };
const normH = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Header cells → { email, first, last, name, company } column indexes (only those found). Exact names first, then "contains". */
export function mapColumns(headers) {
  const map = {};
  const used = new Set();
  const keys = Object.keys(HEADERS);
  for (const k of keys) {
    const i = headers.findIndex((h, idx) => !used.has(idx) && HEADERS[k].includes(normH(h)));
    if (i >= 0) { map[k] = i; used.add(i); }
  }
  // "Contains" pass: the school-or-company words before the name, so "Name of school" is the school, not a name.
  for (const k of ['email', 'first', 'last', 'company', 'name']) {
    if (map[k] !== undefined) continue;
    const i = headers.findIndex((h, idx) => !used.has(idx) && HEADERS[k].some((s) => s.length > 3 && normH(h).includes(s)));
    if (i >= 0) { map[k] = i; used.add(i); }
  }
  return map;
}

const emailIn = (cell) => !!parseOne(cell);
/** A header row: some cell is called "Email" (or similar) and no cell is an address. */
export const isHeaderRow = (row) => row.some((c) => HEADERS.email.includes(normH(c)) || normH(c).includes('email')) && !row.some(emailIn);

/** Columns guessed from the content of a list without headers: the email column, and a name column next to it. */
function mapByContent(rows) {
  const width = Math.max(0, ...rows.map((r) => r.length));
  let best = -1;
  let bestHits = 0;
  for (let c = 0; c < width; c++) {
    const hits = rows.filter((r) => emailIn(r[c])).length;
    if (hits > bestHits) { best = c; bestHits = hits; }
  }
  if (best < 0) return null;
  const map = { email: best };
  const texty = (c) => rows.filter((r) => /\p{L}/u.test(r[c] || '') && !emailIn(r[c])).length;
  const others = [...Array(width).keys()].filter((c) => c !== best && texty(c) >= rows.length / 2);
  if (others[0] !== undefined) map.name = others[0];
  if (others[1] !== undefined) map.company = others[1];
  return map;
}

const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** One recipient, or null when the email isn't usable. `first` falls back to the first word of the name. */
export function recipient({ email = '', name = '', first = '', company = '' } = {}) {
  const p = parseOne(email);
  if (!p) return null;
  const n = clip(name, 120) || p.name;
  return { email: p.email, name: n, first: clip(firstName(first) || firstName(n), 60), company: clip(company, 120) };
}

/**
 * Spreadsheet rows → { recipients, invalid, columns }. With a header row the columns are matched by name; without one,
 * by content (the column of addresses, then the first text columns as name and company). `invalid` holds what was in
 * the rows whose email isn't usable (shown to the person, so they can fix the file).
 */
export function rowsToRecipients(rows, chosen = null) {
  const out = { recipients: [], invalid: [], columns: [] };
  if (!rows || !rows.length) return out;
  // A header row: called "Email", or a first row with no "@" anywhere above rows that have addresses ("Site, Contact, Addr").
  const header = isHeaderRow(rows[0]) || (rows.length > 1 && !rows[0].some((c) => String(c ?? '').includes('@')) && rows.slice(1).some((r) => r.some(emailIn)));
  const body = header ? rows.slice(1) : rows;
  let map = chosen ? cleanMap(chosen) : header ? mapColumns(rows[0]) : null;
  if (!chosen && (!map || map.email === undefined)) map = mapByContent(body);
  // Kept so the page can show "Which column is which?" and re-read the rows with the person's choices.
  out.sheet = { rows, header, map: { ...(map || {}) } };
  if (!map || map.email === undefined) { out.invalid = body.map((r) => clip(r.join(' '), 200)).filter(Boolean); return out; }
  out.columns = Object.keys(COLUMN_LABELS).filter((k) => map[k] !== undefined).map((k) => COLUMN_LABELS[k]);
  const cell = (r, k) => (map[k] === undefined ? '' : String(r[map[k]] ?? ''));
  for (const r of body) {
    const name = cell(r, 'name') || [cell(r, 'first'), cell(r, 'last')].filter((x) => x.trim()).join(' ');
    const rec = recipient({ email: cell(r, 'email'), name, first: cell(r, 'first'), company: cell(r, 'company') });
    if (rec) out.recipients.push(rec);
    else out.invalid.push(clip(cell(r, 'email') || r.join(' '), 200) || '(empty)');
  }
  return out;
}

/** A chosen map with only known fields and whole-number column indexes. */
function cleanMap(m) {
  const out = {};
  for (const k of Object.keys(COLUMN_LABELS)) if (Number.isInteger(m[k]) && m[k] >= 0) out[k] = m[k];
  return out;
}

const letter = (i) => (i >= 26 ? letter(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
/**
 * The columns of a spreadsheet for the "Which column is which?" choice: { index, label, example }. The label is the
 * header cell (or "Column B" without a header); the example is the first non-empty value under it.
 */
export function columnChoices(sheet) {
  if (!sheet || !sheet.rows || !sheet.rows.length) return [];
  const body = sheet.header ? sheet.rows.slice(1) : sheet.rows;
  const width = Math.max(0, ...sheet.rows.map((r) => r.length));
  return [...Array(width).keys()].map((i) => {
    const head = sheet.header ? clip(sheet.rows[0][i], 40) : '';
    const ex = body.map((r) => clip(r[i], 40)).find(Boolean) || '';
    return { index: i, label: head ? `${head} (column ${letter(i)})` : `Column ${letter(i)}`, example: ex };
  });
}

/**
 * Any pasted text or file text → { recipients, invalid, columns }. Spreadsheet-like text (a header row, or several
 * columns with one address per row) goes through the spreadsheet reader; anything else is read as a list of addresses
 * ("a@x.com, Name <b@y.com>; …", one per line or separated by commas or semicolons).
 */
export function parseList(text) {
  const rows = parseDelimited(String(text ?? ''));
  if (!rows.length) return { recipients: [], invalid: [], columns: [] };
  // A header row or pasted cells (tabs): a spreadsheet. Otherwise read it both ways and keep the reading that finds
  // more people (then fewer problems; a tie keeps the spreadsheet reading, which also has the names).
  const sheet = rows.some((r) => r.length > 1) || isHeaderRow(rows[0]) ? rowsToRecipients(rows) : null;
  if (sheet && (isHeaderRow(rows[0]) || String(text).includes('\t'))) return sheet;
  const p = parseRecipients(text);
  const plain = { recipients: p.recipients.map((r) => recipient(r)).filter(Boolean), invalid: p.invalid, columns: [], duplicates: p.duplicates };
  if (!sheet) return plain;
  const score = (x) => [new Set(x.recipients.map((r) => r.email)).size, -x.invalid.length];
  const [a, b] = [score(sheet), score(plain)];
  return a[0] > b[0] || (a[0] === b[0] && a[1] >= b[1]) ? sheet : plain;
}

/** The card list's clients with a usable email → recipients. */
export const clientsToRecipients = (clients) => (clients || []).filter((c) => isEmail(String(c.email || '').trim())).map((c) =>
  recipient({ email: String(c.email).trim(), name: c.name, company: c.company })).filter(Boolean);

/**
 * Sort a parsed list for sending: each address once (the first copy wins, a later one only fills in a missing name),
 * then people on the do-not-email list, then people already sent the card, and the rest are ready.
 * `sent` and `blocked` are Sets of lower-case emails.
 */
export function prepareList(parsed, { sent = new Set(), blocked = new Set() } = {}) {
  const res = { ready: [], invalid: [...(parsed.invalid || [])], duplicates: Number(parsed.duplicates) || 0, alreadySent: [], doNotEmail: [] };
  const seen = new Map();
  for (const r of parsed.recipients || []) {
    const prev = seen.get(r.email);
    if (prev) {
      res.duplicates += 1;
      if (!prev.name && r.name) Object.assign(prev, { name: r.name, first: r.first });
      if (!prev.company && r.company) prev.company = r.company;
      continue;
    }
    const copy = { ...r };
    seen.set(r.email, copy);
    if (blocked.has(r.email)) res.doNotEmail.push(copy);
    else if (sent.has(r.email)) res.alreadySent.push(copy);
    else res.ready.push(copy);
  }
  return res;
}

/** Every distinct email of a parsed list (to ask the server which were already sent or are on the do-not-email list). */
export const listEmails = (parsed) => [...new Set((parsed.recipients || []).map((r) => r.email))];

/** "holiday-list.xlsx" → "holiday-list"; empty → "Pasted list 16 Dec". */
export function listNameFrom(filename, date = new Date()) {
  const base = clip(String(filename || '').replace(/\.[a-z0-9]{2,5}$/i, ''), 80);
  return base || `Pasted list ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
}

/** How many of these recipients have no school or company (they get the version without it). */
export const withoutOrg = (list) => (list || []).filter((r) => !String(r.company || '').trim()).length;
