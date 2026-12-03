// Admin list filters (public/admin-filters.js) and the matching server-side list/export query (src/api.js listQuery).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsVerification, uploaders, applyFilters, filtersFromQuery, filtersToQuery, emptyFilters, verifyMessage, verifyList, flagReason, deadlineText, addressListText } from '../public/admin-filters.js';
import { listQuery } from '../src/api.js';

const c = (id, added_by, status, extra = {}) => ({ id, added_by, status, name: `Client ${id}`, company: 'Example Org', line1: '1 Example St', city: 'Springfield', country: 'US', email: `client${id}@example.com`, ...extra });
const items = [
  c(1, 'sam.example@overyondr.com', 'needs_review', { verification: { issues: [{ message: 'Check the ZIP.' }] } }),
  c(2, 'sam.example@overyondr.com', 'verified'),
  c(3, 'alex.example@overyondr.com', 'needs_review', { country: 'GB', city: 'London' }),
  c(4, 'alex.example@overyondr.com', 'reviewed'),
  c(5, 'alex.example@overyondr.com', 'unverified'),
  c(6, 'blair.example@overyondr.com', 'verified', { department: 'Education' }),
];

test('needs verification = flagged by the address check and not yet checked by the card team', () => {
  assert.deepEqual(items.filter(needsVerification).map((x) => x.id), [1, 3]);
  for (const s of ['verified', 'reviewed', 'unverified']) assert.equal(needsVerification({ status: s }), false);
});

test('uploaders come from the data, with counts, sorted by directory name (else email)', () => {
  const list = uploaders(items, { 'sam.example@overyondr.com': 'Aaron Sam' });
  assert.deepEqual(list.map((p) => [p.email, p.name, p.total, p.needs]), [
    ['sam.example@overyondr.com', 'Aaron Sam', 2, 1],
    ['alex.example@overyondr.com', 'alex.example@overyondr.com', 3, 1],
    ['blair.example@overyondr.com', 'blair.example@overyondr.com', 1, 0],
  ]);
});

test('"Added by" and "Needs verification" combine with the other filters', () => {
  const f = { ...emptyFilters(), added_by: 'alex.example@overyondr.com', verify: '1' };
  assert.deepEqual(applyFilters(items, f).map((x) => x.id), [3]);
  assert.deepEqual(applyFilters(items, { ...f, verify: '' }).map((x) => x.id), [3, 4, 5]);
  assert.deepEqual(applyFilters(items, f, 'added_by').map((x) => x.id), [1, 3]); // "except" skips one filter (for counts)
  assert.deepEqual(applyFilters(items, { ...emptyFilters(), verify: '1', country: 'GB' }).map((x) => x.id), [3]);
  assert.deepEqual(applyFilters(items, { ...emptyFilters(), department: 'Not set' }).length, 5);
  assert.deepEqual(applyFilters(items, { ...emptyFilters(), q: 'london' }).map((x) => x.id), [3]);
});

test('filters round-trip through the URL query', () => {
  const f = { ...emptyFilters(), added_by: 'alex.example@overyondr.com', verify: '1', country: 'GB' };
  const q = filtersToQuery(f);
  assert.equal(q, '?added_by=alex.example%40overyondr.com&verify=1&country=GB');
  assert.deepEqual(filtersFromQuery(q), f);
  assert.equal(filtersToQuery(emptyFilters()), '');
  assert.deepEqual(filtersFromQuery('?added_by=ALEX.Example@overyondr.com&verify=yes&nope=1'),
    { ...emptyFilters(), added_by: 'alex.example@overyondr.com', verify: '1' });
});

const lines = (x) => [x.line1, x.line2, [x.city, x.region, x.postal_code].filter(Boolean).join(' '), x.country].filter(Boolean);

test('message to a colleague: greeting, every address in full with its reason, sign-off, no client emails', () => {
  const flagged = [
    c(1, 'sam.example@overyondr.com', 'needs_review', { region: 'IL', postal_code: '62701', verification: { issues: [{ message: 'We couldn’t find the postal code 62701 in US. Check it.' }] } }),
    c(7, 'sam.example@overyondr.com', 'needs_review', { company: '', line2: 'Suite 4', verification: { issues: [], suggestion: { line1: '1 Example Street', city: 'Springfield', country: 'US' }, changed: ['line1'] } }),
  ];
  const m = verifyMessage({ person: { email: 'sam.example@overyondr.com', name: 'Aaron Sam' }, flagged, lines, settings: {}, today: '2026-12-01' });
  assert.equal(m.subject, 'Please confirm 2 Christmas card addresses');
  assert.ok(m.text.startsWith('Subject: Please confirm 2 Christmas card addresses\n\nHi Aaron,\n'));
  assert.match(m.body, /couldn’t confirm 2 of the addresses you added/);
  assert.match(m.body, /reply to confirm or correct each one/);
  assert.ok(m.body.includes('1. Client 1, Example Org\n   1 Example St\n   Springfield IL 62701\n   US\n   Why it was flagged: We couldn’t find the postal code 62701 in US. Check it.'));
  assert.ok(m.body.includes('2. Client 7\n   1 Example St\n   Suite 4\n'));
  assert.match(m.body, /Why it was flagged: The check suggested this instead: 1 Example Street, Springfield, US\./);
  assert.ok(m.body.endsWith('Thank you!\nThe Yondr Christmas card team'));
  assert.match(m.body, /correct them yourself at https:\/\/cards\.overyondrdev\.com/);
  assert.doesNotMatch(m.text, /example\.com|@/); // no client emails (or any address) in the message
  assert.doesNotMatch(m.body, /closes on/); // no deadline set: none invented
  assert.ok(m.body.includes(m.list));
});

test('message: one address, unknown name, deadline only when stored, open and not past', () => {
  const one = [c(3, 'alex.example@overyondr.com', 'needs_review')];
  const base = { person: { email: 'alex.example@overyondr.com', name: 'alex.example@overyondr.com' }, flagged: one, lines, today: '2026-12-01' };
  const m = verifyMessage({ ...base, settings: { deadline: '2026-12-12' } });
  assert.equal(m.subject, 'Please confirm a Christmas card address');
  assert.match(m.body, /^Hi there,/);
  assert.match(m.body, /couldn’t confirm one of the addresses you added/);
  assert.match(m.body, /confirm or correct it\?/);
  assert.match(m.body, /The list closes on Saturday 12 December 2026/);
  assert.match(m.body, /Why it was flagged: The address check couldn’t confirm this address\./);
  assert.doesNotMatch(verifyMessage({ ...base, settings: { deadline: '2026-11-20' } }).body, /closes on/);
  const closed = verifyMessage({ ...base, settings: { deadline: '2026-12-12', closed: true } }).body;
  assert.doesNotMatch(closed, /closes on|yourself at/);
});

test('message helpers', () => {
  assert.equal(deadlineText('2026-12-12'), 'Saturday 12 December 2026');
  assert.equal(deadlineText(''), '');
  assert.equal(flagReason({ verification: { issues: [{ message: 'A.' }, { message: 'B.' }] } }, lines), 'A. B.');
  assert.equal(verifyList([], lines), '');
});

test('copied list has addresses and issues but no client emails', () => {
  const text = addressListText([items[0]], (x) => [x.line1, x.city]);
  assert.equal(text, 'Client 1 — Example Org\n  1 Example St, Springfield\n  ! Check the ZIP.\n  Added by sam.example@overyondr.com');
});

test('server list/export query: verify=1 adds the same rule, other params unchanged; archived are hidden by default', () => {
  const admin = { email: 'admin.example@overyondr.com' };
  const q = (s) => listQuery(new URLSearchParams(s), admin, true);
  const live = 'archived_at IS NULL';
  assert.deepEqual(q('scope=all'), { sql: `WHERE ${live}`, args: [] });
  assert.deepEqual(q('scope=all&verify=1&added_by=Alex.Example@overyondr.com'),
    { sql: `WHERE added_by = ? AND ${live} AND status = 'needs_review'`, args: ['alex.example@overyondr.com'] });
  assert.deepEqual(q('scope=all&verify=0'), { sql: `WHERE ${live}`, args: [] });
  assert.deepEqual(q('scope=all&archived=only'), { sql: 'WHERE archived_at IS NOT NULL', args: [] });
  assert.deepEqual(q('scope=all&archived=include'), { sql: '', args: [] });
  // Non-admins still only ever see their own clients, and never archived ones.
  assert.deepEqual(listQuery(new URLSearchParams('scope=all&verify=1&archived=include'), admin, false),
    { sql: `WHERE added_by = ? AND ${live} AND status = 'needs_review'`, args: ['admin.example@overyondr.com'] });
});
