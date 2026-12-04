// Brief hiccups must not become error pages (Asset Library incident, 4 Dec 2026: D1 answered "internal error" for a
// moment during the schema check and /api/me returned 500). Reads retry; side effects never fail a request; changes
// are never retried blindly; anything unexpected is a calm page with "Try again".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeD1, call, JWK, BASE } from './helpers.mjs';
import worker from '../src/index.js';
import { applyWithRetry, ensureSchemaSoft, resetSchemaCache } from '../src/schema.js';
import { retryRead } from '../src/resilience.js';

const STAFF = 'sam.staff@overyondr.com';
const noWait = { wait: async () => {} };
const quiet = async (fn) => { const o = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = o; } };

/** Wrap a fake D1 so statements matching `re` throw "internal error" on first/run/all the next `n` times. */
function flaky(DB, re, n = 1, { batch = 0 } = {}) {
  let left = n;
  let batchLeft = batch;
  const wrap = (sql, st) => ({
    ...st,
    bind: (...a) => wrap(sql, st.bind(...a)),
    ...Object.fromEntries(['first', 'run', 'all'].map((k) => [k, async (...a) => {
      if (re.test(sql) && left > 0) { left--; throw new Error('D1_ERROR: internal error'); }
      return st[k](...a);
    }])),
  });
  return { ...DB, prepare: (sql) => wrap(sql, DB.prepare(sql)), batch: async (l) => { if (batchLeft > 0) { batchLeft--; throw new Error('D1_ERROR: internal error'); } return DB.batch(l); } };
}
const envFor = (DB, email = STAFF) => ({ YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DB, DEV_EMAIL: email });

test('schema check retries a passing D1 hiccup, and gives up after three tries', async () => {
  let calls = 0;
  const db = { prepare: (s) => ({ all: async () => ({ results: [{ name: 'department' }, { name: 'archived_at' }, { name: 'archived_by' }, { name: 'via' }] }) }),
    batch: async () => { if (++calls < 3) throw new Error('D1_ERROR: internal error'); return []; } };
  await applyWithRetry(db, noWait);
  assert.equal(calls, 3);
  calls = -10;
  await assert.rejects(applyWithRetry(db, noWait), /internal error/);
});

test('a failing schema check does not fail an ordinary request', async () => {
  resetSchemaCache();
  const DB = fakeD1();
  // The schema batch fails all three tries; the tables exist, so /api/me is still served.
  const env = envFor(flaky(DB, /^$/, 0, { batch: 3 }));
  const r = await quiet(() => call(env, '/api/me'));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).email, STAFF);
  resetSchemaCache();
  await quiet(() => ensureSchemaSoft(flaky(DB, /^$/, 0, { batch: 99 })));
  resetSchemaCache();
});

test('retryRead retries a throw, then gives up with the error', async () => {
  let n = 0;
  assert.equal(await retryRead(async () => { if (++n < 3) throw new Error('blip'); return 'ok'; }, noWait), 'ok');
  await assert.rejects(retryRead(async () => { throw new Error('down'); }, noWait), /down/);
});

test('/api/me survives a brief failure of the role lookup and a failing "last seen" write', async () => {
  const DB = fakeD1();
  let env = envFor(flaky(DB, /FROM admins/, 1));
  let r = await call(env, '/api/me');
  assert.equal(r.status, 200);
  env = envFor(flaky(DB, /^INSERT INTO users/, 99));
  r = await quiet(() => call(env, '/api/me'));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).count, 0);
});

test('removing a client is not failed by the activity log, and the change is made once', async () => {
  const DB = fakeD1();
  DB.raw.prepare(`INSERT INTO clients (created_at, updated_at, added_by, name, company, line1, city, region, postal_code, country, status, dedupe_key)
    VALUES ('2026-11-30', '2026-11-30', ?, 'Alex Example', 'Example Co', '1 Test Street', 'Springfield', 'IL', '62701', 'US', 'verified', 'k')`).run(STAFF);
  const r = await quiet(() => call(envFor(flaky(DB, /^INSERT INTO activity/, 99)), '/api/clients/1', { method: 'DELETE' }));
  assert.equal(r.status, 200);
  assert.ok(DB.raw.prepare('SELECT archived_at FROM clients WHERE id = 1').get().archived_at);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM activity').get().n, 0);
});

test('a failing change is one 500 with a calm message, never retried', async () => {
  const DB = fakeD1();
  DB.raw.prepare(`INSERT INTO clients (created_at, updated_at, added_by, name, company, line1, city, region, postal_code, country, status, dedupe_key)
    VALUES ('x', 'x', ?, 'A', 'B', '1 Test Street', 'Springfield', 'IL', '62701', 'US', 'verified', 'k')`).run(STAFF);
  let tries = 0;
  const base = flaky(DB, /^$/, 0);
  const env = envFor({ ...base, prepare: (sql) => (/^UPDATE clients SET archived_at/.test(sql)
    ? { bind: () => ({ run: async () => { tries++; throw new Error('D1_ERROR: internal error'); } }) } : base.prepare(sql)) });
  const r = await quiet(() => call(env, '/api/clients/1', { method: 'DELETE' }));
  assert.equal(r.status, 500);
  assert.equal((await r.json()).error, 'Something went wrong. Please try again.');
  assert.equal(tries, 1);
});

const cardEnv = (assets) => ({ YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', ASSETS: assets });
test('the public card survives a brief failure of the static-assets binding', async () => {
  let n = 0;
  const assets = { fetch: async () => (++n === 1 ? new Response('oops', { status: 503 }) : new Response('<html>__CARD_URL__</html>')) };
  const r = await worker.fetch(new Request(BASE + '/holiday'), cardEnv(assets));
  assert.equal(r.status, 200);
  assert.equal(n, 2);
});

test('an unexpected error is a calm page with "Try again", not the runtime error page', async () => {
  const assets = { fetch: async () => { throw new Error('assets down'); } };
  const r = await quiet(() => worker.fetch(new Request(BASE + '/holiday'), cardEnv(assets)));
  assert.equal(r.status, 503);
  assert.match(await r.text(), /Try again/);
});

test('the card stays up when the "retired" switch cannot be read', async () => {
  const DB = fakeD1();
  const assets = { fetch: async () => new Response('<html>card</html>') };
  const env = { ...cardEnv(assets), DB: flaky(DB, /FROM settings/, 99) };
  const r = await quiet(() => worker.fetch(new Request(BASE + '/holiday'), env));
  assert.equal(r.status, 200);
});

// The browser helper (public/shared.js): GET retried twice on a network error or 5xx; changes sent once.
test('client: a read is retried; a change is sent once; a connection that stays down is an answer, not a throw', async () => {
  const realFetch = globalThis.fetch;
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (f) => realTimeout(f, 0);
  const { api } = await import('../public/shared.js');
  try {
    const seq = [() => new Response('', { status: 503 }), () => { throw new TypeError('Failed to fetch'); }, () => Response.json({ ok: 1 })];
    let n = 0;
    globalThis.fetch = async () => seq[n++]();
    const r = await api('me');
    assert.deepEqual([r.ok, r.data, n], [true, { ok: 1 }, 3]);

    n = 0;
    globalThis.fetch = async () => { n++; return Response.json({ error: 'Something went wrong. Please try again.' }, { status: 500 }); };
    const w = await api('clients', { method: 'POST', body: {} });
    assert.deepEqual([w.ok, w.status, n], [false, 500, 1]);

    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    const down = await api('me');
    assert.equal(down.ok, false);
    assert.match(down.data.error, /try again/);
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setTimeout = realTimeout;
  }
});
