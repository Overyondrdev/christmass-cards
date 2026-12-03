// Who manages access (owners only, always at least one owner, audited) and removing clients (archived, never deleted).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, call, JWK } from './helpers.mjs';

const OWNER = 'olivia.owner@overyondr.com';
const ADMIN = 'casey.cardteam@overyondr.com';
const STAFF = 'sam.staff@overyondr.com';
const OTHER = 'jo.sales@overyondr.com';

function setup() {
  const DB = fakeD1();
  const base = { YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DB };
  const as = (email) => ({ ...base, DEV_EMAIL: email });
  DB.raw.prepare("INSERT INTO admins (email, role, added_at) VALUES (?, 'owner', 'now'), (?, 'admin', 'now')").run(OWNER, ADMIN);
  const ins = DB.raw.prepare(`INSERT INTO clients (created_at, updated_at, added_by, name, company, line1, city, region, postal_code, country, status, dedupe_key)
    VALUES ('2026-11-30', '2026-11-30', ?, ?, 'Example Co', '1 Test Street', 'Springfield', 'IL', '62701', 'US', ?, ?)`);
  ins.run(STAFF, 'Alex Example', 'needs_review', 'alex example|1 test street|62701');
  ins.run(OTHER, 'Sam Sample', 'verified', 'b');
  return { DB, as };
}
const role = (DB, email) => DB.raw.prepare('SELECT role FROM admins WHERE email = ?').get(email)?.role ?? null;

test('only owners can add or remove admins', async () => {
  const { DB, as } = setup();
  assert.equal((await call(as(ADMIN), '/api/admin/admins', { method: 'POST', body: { email: OTHER } })).status, 403, 'an admin cannot add admins');
  assert.equal(role(DB, OTHER), null);
  assert.equal((await call(as(STAFF), '/api/admin/admins', { method: 'POST', body: { email: OTHER } })).status, 403, 'staff cannot');
  assert.equal((await call(as(OWNER), '/api/admin/admins', { method: 'POST', body: { email: OTHER } })).status, 200);
  assert.equal(role(DB, OTHER), 'admin');
  assert.equal((await call(as(ADMIN), '/api/admin/admins', { method: 'DELETE', body: { email: OTHER } })).status, 403, 'an admin cannot remove admins');
  assert.equal((await call(as(OWNER), '/api/admin/admins', { method: 'DELETE', body: { email: OTHER } })).status, 200);
  assert.equal(role(DB, OTHER), null);
  assert.equal((await call(as(OWNER), '/api/admin/admins', { method: 'POST', body: { email: 'someone@example.com' } })).status, 422);
  // Every admin can still see the list; only owners are told they can manage it.
  const seen = await (await call(as(ADMIN), '/api/admin/admins')).json();
  assert.equal(seen.canManage, false);
  assert.equal(seen.admins.length, 2);
  assert.equal((await (await call(as(OWNER), '/api/admin/admins')).json()).canManage, true);
  assert.equal((await call(as(STAFF), '/api/admin/admins')).status, 403);
});

test('owners: owners-only, never removed outright, at least one always remains, every change audited', async () => {
  const { DB, as } = setup();
  assert.equal((await call(as(ADMIN), '/api/admin/owners', { method: 'POST', body: { email: ADMIN } })).status, 403, 'an admin cannot make themselves owner');
  assert.equal((await call(as(OWNER), '/api/admin/owners', { method: 'DELETE', body: { email: OWNER } })).status, 409, 'the last owner cannot step down');
  assert.equal(role(DB, OWNER), 'owner');
  assert.equal((await call(as(OWNER), '/api/admin/admins', { method: 'DELETE', body: { email: OWNER } })).status, 403, 'owners cannot be removed as admins');
  assert.equal((await call(as(OWNER), '/api/admin/owners', { method: 'POST', body: { email: ADMIN } })).status, 200);
  assert.equal(role(DB, ADMIN), 'owner');
  assert.equal((await call(as(OWNER), '/api/admin/owners', { method: 'POST', body: { email: OTHER } })).status, 200, 'a new person can be made owner directly');
  assert.equal(role(DB, OTHER), 'owner');
  assert.equal((await call(as(ADMIN), '/api/admin/owners', { method: 'DELETE', body: { email: OWNER } })).status, 200, 'with others left, an owner can be made admin');
  assert.equal(role(DB, OWNER), 'admin');
  assert.equal((await call(as(OWNER), '/api/admin/owners', { method: 'POST', body: { email: OWNER } })).status, 403, 'and then has no owner rights');
  await call(as(ADMIN), '/api/admin/owners', { method: 'DELETE', body: { email: OTHER } });
  assert.equal((await call(as(ADMIN), '/api/admin/owners', { method: 'DELETE', body: { email: ADMIN } })).status, 409, 'down to one owner again');
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM admins WHERE role = 'owner'").get().n, 1);
  const log = DB.raw.prepare('SELECT actor, action, target FROM access_log ORDER BY id').all().map((r) => `${r.actor} ${r.action} ${r.target}`);
  assert.deepEqual(log, [`${OWNER} owner_added ${ADMIN}`, `${OWNER} owner_added ${OTHER}`, `${ADMIN} owner_removed ${OWNER}`, `${ADMIN} owner_removed ${OTHER}`]);
  const seen = await (await call(as(OWNER), '/api/admin/admins')).json();
  assert.equal(seen.log.length, 4, 'the change log is shown to admins');
});

test('removing a client archives it: hidden from staff, restorable by admins, never deleted', async () => {
  const { DB, as } = setup();
  const mine = (await (await call(as(STAFF), '/api/clients')).json()).items;
  assert.equal(mine.length, 1);
  const id = mine[0].id;
  assert.equal((await call(as(OTHER), `/api/clients/${id}`, { method: 'DELETE' })).status, 404, 'not someone else’s client');
  const del = await call(as(STAFF), `/api/clients/${id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await del.json()).archived, true);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM clients').get().n, 2, 'the row is still there');
  const row = DB.raw.prepare('SELECT archived_at, archived_by FROM clients WHERE id = ?').get(id);
  assert.ok(row.archived_at);
  assert.equal(row.archived_by, STAFF);
  assert.equal((await (await call(as(STAFF), '/api/clients')).json()).items.length, 0, 'gone from their list');
  assert.equal((await (await call(as(STAFF), '/api/me')).json()).count, 0);
  assert.equal((await call(as(STAFF), `/api/clients/${id}`, { method: 'PUT', body: { client: { name: 'x', company: 'y', department: 'z' } } })).status, 404, 'staff cannot edit an archived client');
  assert.equal((await call(as(STAFF), `/api/clients/${id}/restore`, { method: 'POST' })).status, 404, 'staff cannot restore');

  // Admins: hidden by default, shown with archived=only / include; overview leaves them out.
  const list = async (q) => (await (await call(as(ADMIN), '/api/clients?scope=all' + q)).json()).items.map((c) => c.name);
  assert.deepEqual(await list(''), ['Sam Sample']);
  assert.deepEqual(await list('&archived=only'), ['Alex Example']);
  assert.equal((await list('&archived=include')).length, 2);
  const ov = await (await call(as(ADMIN), '/api/admin/overview')).json();
  assert.equal(ov.totals.total, 1);
  assert.equal(ov.totals.archived, 1);
  assert.equal(ov.activity[0].action, 'archived');

  // Exports leave archived clients out unless asked for.
  const csv = async (q) => (await call(as(ADMIN), '/api/admin/export.csv' + q)).text();
  assert.doesNotMatch(await csv(''), /Alex Example/);
  assert.doesNotMatch(await csv('?verify=1'), /Alex Example/, 'needs verification excludes archived');
  const all = await csv('?archived=include');
  assert.match(all, /Alex Example/);
  assert.match(all.split('\r\n')[0], /,Archived on,Archived by$/);
  assert.match(await csv('?archived=only'), new RegExp(`Alex Example.*${STAFF}`));

  // Restore.
  const back = await call(as(ADMIN), `/api/clients/${id}/restore`, { method: 'POST' });
  assert.equal(back.status, 200);
  assert.equal((await back.json()).client.archived_at, null);
  assert.equal((await (await call(as(STAFF), '/api/clients')).json()).items.length, 1, 'back on their list');
  // An admin's "Remove" archives too.
  await call(as(ADMIN), `/api/clients/${id}`, { method: 'DELETE' });
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM clients').get().n, 2);
  assert.ok(DB.raw.prepare('SELECT archived_at FROM clients WHERE id = ?').get(id).archived_at);
  assert.ok(DB.raw.prepare("SELECT COUNT(*) AS n FROM activity WHERE action = 'restored'").get().n === 1);
});

test('an archived client does not count as a duplicate', async () => {
  const { DB } = setup();
  const { findDuplicates } = await import('../src/api.js');
  const key = 'alex example|1 test street|62701';
  assert.equal((await findDuplicates(DB, [key])).size, 1);
  DB.raw.prepare("UPDATE clients SET archived_at = 'x' WHERE name = 'Alex Example'").run();
  assert.equal((await findDuplicates(DB, [key])).size, 0);
});
