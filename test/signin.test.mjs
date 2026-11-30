// The Yondr Google sign-in is the only way in: signed out, pages go to auth.overyondrdev.com/login and the API is 401.
// No Cloudflare Access header or old app session cookie gets anyone in. (src/static.generated.js comes from `npm test`.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { SESSION_ISSUER, SESSION_AUDIENCE } from '../src/yondr-session.js';

const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'test-key' };
// No DB binding: a signed-out request must be turned away before the database is ever touched.
const env = { YONDR_AUTH_PUBLIC_JWK: JSON.stringify(jwk), ALLOWED_EMAIL_DOMAINS: 'overyondr.com' };
const BASE = 'https://cards.overyondrdev.com';
const LOGIN = 'https://auth.overyondrdev.com/login?return=';

async function session(email = 'jane@overyondr.com') {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: 'test-key' }));
  const p = b64u(JSON.stringify({ typ: 'session', iss: SESSION_ISSUER, aud: SESSION_AUDIENCE, exp: now + 600, email }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(new Uint8Array(sig))}`;
}
const get = (path, headers = {}) => worker.fetch(new Request(BASE + path, { headers, redirect: 'manual' }), env);

test('signed-out pages end at the Yondr sign-in page', async () => {
  for (const path of ['/', '/admin']) {
    const res = await get(path);
    assert.equal(res.status, 302, path);
    const auth = new URL(res.headers.get('location'));
    assert.equal(auth.pathname, '/auth', path);
    const login = await get(auth.pathname + auth.search);
    assert.equal(login.status, 302);
    assert.ok(login.headers.get('location').startsWith(LOGIN), login.headers.get('location'));
  }
});

test('the old /signin link redirects to /auth', async () => {
  const res = await get('/signin?next=/admin');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), BASE + '/auth?next=%2Fadmin');
});

test('signed-out API calls get 401, including the removed email-code endpoints', async () => {
  for (const path of ['/api/me', '/api/clients', '/api/public/info']) {
    assert.equal((await get(path)).status, 401, path);
  }
  const res = await worker.fetch(new Request(BASE + '/api/signin/start', { method: 'POST', body: '{"email":"jane@overyondr.com"}' }), env);
  assert.equal(res.status, 401);
});

test('a Cloudflare Access header or an old app session cookie does not sign anyone in', async () => {
  const headers = { 'cf-access-jwt-assertion': 'a.b.c', cookie: 'ycards_session=old-token' };
  assert.equal((await get('/api/me', headers)).status, 401);
  assert.equal(new URL((await get('/', headers)).headers.get('location')).pathname, '/auth');
});

test('with a valid Yondr session, /auth goes on to the page asked for', async () => {
  const cookie = `yondr_session=${await session()}`;
  const res = await get('/auth?next=/admin', { cookie });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), BASE + '/admin');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal((await get('/', { cookie })).status, 200);
  // Open redirects are refused.
  assert.equal((await get('/auth?next=//evil.example', { cookie })).headers.get('location'), BASE + '/');
});
