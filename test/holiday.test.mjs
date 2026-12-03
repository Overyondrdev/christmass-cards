// The digital holiday card and the "registration closed" switch:
// - exactly the /holiday paths are public; everything else still needs the Yondr sign-in;
// - the staff home only becomes the closed page once "Registration closes at" has passed (or the list is closed);
// - the email people copy escapes everything they type.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { SCHEMA } from '../src/schema.js';
import { cardFile, cardUrl, DEFAULT_CARD_URL, CARD_FILES } from '../src/holiday.js';
import { validClosesAt, isClosedByTime } from '../src/api.js';
import { buildEmail, personalUrl, nameFromEmail, gmailComposeUrl } from '../public/holiday-email.js';
import { pacificToIso, isoToPacific, pacificLabel } from '../public/closing.js';

const BASE = 'https://cards.overyondrdev.com';
const cardDir = new URL('../card/', import.meta.url);
// Stands in for the static-assets binding: serves card/ by path.
const ASSETS = {
  async fetch(req) {
    const name = new URL(req.url).pathname.slice(1);
    const f = new URL(name, cardDir);
    if (!name || name.includes('/') || !existsSync(f)) return new Response('nope', { status: 404 });
    return new Response(readFileSync(f), { headers: { etag: '"x"' } });
  },
};
const jwk = { kty: 'EC', crv: 'P-256', x: 'BpCjLJMykOsJbtPTm63rdbw2BzRUTNTz3jj9LWqK6AM', y: 'RyW0y7Dki1BQ6GnYdD-4FPovGYfoaMmDgr21lNU7xXQ', kid: 'k' };
const signedOut = { YONDR_AUTH_PUBLIC_JWK: JSON.stringify(jwk), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', ASSETS };
const get = (path, env = signedOut, init = {}) => worker.fetch(new Request(BASE + path, { redirect: 'manual', ...init }), env);

// A tiny D1 stand-in over node:sqlite.
function fakeD1() {
  const db = new DatabaseSync(':memory:');
  for (const sql of SCHEMA) db.exec(sql); // ensureSchema runs once per process, so each fake starts with it
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: /^\s*(SELECT|PRAGMA|WITH)/i.test(sql) || /RETURNING/i.test(sql) ? db.prepare(sql).all(...args) : (db.prepare(sql).run(...args), []) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => db.prepare(sql).run(...args),
    _exec: () => (/^\s*(SELECT|PRAGMA)/i.test(sql) ? { results: db.prepare(sql).all(...args) } : (db.prepare(sql).run(...args), { results: [] })),
  });
  return { raw: db, prepare: (sql) => stmt(sql), batch: async (list) => list.map((s) => s._exec()) };
}

test('the card and its files are public, with strict headers', async () => {
  for (const path of ['/holiday', '/holiday/', '/holiday/card.js', '/holiday/yondr-holiday.gif']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('x-robots-tag'), /noindex/);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'; script-src 'self';/);
    assert.match(res.headers.get('content-security-policy'), /connect-src 'none'/);
    assert.equal(res.headers.get('set-cookie'), null);
  }
  const gif = await get('/holiday/yondr-holiday.gif');
  assert.equal(gif.headers.get('content-type'), 'image/gif');
  assert.match(gif.headers.get('cache-control'), /max-age=604800/);
  const page = await get('/holiday');
  const html = await page.text();
  assert.match(html, /<meta name="robots" content="noindex/);
  assert.ok(html.includes(`<meta property="og:image" content="${DEFAULT_CARD_URL}/yondr-holiday.jpg">`));
  assert.doesNotMatch(html, /__CARD_URL__/);
  assert.doesNotMatch(html, /https?:\/\/(?!cards\.overyondrdev\.com)[^"]*"/, 'loads nothing external');
  const dl = await get('/holiday/yondr-holiday.mp4?download');
  assert.match(dl.headers.get('content-disposition'), /attachment/);
  assert.equal((await get('/holiday', signedOut, { method: 'POST' })).status, 405);
});

test('every card file is in card/, and the card loads only its own files', () => {
  for (const f of CARD_FILES) assert.ok(existsSync(new URL(f, cardDir)), f);
  const all = ['index.html', 'card.css', 'card.js'].map((f) => readFileSync(new URL(f, cardDir), 'utf8')).join('\n');
  assert.doesNotMatch(all.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, ''), /(?:src|href|url)\s*[=(]\s*["']?(?:https?:)?\/\//i);
});

test('everything else still needs the Yondr sign-in', async () => {
  for (const path of ['/', '/admin', '/list', '/closed-preview', '/holidayx', '/holiday/../admin',
    '/holiday/%2e%2e/admin', '/holiday/x/../../list', '/holiday-previewx', '/holiday-preview/secret.txt']) {
    const res = await get(path);
    assert.equal(res.status, 302, path);
    // Pages go to the sign-in (/auth); unknown paths go to / (which itself goes to the sign-in). No content either way.
    assert.ok(['/auth', '/'].includes(new URL(res.headers.get('location')).pathname), path);
    assert.equal(res.headers.get('content-security-policy').includes("default-src 'self'"), true, path);
  }
  for (const path of ['/api/me', '/api/clients', '/holiday/../api/me']) assert.equal((await get(path)).status, 401, path);
  // Unknown files under the card path are not served and not exempt.
  for (const path of ['/holiday/secret.txt', '/holiday/index.html', '/holiday/card.js/x', '/holiday//card.js']) {
    assert.equal(cardFile(new URL(BASE + path).pathname), null, path);
    assert.notEqual((await get(path)).status, 200, path);
  }
});

test('the card address is one config value', () => {
  assert.equal(cardUrl({}), DEFAULT_CARD_URL);
  assert.equal(cardUrl({ CARD_PUBLIC_URL: 'https://holiday.overyondr.com/' }), 'https://holiday.overyondr.com');
  assert.equal(cardUrl({ CARD_PUBLIC_URL: 'javascript:alert(1)' }), DEFAULT_CARD_URL);
});

test('registration closes only when "closes at" has passed', () => {
  assert.equal(validClosesAt('2026-12-04T01:00:00.000Z'), '2026-12-04T01:00:00.000Z');
  assert.equal(validClosesAt('2026-12-02'), '', 'a date alone (the display deadline) is not a closing time');
  assert.equal(validClosesAt('nonsense'), '');
  assert.equal(isClosedByTime(''), false);
  const at = '2026-12-04T01:00:00.000Z';
  assert.equal(isClosedByTime(at, Date.parse(at) - 1), false);
  assert.equal(isClosedByTime(at, Date.parse(at)), true);
});

test('5:00 pm Pacific on 3 Dec 2026 is 01:00 UTC on 4 Dec', () => {
  assert.equal(pacificToIso('2026-12-03', '17:00'), '2026-12-04T01:00:00.000Z');
  assert.equal(pacificToIso('2026-07-01', '17:00'), '2026-07-02T00:00:00.000Z'); // daylight saving
  assert.deepEqual(isoToPacific('2026-12-04T01:00:00.000Z'), { date: '2026-12-03', time: '17:00' });
  assert.equal(pacificToIso('', '17:00'), '');
  assert.match(pacificLabel('2026-12-04T01:00:00.000Z'), /Thursday, December 3.*5:00\s?PM PT/);
});

test('the staff home switches to the closed page only after the closing time; admins keep access', async () => {
  const DB = fakeD1();
  const env = { ...signedOut, DB, DEV_EMAIL: 'jane@overyondr.com' };
  const home = async () => (await (await get('/', env)).text()).includes('Send your clients the holiday card');
  const put = (body, e = env) => worker.fetch(new Request(BASE + '/api/admin/settings', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin: BASE } }), e);
  const add = () => worker.fetch(new Request(BASE + '/api/clients', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', origin: BASE } }), env);

  assert.equal(await home(), false, 'no setting: unchanged');
  DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('deadline', '2026-12-02')").run();
  assert.equal(await home(), false, 'a past display deadline (as in production) does not close it');
  DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('closes_at', ?)").run(new Date(Date.now() + 3600e3).toISOString());
  assert.equal(await home(), false, 'a future closing time: unchanged');
  assert.equal((await add()).status, 400, 'staff can still add (400 = missing client, not closed)');

  DB.raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('closes_at', ?)").run(new Date(Date.now() - 1000).toISOString());
  assert.equal(await home(), true, 'after the closing time: the closed page');
  assert.equal((await add()).status, 403, 'staff can no longer add');
  assert.match(await (await get('/list', env)).text(), /Who should get a Yondr card/, 'their list is still at /list');
  const me = await (await get('/api/me', env)).json();
  assert.equal(me.settings.registrationClosed, true);
  assert.equal(me.card.gif, DEFAULT_CARD_URL + '/yondr-holiday.gif');
  assert.equal((await put({ closes_at: '' })).status, 403, 'staff are not admins');

  // Admins: full access, and they can set or clear the closing time.
  DB.raw.prepare("INSERT INTO admins (email, role, added_at) VALUES ('boss@overyondr.com', 'owner', 'now')").run();
  const admin = { ...env, DEV_EMAIL: 'boss@overyondr.com' };
  assert.equal((await get('/admin', admin)).status, 200);
  const r = await put({ closes_at: '2026-12-04T01:00:00.000Z' }, admin);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).settings.closesAt, '2026-12-04T01:00:00.000Z');
  assert.equal((await put({ closes_at: 'garbage' }, admin)).status, 200);
  assert.equal(await home(), false, 'an invalid value clears it');
  // Data is untouched by any of this.
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM clients').get().n, 0);
});

test('/closed-preview is the closed page for signed-in staff, before and after closing', async () => {
  const env = { ...signedOut, DEV_EMAIL: 'jane@overyondr.com' };
  const res = await get('/closed-preview', env);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Send your clients the holiday card/);
  // Without a database the home page is the normal page (any problem = not closed).
  assert.match(await (await get('/', env)).text(), /Who should get a Yondr card/);
});

test('the copied email escapes everything people type', () => {
  const { html, text } = buildEmail({
    greeting: '<img src=x onerror=alert(1)>', message: 'Hi "there" & <b>you</b>\nline two\n\nPara <script>x</script>',
    signoff: 'Warm wishes,\nJane <Doe>', cardUrl: 'https://cards.overyondrdev.com/holiday?from=Jane%20Doe', gifUrl: 'https://cards.overyondrdev.com/holiday/yondr-holiday.gif',
  });
  assert.doesNotMatch(html, /<img src=x|<script|<b>you|<Doe>/i);
  assert.match(html, /Dear &lt;img src=x onerror=alert\(1\)&gt;,/);
  assert.match(html, /Hi &quot;there&quot; &amp; &lt;b&gt;you&lt;\/b&gt;<br>line two/);
  assert.match(html, /<a href="https:\/\/cards\.overyondrdev\.com\/holiday\?from=Jane%20Doe"/);
  assert.match(html, /<img src="https:\/\/cards\.overyondrdev\.com\/holiday\/yondr-holiday\.gif" width="600"/);
  assert.match(html, /Open your card/);
  assert.match(html, /^<div style="max-width:600px;/);
  assert.doesNotMatch(html, /<table|class=/);
  assert.match(text, /Open your card: https:\/\/cards\.overyondrdev\.com/);
  // Non-https addresses never become links or images.
  const bad = buildEmail({ message: 'x', cardUrl: 'javascript:alert(1)', gifUrl: 'http://evil.example/a.gif' });
  assert.doesNotMatch(bad.html, /javascript:|evil\.example|<a |<img /);
  // No greeting: no "Dear".
  assert.doesNotMatch(buildEmail({ message: 'x' }).html, /Dear/);
});

test('helpers: personal link, names from emails, Gmail compose link', () => {
  assert.equal(personalUrl(DEFAULT_CARD_URL, 'Jane Doe'), DEFAULT_CARD_URL + '?from=Jane%20Doe');
  assert.equal(personalUrl(DEFAULT_CARD_URL, 'x'.repeat(100)).length, DEFAULT_CARD_URL.length + 6 + 60);
  assert.equal(personalUrl(DEFAULT_CARD_URL, ''), DEFAULT_CARD_URL);
  assert.equal(nameFromEmail('jane.doe@overyondr.com'), 'Jane Doe');
  assert.equal(gmailComposeUrl('Happy holidays from Yondr'), 'https://mail.google.com/mail/?view=cm&fs=1&su=Happy%20holidays%20from%20Yondr');
});

test('the old /holiday-preview address redirects to /holiday (exact files only)', async () => {
  for (const [from, to] of [['/holiday-preview', '/holiday'], ['/holiday-preview/', '/holiday'], ['/holiday-preview?from=Jane', '/holiday?from=Jane'],
    ['/holiday-preview/yondr-holiday.gif', '/holiday/yondr-holiday.gif']]) {
    const res = await get(from);
    assert.equal(res.status, 301, from);
    assert.equal(res.headers.get('location'), to, from);
  }
});

// Admin views and exports: every one of them must keep working once registration closes and after the card is retired.
async function adminChecks(env, label) {
  const g = (path) => get(path, env);
  assert.equal((await g('/admin')).status, 200, label + ' /admin page');
  const ov = await g('/api/admin/overview');
  assert.equal(ov.status, 200, label + ' overview');
  const list = await (await g('/api/clients?scope=all')).json();
  assert.equal(list.items.length, 2, label + ' admins see every client');
  const csv = await g('/api/admin/export.csv');
  assert.equal(csv.status, 200, label + ' export');
  const body = await csv.text();
  assert.match(body, /Alex Example/, label + ' export has the data');
  assert.match(body, /Sam Sample/, label + ' export has the data');
  assert.equal((await g('/api/admin/export.csv?verify=1')).status, 200, label + ' filtered export');
  assert.equal((await g('/api/admin/admins')).status, 200, label + ' admins list');
  const review = await worker.fetch(new Request(BASE + `/api/clients/${list.items.find((c) => c.status === 'needs_review').id}/review`, { method: 'POST', headers: { origin: BASE } }), env);
  assert.equal(review.status, 200, label + ' mark as checked');
  return list.items;
}

test('closing registration and retiring the card keep every client and all admin access', async () => {
  const DB = fakeD1();
  const staff = { ...signedOut, DB, DEV_EMAIL: 'jane@overyondr.com' };
  const admin = { ...signedOut, DB, DEV_EMAIL: 'boss@overyondr.com' };
  const visitor = { ...signedOut, DB }; // signed out
  await get('/api/me', staff); // creates the schema
  const ins = DB.raw.prepare(`INSERT INTO clients (created_at, updated_at, added_by, name, company, line1, city, region, postal_code, country, status, dedupe_key)
    VALUES ('2026-11-30', '2026-11-30', ?, ?, 'Example Co', '1 Test Street', 'Springfield', 'IL', '62701', 'US', ?, ?)`);
  ins.run('jane@overyondr.com', 'Alex Example', 'needs_review', 'a');
  ins.run('sam@overyondr.com', 'Sam Sample', 'verified', 'b');
  DB.raw.prepare("INSERT INTO admins (email, role, added_at) VALUES ('boss@overyondr.com', 'owner', 'now')").run();
  const snapshot = () => DB.raw.prepare('SELECT id, added_by, name, line1, city, postal_code, country FROM clients ORDER BY id').all();
  const before = JSON.stringify(snapshot());
  const set = (k, v) => DB.raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v);
  const reset = () => DB.raw.prepare("UPDATE clients SET status = 'needs_review' WHERE name = 'Alex Example'").run();

  // Closed by time.
  set('closes_at', new Date(Date.now() - 1000).toISOString());
  await adminChecks(admin, 'closed:');
  const mine = await (await get('/api/clients', staff)).json();
  assert.equal(mine.items.length, 1, 'staff still see their own clients');
  assert.match(await (await get('/', staff)).text(), /Send your clients the holiday card/);
  assert.equal((await get('/holiday', visitor)).status, 200, 'the card is live while registration is closed');

  // Retired after the holidays.
  reset();
  set('card_retired', '1');
  await adminChecks(admin, 'retired:');
  const ended = await get('/holiday', visitor);
  assert.equal(ended.status, 410);
  assert.match(await ended.text(), /This holiday card has ended/);
  assert.equal((await get('/holiday/yondr-holiday.gif', visitor)).status, 410);
  const me = await (await get('/api/me', staff)).json();
  assert.equal(me.settings.cardRetired, true);
  assert.equal(me.settings.registrationClosed, true, 'retired also means closed for staff');
  assert.equal((await worker.fetch(new Request(BASE + '/api/clients', { method: 'POST', body: '{}', headers: { origin: BASE } }), staff)).status, 403);
  assert.equal((await get('/', staff)).status, 200, 'staff home still loads (plain closed page)');

  // Retire switch only reachable by admins; turning it off brings the card back.
  const put = (body, e) => worker.fetch(new Request(BASE + '/api/admin/settings', { method: 'PUT', body: JSON.stringify(body), headers: { origin: BASE } }), e);
  assert.equal((await put({ card_retired: false }, staff)).status, 403);
  assert.equal((await put({ card_retired: false }, admin)).status, 200);
  assert.equal((await get('/holiday', visitor)).status, 200);

  // No client data was changed by closing or retiring (status aside, which the admin changed on purpose).
  assert.equal(JSON.stringify(snapshot()), before);
});
