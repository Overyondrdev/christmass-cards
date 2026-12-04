// GET /api/ops/health: Yondr Ops' token-only deep health check (README "Sign-in"), through the Worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, call, JWK } from './helpers.mjs';
import { tokenOk } from '../src/ops-health.js';

const TOKEN = 'test-ops-health-token-0123456789abcdef';
const STAFF = 'sam.staff@overyondr.com';
function env(extra = {}) {
  const DB = fakeD1();
  DB.raw.prepare(`INSERT INTO clients (created_at, updated_at, added_by, name, company, line1, city, region, postal_code, country, status, dedupe_key)
    VALUES ('2026-11-30', '2026-11-30', ?, 'Alex Example', 'Example Co', '1 Test Street', 'Springfield', 'IL', '62701', 'US', 'verified', 'a')`).run(STAFF);
  return { YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DB, ...extra };
}

test('the right token: 200 with { ok, db_ms } and nothing else, signed out', async () => {
  const res = await call(env({ OPS_HEALTH_TOKEN: TOKEN }), '/api/ops/health', { headers: { 'x-ops-token': TOKEN } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ['db_ms', 'ok']);
  assert.equal(body.ok, true);
  assert.equal(typeof body.db_ms, 'number');
  assert.doesNotMatch(JSON.stringify(body), /@|Example/);
});

test('a wrong or missing token, or not GET: 401 JSON, signed in or not', async () => {
  for (const who of [{}, { DEV_EMAIL: STAFF }]) {
    const e = env({ OPS_HEALTH_TOKEN: TOKEN, ...who });
    for (const [headers, method] of [[{ 'x-ops-token': 'wrong' }, 'GET'], [{ 'x-ops-token': TOKEN + 'x' }, 'GET'], [{}, 'GET'], [{ 'x-ops-token': TOKEN }, 'POST']]) {
      const res = await call(e, '/api/ops/health', { method, headers });
      assert.equal(res.status, 401);
      assert.match(res.headers.get('content-type'), /application\/json/);
      assert.deepEqual(Object.keys(await res.json()), ['error']);
    }
  }
});

test('without the secret: always 401', async () => {
  assert.equal((await call(env({ DEV_EMAIL: STAFF }), '/api/ops/health', { headers: { 'x-ops-token': TOKEN } })).status, 401);
  assert.equal((await call(env(), '/api/ops/health', { headers: { 'x-ops-token': '' } })).status, 401);
});

test('the token opens nothing else', async () => {
  const e = env({ OPS_HEALTH_TOKEN: TOKEN });
  assert.equal((await call(e, '/api/clients', { headers: { 'x-ops-token': TOKEN } })).status, 401);
  assert.equal((await call(e, '/admin', { headers: { 'x-ops-token': TOKEN } })).status, 302);
});

test('compares tokens exactly', async () => {
  assert.equal(await tokenOk(TOKEN, TOKEN), true);
  assert.equal(await tokenOk('', TOKEN), false);
  assert.equal(await tokenOk(TOKEN, undefined), false);
  assert.equal(await tokenOk(TOKEN.slice(0, -1), TOKEN), false);
});
