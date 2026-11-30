// Admin list filters (public/admin-filters.js) and the matching server-side list/export query (src/api.js listQuery).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsVerification, uploaders, applyFilters, filtersFromQuery, filtersToQuery, emptyFilters, confirmMailto, addressListText } from '../public/admin-filters.js';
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

test('the email link goes to the staff member only and never carries client emails', () => {
  const flagged = items.filter((x) => x.added_by === 'sam.example@overyondr.com' && needsVerification(x));
  const href = confirmMailto({ email: 'sam.example@overyondr.com', name: 'Aaron Sam' }, flagged);
  assert.match(href, /^mailto:sam\.example@overyondr\.com\?subject=/);
  const u = new URL(href);
  assert.equal(u.searchParams.get('subject'), 'Christmas cards: please confirm an address');
  const body = u.searchParams.get('body');
  assert.match(body, /^Hi Aaron,/);
  assert.match(body, /Client 1, Example Org \(Springfield, US\)/);
  assert.doesNotMatch(href, /example\.com/);
  // Long lists are cut short so the link stays a sensible length.
  const many = Array.from({ length: 40 }, (_, i) => c(100 + i, 'sam.example@overyondr.com', 'needs_review'));
  assert.match(new URL(confirmMailto({ email: 'sam.example@overyondr.com', name: 'sam.example@overyondr.com' }, many)).searchParams.get('body'), /…and 15 more/);
});

test('copied list has addresses and issues but no client emails', () => {
  const text = addressListText([items[0]], (x) => [x.line1, x.city]);
  assert.equal(text, 'Client 1 — Example Org\n  1 Example St, Springfield\n  ! Check the ZIP.\n  Added by sam.example@overyondr.com');
});

test('server list/export query: verify=1 adds the same rule, other params unchanged', () => {
  const admin = { email: 'admin.example@overyondr.com' };
  const q = (s) => listQuery(new URLSearchParams(s), admin, true);
  assert.deepEqual(q('scope=all'), { sql: '', args: [] });
  assert.deepEqual(q('scope=all&verify=1&added_by=Alex.Example@overyondr.com'),
    { sql: "WHERE added_by = ? AND status = 'needs_review'", args: ['alex.example@overyondr.com'] });
  assert.deepEqual(q('scope=all&verify=0'), { sql: '', args: [] });
  // Non-admins still only ever see their own clients.
  assert.deepEqual(listQuery(new URLSearchParams('scope=all&verify=1'), admin, false),
    { sql: "WHERE added_by = ? AND status = 'needs_review'", args: ['admin.example@overyondr.com'] });
});
