// The staging twin: everything staging-only is off in production; the test sign-in works only on staging, only for the
// fictional people, only with the staging key; CI keys guard reset and the open/closed/retired switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../src/index.js';
import { fakeD1, JWK } from './helpers.mjs';
import { mintTestSession, sha256, TEST_COOKIE, stateSettings, RIBBON } from '../src/staging.js';
import { TEST_PEOPLE, TEST_CLIENTS } from '../src/test-people.js';
import { parseJsonc, stagingProblems } from '../scripts/staging-rules.mjs';

const STAGING_BASE = 'https://staging-cards.overyondrdev.com';
const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'staging-test-kid' };
const priv = { ...(await crypto.subtle.exportKey('jwk', privateKey)), kid: 'staging-test-kid' };
const KEY = 'stgkey_' + 'k'.repeat(40);

async function envs() {
  const DB = fakeD1();
  DB.raw.exec(`CREATE TABLE IF NOT EXISTS staging_test_keys (hash TEXT PRIMARY KEY, label TEXT NOT NULL, created_by TEXT NOT NULL,
    created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)`);
  DB.raw.prepare("INSERT INTO staging_test_keys (hash, label, created_by, created_at) VALUES (?, 'ci', 'x', 'now')").run(await sha256(KEY));
  const prod = { YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DB };
  const staging = { ...prod, STAGING: '1', STAGING_TEST_JWK: JSON.stringify(pub), STAGING_TEST_PRIVATE_JWK: JSON.stringify(priv), CARD_PUBLIC_URL: STAGING_BASE + '/holiday' };
  return { DB, prod, staging };
}
const req = (env, path, { method = 'GET', headers = {}, body, base = STAGING_BASE } = {}) =>
  worker.fetch(new Request(base + path, { method, redirect: 'manual', headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);

test('production: every /__staging/ path is a plain 404, and a test session signs nobody in', async () => {
  const { prod, staging } = await envs();
  for (const [path, method] of [['/__staging/', 'GET'], ['/__staging', 'GET'], ['/__staging/reset', 'POST'], ['/__staging/test-login', 'POST'], ['/__staging/state', 'POST']]) {
    const res = await req(prod, path, { method, headers: { 'x-staging-key': KEY }, base: 'https://cards.overyondrdev.com' });
    assert.equal(res.status, 404, path);
  }
  const token = await mintTestSession(staging, TEST_PEOPLE.owner.email);
  const cookie = `${TEST_COOKIE}=${token}; yondr_session=${token}`;
  assert.equal((await req(prod, '/api/me', { headers: { cookie }, base: 'https://cards.overyondrdev.com' })).status, 401);
  assert.equal((await req(prod, '/', { headers: { cookie }, base: 'https://cards.overyondrdev.com' })).status, 302);
  await assert.rejects(() => mintTestSession(prod, TEST_PEOPLE.owner.email), /not set up/);
});

test('staging: the test sign-in needs a CI key, works only for the test people, and signs them in', async () => {
  const { staging } = await envs();
  const login = (as, headers = {}) => req(staging, '/__staging/test-login', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: { as } });
  assert.equal((await login(TEST_PEOPLE.sam.email)).status, 403, 'no key');
  assert.equal((await login(TEST_PEOPLE.sam.email, { 'x-staging-key': 'stgkey_' + 'x'.repeat(40) })).status, 403, 'wrong key');
  assert.equal((await login('real.person@overyondr.com', { 'x-staging-key': KEY })).status, 400, 'not a test person');
  const ok = await login(TEST_PEOPLE.sam.email, { 'x-staging-key': KEY });
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^yondr_test_session=/);
  assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  const me = await (await req(staging, '/api/me', { headers: { cookie } })).json();
  assert.equal(me.email, TEST_PEOPLE.sam.email);
  assert.equal(me.via, 'staging-test');
  // A test session for someone who isn't a test person (signed with the right key) is refused.
  const other = await mintTestSession(staging, 'real.person@overyondr.com');
  assert.equal((await req(staging, '/api/me', { headers: { cookie: `${TEST_COOKIE}=${other}` } })).status, 401);
  // Signed out on staging: still the Yondr sign-in.
  assert.equal((await req(staging, '/api/me')).status, 401);
  assert.equal((await req(staging, '/')).status, 302);
  assert.equal((await req(staging, '/__staging/')).status, 302, 'tools page needs a sign-in');
});

test('staging: reset (CI key) recreates the people and optionally the sample clients; state switches open/closed/retired', async () => {
  const { DB, staging } = await envs();
  assert.equal((await req(staging, '/__staging/reset', { method: 'POST' })).status, 403);
  DB.raw.prepare("INSERT INTO clients (created_at, updated_at, added_by, name, line1, city, country, status, dedupe_key) VALUES ('x','x','a@overyondr.com','Old','1','c','US','verified','k')").run();
  const r = await req(staging, '/__staging/reset', { method: 'POST', headers: { 'x-staging-key': KEY, 'content-type': 'application/json' }, body: { seed: true } });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, people: 5, clients: TEST_CLIENTS.length });
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM clients').get().n, TEST_CLIENTS.length);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM clients WHERE name = 'Old'").get().n, 0);
  assert.equal(DB.raw.prepare("SELECT role FROM admins WHERE email = ?").get(TEST_PEOPLE.owner.email).role, 'owner');
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM staging_test_keys').get().n, 1, 'CI keys survive a reset');
  const setting = (k) => DB.raw.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
  const state = (s, headers = { 'x-staging-key': KEY }) => req(staging, '/__staging/state', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: { state: s } });
  assert.equal((await state('closed', {})).status, 403);
  assert.equal((await state('nonsense')).status, 400);
  assert.equal((await state('closed')).status, 200);
  assert.equal(setting('closed'), '1');
  assert.equal((await state('retired')).status, 200);
  assert.equal(setting('card_retired'), '1');
  assert.equal((await req(staging, '/holiday')).status, 410);
  assert.equal((await state('open')).status, 200);
  assert.deepEqual([setting('closed'), setting('card_retired'), setting('closes_at')], ['0', '0', '']);
  assert.equal(stateSettings('weird'), null);
});

test('staging: the ribbon is on every page (staff, card), never in production', async () => {
  const { prod, staging } = await envs();
  const ASSETS = { fetch: async () => new Response('<!doctype html><html><head><title>Card</title></head><body><p>card</p></body></html>') };
  const card = await (await req({ ...staging, ASSETS }, '/holiday')).text();
  assert.ok(card.includes(RIBBON));
  assert.match(card, /<title>\[STAGING\] /);
  const staff = await (await req({ ...staging, DEV_EMAIL: 'x@overyondr.com' }, '/closed-preview')).text();
  assert.ok(staff.includes(RIBBON));
  const live = await (await req({ ...prod, ASSETS, DEV_EMAIL: 'x@overyondr.com' }, '/closed-preview', { base: 'https://cards.overyondrdev.com' })).text();
  assert.ok(!live.includes('aria-label="Staging"'));
});

test("staging: staff pages load the feedback tool's staging twin (CSP too) and are sent no-transform; production unchanged", async () => {
  const { prod, staging } = await envs();
  const res = await req({ ...staging, DEV_EMAIL: 'x@overyondr.com' }, '/closed-preview');
  const html = await res.text();
  assert.match(html, /https:\/\/staging-feedback\.overyondrdev\.com\/widget\.js/);
  assert.doesNotMatch(html, /https:\/\/feedback\.overyondrdev\.com/);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /script-src [^;]*https:\/\/staging-feedback\.overyondrdev\.com/);
  assert.doesNotMatch(csp, /https:\/\/feedback\.overyondrdev\.com/);
  assert.match(res.headers.get('cache-control'), /no-transform/);
  const live = await req({ ...prod, DEV_EMAIL: 'x@overyondr.com' }, '/closed-preview', { base: 'https://cards.overyondrdev.com' });
  const liveHtml = await live.text();
  assert.match(liveHtml, /https:\/\/feedback\.overyondrdev\.com\/widget\.js/);
  assert.match(live.headers.get('content-security-policy'), /script-src [^;]*https:\/\/feedback\.overyondrdev\.com/);
});

test('check-staging: the real config passes; staging settings in production, or shared resources, fail', () => {
  const cfg = parseJsonc(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.deepEqual(stagingProblems(cfg), []);
  const bad = structuredClone(cfg);
  bad.vars.STAGING = '1';
  bad.vars.STAGING_OWNER_EMAILS = 'x';
  bad.env.staging.d1_databases = cfg.d1_databases;
  bad.env.staging.routes = cfg.routes;
  bad.env.staging.workers_dev = true;
  const p = stagingProblems(bad).join('\n');
  for (const re of [/production vars must not contain STAGING /, /STAGING_OWNER_EMAILS/, /production database/, /production host/, /workers_dev/]) assert.match(p, re);
});

test('the feedback widget is on the staff pages, never on the public card', () => {
  for (const f of ['index.html', 'admin.html', 'closed.html']) {
    assert.match(readFileSync(new URL('../public/' + f, import.meta.url), 'utf8'), /<script src="https:\/\/feedback\.overyondrdev\.com\/widget\.js" data-project="cards" defer><\/script>/, f);
  }
  assert.doesNotMatch(readFileSync(new URL('../card/index.html', import.meta.url), 'utf8'), /feedback\.overyondrdev\.com/);
});

test('a deploy without static assets (staging from a cloud session) serves the bundled card; big media go to the live copies', async () => {
  const { cardAssets, LIVE_CARD_URL } = await import('../src/holiday.js');
  const ASSETS = { fetch: () => 'binding' };
  assert.equal(cardAssets({ ASSETS }), ASSETS, 'production: always the ASSETS binding');
  assert.equal(cardAssets({}, null), null, 'no bundle, no binding: nothing');
  const bundle = { 'card.css': { etag: 'e1', b64: Buffer.from('body{}').toString('base64') } };
  const a = cardAssets({}, bundle);
  const css = await a.fetch(new Request('https://x/card.css'));
  assert.equal(await css.text(), 'body{}');
  const gif = await a.fetch(new Request('https://x/yondr-holiday.gif'));
  assert.equal(gif.status, 302);
  assert.equal(gif.headers.get('location'), LIVE_CARD_URL + '/yondr-holiday.gif');
  assert.equal((await a.fetch(new Request('https://x/secret.txt'))).status, 404);
});
