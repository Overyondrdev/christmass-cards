// Roles from Yondr Ops (src/ops-roles.js) through the Worker, as Ops sends them: X-Yondr-Cards: 1 and
// Origin https://ops.overyondrdev.com (locally DEV_EMAIL stands in for the person's own session).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, call, JWK } from './helpers.mjs';
import { opsRoleProblem } from '../src/ops-roles.js';

const OWNER = 'olivia.owner@overyondr.com';
const ADMIN = 'casey.cardteam@overyondr.com';
const STAFF = 'sam.staff@overyondr.com';
const OTHER = 'jo.sales@overyondr.com';
const OPS = { origin: 'https://ops.overyondrdev.com', 'x-yondr-cards': '1' };

function setup() {
  const DB = fakeD1();
  const as = (email) => ({ YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DB, DEV_EMAIL: email });
  DB.raw.prepare("INSERT INTO admins (email, role, added_at) VALUES (?, 'owner', 'now'), (?, 'admin', 'now')").run(OWNER, ADMIN);
  return { DB, as };
}
const role = (DB, email) => DB.raw.prepare('SELECT role FROM admins WHERE email = ?').get(email)?.role ?? null;
const put = (env, body, headers = OPS) => call(env, '/api/ops/roles', { method: 'PUT', body, headers });

test('signed out: 401', async () => {
  const { DB } = setup();
  const env = { YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DB };
  assert.equal((await call(env, '/api/ops/roles')).status, 401);
});

test('admins and staff get 403 through the Ops path', async () => {
  const { DB, as } = setup();
  for (const who of [ADMIN, STAFF]) {
    assert.equal((await call(as(who), '/api/ops/roles')).status, 403, who);
    assert.equal((await put(as(who), { email: OTHER, role: 'admin' })).status, 403, who);
  }
  assert.equal(role(DB, OTHER), null);
});

test('an owner lists, grants, changes and removes roles; every change audited via ops', async () => {
  const { DB, as } = setup();
  const list = await (await call(as(OWNER), '/api/ops/roles')).json();
  assert.deepEqual(list.roles.map((r) => r.id), ['admin', 'owner']);
  assert.match(list.hint, /only owners make admins/);
  assert.deepEqual(list.people.map((p) => [p.email, p.role]), [[OWNER, 'owner'], [ADMIN, 'admin']]);
  assert.equal((await put(as(OWNER), { email: OTHER, role: 'admin' })).status, 200);
  assert.equal(role(DB, OTHER), 'admin');
  assert.equal((await put(as(OWNER), { email: OTHER, role: 'owner' })).status, 200);
  assert.equal(role(DB, OTHER), 'owner');
  assert.equal((await put(as(OWNER), { email: OTHER, role: 'admin' })).status, 200);
  assert.equal((await put(as(OWNER), { email: OTHER, role: null })).status, 200);
  assert.equal(role(DB, OTHER), null);
  const log = DB.raw.prepare('SELECT actor, action, target, via FROM access_log ORDER BY id').all().map((r) => `${r.actor} ${r.action} ${r.target} ${r.via}`);
  assert.deepEqual(log, [`${OWNER} admin_added ${OTHER} ops`, `${OWNER} owner_added ${OTHER} ops`, `${OWNER} owner_removed ${OTHER} ops`, `${OWNER} admin_removed ${OTHER} ops`]);
});

test('never locks out: not your own role, always one owner', async () => {
  const { DB, as } = setup();
  assert.equal((await put(as(OWNER), { email: OWNER, role: 'admin' })).status, 403);
  assert.equal(role(DB, OWNER), 'owner');
  assert.deepEqual(opsRoleProblem({ actorEmail: ADMIN, targetEmail: OWNER, current: 'owner', next: null, owners: 1 })[0], 409);
  assert.deepEqual(opsRoleProblem({ actorEmail: ADMIN, targetEmail: OWNER, current: 'owner', next: 'admin', owners: 1 })[0], 409);
  assert.equal(opsRoleProblem({ actorEmail: ADMIN, targetEmail: OWNER, current: 'owner', next: 'admin', owners: 2 }), null);
  assert.equal((await put(as(OWNER), { email: 'x@example.com', role: 'admin' })).status, 422);
  assert.equal((await put(as(OWNER), { email: OTHER, role: 'boss' })).status, 400);
});

test('CSRF: the header is required; the Ops origin only on this path', async () => {
  const { DB, as } = setup();
  assert.equal((await put(as(OWNER), { email: OTHER, role: 'admin' }, { origin: 'https://ops.overyondrdev.com' })).status, 403);
  assert.equal((await put(as(OWNER), { email: OTHER, role: 'admin' }, { origin: 'https://evil.example', 'x-yondr-cards': '1' })).status, 403);
  assert.equal((await call(as(OWNER), '/api/admin/admins', { method: 'POST', body: { email: OTHER }, headers: { origin: 'https://ops.overyondrdev.com' } })).status, 403);
  assert.equal(role(DB, OTHER), null);
});
