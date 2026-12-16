// The staging twin (https://staging-cards.overyondrdev.com, `wrangler deploy --env staging`). Everything here is OFF
// unless the Worker runs with STAGING = "1", which only the `staging` environment in wrangler.jsonc sets
// (scripts/check-staging.mjs fails the build if the production config ever gets it). In production every /__staging/
// path is a plain 404 and the test sign-in below never runs.
//
// What staging adds:
//   - A test sign-in for the fictional people in ./test-people.js: a `yondr_test_session` cookie (this host only), signed
//     with a staging-only key pair and verified by the unchanged ./yondr-session.js given the staging PUBLIC key
//     (STAGING_TEST_JWK) instead of the real one. Production has no STAGING_TEST_JWK, and the kid never matches.
//   - Test sign-ins come from POST /__staging/test-login: (a) the end-to-end tests with a CI key (GitHub secret
//     STAGING_TEST_SESSION_KEY; only its SHA-256 is stored), or (b) an owner signed in for real (the staging secret
//     STAGING_OWNER_EMAILS) who wants to try the app as someone else.
//   - POST /__staging/reset (CI key): empties the staging database and recreates the test people (and, with
//     {"seed": true}, the fictional clients). POST /__staging/state switches open / closed / retired.
//   - A "STAGING · test data" ribbon on every page.
//   - The Outbox (/__staging/outbox): "Send the card to a list" (/admin/send) never calls Google on staging; each message
//     it would have sent is kept in staging_outbox instead (src/send.js), so the whole flow can be tried safely.
import { TEST_EMAILS, TEST_PEOPLE, TEST_CLIENTS } from './test-people.js';
import { loginUrl, readCookie, verifySession, yondrUser, SESSION_AUDIENCE, SESSION_ISSUER } from './yondr-session.js';
import { ensureSchema } from './schema.js';
import { dedupeKey, DEFAULT_DEPARTMENTS } from './api.js';

export const TEST_COOKIE = 'yondr_test_session';
const TEST_SESSION_SECONDS = 2 * 3600;
const KEY_HEADER = 'x-staging-key';
export const STATES = ['open', 'closed', 'retired'];

export const isStaging = (env) => !!env && env.STAGING === '1';

// ------------------------------------------------------------------ test sign-in

/** The fictional test person signed in on staging, or null (always null in production). */
export async function stagingTestUser(request, env) {
  if (!isStaging(env) || !env.STAGING_TEST_JWK) return null;
  const token = readCookie(request, TEST_COOKIE);
  if (!token) return null;
  // The same verification as a real session, against the staging test key instead of the Yondr sign-in's key.
  const user = await verifySession(token, { YONDR_AUTH_PUBLIC_JWK: env.STAGING_TEST_JWK, ALLOWED_EMAIL_DOMAINS: env.ALLOWED_EMAIL_DOMAINS });
  return user && TEST_EMAILS.includes(user.email) ? { email: user.email } : null;
}

const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));

/** A session token for a test person, signed with the staging-only private key (secret STAGING_TEST_PRIVATE_JWK). */
export async function mintTestSession(env, email) {
  if (!isStaging(env) || !env.STAGING_TEST_PRIVATE_JWK || !env.STAGING_TEST_JWK) throw new Error('test sign-in is not set up');
  const pub = JSON.parse(env.STAGING_TEST_JWK);
  const priv = JSON.parse(env.STAGING_TEST_PRIVATE_JWK);
  const key = await crypto.subtle.importKey('jwk', { kty: priv.kty, crv: priv.crv, x: priv.x, y: priv.y, d: priv.d },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const person = Object.values(TEST_PEOPLE).find((p) => p.email === email);
  const now = Math.floor(Date.now() / 1000);
  const h = enc({ alg: 'ES256', typ: 'JWT', kid: pub.kid });
  const p = enc({ typ: 'session', iss: SESSION_ISSUER, aud: SESSION_AUDIENCE, email, name: person?.name || null, staging_test: true,
    iat: now, nbf: now, exp: now + TEST_SESSION_SECONDS });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}

export const sha256 = async (s) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Is this request carrying a valid (unrevoked) CI key? */
async function hasCiKey(request, env) {
  const key = request.headers.get(KEY_HEADER) || '';
  if (key.length < 32) return false;
  const hash = await sha256(key);
  const row = await env.DB.prepare('SELECT hash FROM staging_test_keys WHERE hash = ? AND revoked_at IS NULL').bind(hash).first();
  if (!row) return false;
  await env.DB.prepare('UPDATE staging_test_keys SET last_used_at = ? WHERE hash = ?').bind(new Date().toISOString(), hash).run();
  return true;
}

/** The staging owners: the staging-only secret STAGING_OWNER_EMAILS (comma-separated). Never in production. */
export const stagingOwners = (env) => String(env.STAGING_OWNER_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

/** An owner signed in with their real Yondr account (never a test session). */
async function realOwner(request, env) {
  const user = await yondrUser(request, env);
  return user && stagingOwners(env).includes(user.email) ? user.email : null;
}

const sameOrigin = (request, url) => {
  const origin = request.headers.get('origin');
  try { return !!origin && new URL(origin).host === url.host; } catch { return false; }
};

// ------------------------------------------------------------------ staging-only tables (never in production)

let tablesReady = false;
export async function stagingTables(env) {
  if (tablesReady) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS staging_test_keys (hash TEXT PRIMARY KEY, label TEXT NOT NULL, created_by TEXT NOT NULL,
    created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT)`).run();
  // The send simulator's Outbox (src/send.js): what "Send the card to a list" would have sent. Fictional people only.
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS staging_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL,
    sent_by TEXT NOT NULL, account TEXT, to_email TEXT NOT NULL, subject TEXT, first_line TEXT)`).run();
  tablesReady = true;
}

// ------------------------------------------------------------------ reset, seed, state

/** Settings for each state the app can be in. */
export function stateSettings(state) {
  if (state === 'open') return { closed: '0', closes_at: '', card_retired: '0' };
  if (state === 'closed') return { closed: '1', card_retired: '0' };
  if (state === 'retired') return { closed: '1', card_retired: '1' };
  return null;
}
export async function setState(env, state) {
  const s = stateSettings(state);
  if (!s) throw new Error('unknown state');
  await env.DB.batch(Object.entries(s).map(([k, v]) => env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(k, v)));
  return state;
}

/** Empty every table (not the CI keys), recreate the test people and open settings; optionally the fictional clients. */
export async function resetStaging(env, { seed = false } = {}) {
  if (!isStaging(env)) throw new Error('not staging');
  await ensureSchema(env.DB);
  await stagingTables(env);
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT IN ('d1_migrations', 'staging_test_keys')",
  ).all();
  await env.DB.batch([
    ...results.map((t) => env.DB.prepare(`DELETE FROM "${t.name.replace(/"/g, '')}"`)),
    env.DB.prepare("DELETE FROM sqlite_sequence WHERE name <> 'staging_test_keys'"),
  ]);
  const ts = new Date().toISOString();
  const deadline = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  const people = Object.values(TEST_PEOPLE);
  await env.DB.batch([
    ...people.filter((p) => p.role).map((p) => env.DB.prepare('INSERT INTO admins (email, role, added_by, added_at) VALUES (?, ?, ?, ?)').bind(p.email, p.role, 'staging-reset', ts)),
    ...people.map((p) => env.DB.prepare('INSERT INTO users (email, first_seen, last_seen, department) VALUES (?, ?, ?, ?)').bind(p.email, ts, ts, p.department)),
    ...Object.entries({ deadline, departments: JSON.stringify(DEFAULT_DEPARTMENTS), message: '', ...stateSettings('open') })
      .map(([k, v]) => env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(k, v)),
  ]);
  let clients = 0;
  if (seed) clients = await seedClients(env);
  return { people: people.length, clients };
}

async function seedClients(env) {
  const ts = new Date().toISOString();
  await env.DB.batch(TEST_CLIENTS.map((c) => {
    const by = TEST_PEOPLE[c.by].email;
    const issues = c.issue ? [{ field: 'line1', severity: 'warning', message: c.issue }] : [];
    const verification = JSON.stringify({ provider: 'staging-seed', issues, suggestion: null, changed: [], checkedAt: ts, note: 'Fictional staging data' });
    return env.DB.prepare(`INSERT INTO clients (created_at, updated_at, added_by, name, company, title, email, line1, line2, city, region, postal_code, country,
        status, kept_as_entered, verification, source, dedupe_key, department, archived_at, archived_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, 'single', ?, ?, ?, ?)`)
      .bind(ts, ts, by, c.name, c.company, c.title, c.email || '', c.line1, c.city, c.region, c.postal_code, c.country, c.status, c.status === 'needs_review' ? 1 : 0,
        verification, dedupeKey(c.name, c), c.department, c.archived ? ts : null, c.archived ? by : null);
  }));
  return TEST_CLIENTS.length;
}

// ------------------------------------------------------------------ pages and endpoints

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });

function page(title, body, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)} · Staging · Christmas Cards</title>
<style>
body{margin:0;background:#FAFBF7;color:#1E1E1E;font:16px/1.5 'Inter Tight',Arial,sans-serif}
main{max-width:880px;margin:0 auto;padding:24px 16px 96px}
h1{font:500 30px/1.2 Fraunces,Georgia,serif;color:#1C300B;margin:8px 0 12px}
h2{font:500 21px/1.3 Fraunces,Georgia,serif;color:#1C300B;margin:28px 0 8px}
a{color:#1C300B}
.card{background:#fff;border:1px solid #E7ECDF;border-radius:12px;padding:14px 16px;margin:10px 0;overflow-wrap:anywhere}
.muted{color:#4F6B35;font-size:14px}
button{font:600 15px/1 'Inter Tight',Arial,sans-serif;background:#1C300B;color:#F4F9D1;border:0;border-radius:999px;padding:11px 18px;cursor:pointer}
button.alt{background:#DAFF6B;color:#1C300B}
button[aria-pressed="true"]{outline:3px solid #DAFF6B}
button:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid #9DAE7E;outline-offset:2px}
input{font:inherit;padding:9px 12px;border:1px solid #9DAE7E;border-radius:8px;max-width:100%}
code.key{display:block;padding:12px;background:#F4F9D1;border-radius:8px;font-size:15px;user-select:all;overflow-wrap:anywhere}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
form{margin:0}
</style></head><body>${RIBBON}<main><p class="muted"><a href="/">← Christmas Cards (staging)</a> · <a href="/admin">Admin</a> · <a href="/__staging/">Staging tools</a></p>${body}</main></body></html>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, no-transform' } });
}

/** The ribbon on every staging page, so nobody mistakes it for the live app. */
export const RIBBON =
  '<div role="note" aria-label="Staging" style="position:fixed;z-index:2147483646;left:50%;bottom:10px;transform:translateX(-50%);max-width:calc(100% - 24px);box-sizing:border-box;background:#B3261E;color:#fff;font:700 13px/1.3 Arial,sans-serif;letter-spacing:.04em;padding:7px 14px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.25);text-align:center">STAGING · test data, not the live card list · <a href="/__staging/" style="color:#fff">Staging tools</a></div>';

/** The feedback tool's staging twin: staging pages load its widget, so nothing from staging reaches live feedback. */
export const STAGING_FEEDBACK = 'https://staging-feedback.overyondrdev.com';
const LIVE_FEEDBACK = 'https://feedback.overyondrdev.com';

/** Add the ribbon to an HTML response (staging only). */
export async function withRibbon(res) {
  if (!(res.headers.get('content-type') || '').includes('text/html') || !res.body) return res;
  const html = await res.text();
  if (html.includes('aria-label="Staging"')) return new Response(html, res);
  const out = html
    .replace(/<title>/i, '<title>[STAGING] ')
    .replace(/<body([^>]*)>/i, (m) => m + RIBBON)
    // The feedback widget from the feedback tool's staging twin (never the live tool from staging).
    .replace(`${LIVE_FEEDBACK}/widget.js`, `${STAGING_FEEDBACK}/widget.js`);
  const headers = new Headers(res.headers);
  headers.delete('etag');
  headers.delete('content-length');
  // The CSP allows the staging twin instead of the live tool.
  const csp = headers.get('content-security-policy');
  if (csp) headers.set('content-security-policy', csp.split(LIVE_FEEDBACK).join(STAGING_FEEDBACK));
  // no-transform: Cloudflare then leaves the page as it is and doesn't add its Web Analytics beacon (a zone setting for
  // overyondrdev.com), which the CSP blocks: one console error on every staging page, nothing measured.
  const cc = headers.get('cache-control');
  headers.set('cache-control', cc ? (/no-transform/i.test(cc) ? cc : `${cc}, no-transform`) : 'no-cache, no-transform');
  return new Response(out, { status: res.status, headers });
}

const testCookie = (value, maxAge) => `${TEST_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
const STATE_LABEL = { open: 'Open (staff add and edit)', closed: 'Closed (staff read-only, digital card)', retired: 'Retired (card ended)' };

async function currentState(env) {
  const { results } = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('closed', 'card_retired', 'closes_at')").all();
  const s = Object.fromEntries(results.map((r) => [r.key, r.value]));
  if (s.card_retired === '1') return 'retired';
  if (s.closed === '1' || (s.closes_at && Date.parse(s.closes_at) <= Date.now())) return 'closed';
  return 'open';
}

/** Every /__staging/ path. `signedIn` is who is signed in (test or real person), or null. 404 in production. */
export async function stagingRoute(request, env, url, signedIn) {
  if (!isStaging(env) || !env.DB) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  await ensureSchema(env.DB);
  await stagingTables(env);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;
  const form = (request.headers.get('content-type') || '').includes('application/x-www-form-urlencoded');
  const body = async () => (form ? Object.fromEntries(await request.formData()) : await request.json().catch(() => ({})));

  if (path === '/__staging/test-login' && method === 'POST') {
    const b = await body();
    const as = String(b.as || '').trim().toLowerCase();
    const allowed = (await hasCiKey(request, env)) || (sameOrigin(request, url) && !!(await realOwner(request, env)));
    if (!allowed) return json({ error: 'A CI key (X-Staging-Key) or an owner signed in with their own account is required.' }, 403);
    if (!TEST_EMAILS.includes(as)) return json({ error: 'Not a staging test person.', people: TEST_EMAILS }, 400);
    const cookie = testCookie(await mintTestSession(env, as), TEST_SESSION_SECONDS);
    if (form) return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': cookie, 'cache-control': 'no-store' } });
    return json({ ok: true, email: as, expires_in: TEST_SESSION_SECONDS }, 200, { 'set-cookie': cookie });
  }
  if (path === '/__staging/test-logout' && method === 'POST') {
    if (!sameOrigin(request, url) && !(await hasCiKey(request, env))) return json({ error: 'Request blocked.' }, 403);
    return new Response(null, { status: 303, headers: { location: '/__staging/', 'set-cookie': testCookie('', 0), 'cache-control': 'no-store' } });
  }
  if (path === '/__staging/reset' && method === 'POST') {
    if (!(await hasCiKey(request, env))) return json({ error: 'A CI key (X-Staging-Key) is required.' }, 403);
    const b = await body();
    return json({ ok: true, ...(await resetStaging(env, { seed: !!b.seed })) });
  }
  if (path === '/__staging/state' && method === 'POST') {
    const ci = await hasCiKey(request, env);
    const owner = !ci && sameOrigin(request, url) ? await realOwner(request, env) : null;
    if (!ci && !owner) return json({ error: 'A CI key (X-Staging-Key) or an owner signed in with their own account is required.' }, 403);
    const b = await body();
    if (!STATES.includes(b.state)) return json({ error: 'state must be open, closed or retired' }, 400);
    await setState(env, b.state);
    if (form) return new Response(null, { status: 303, headers: { location: '/__staging/', 'cache-control': 'no-store' } });
    return json({ ok: true, state: b.state });
  }
  if (path === '/__staging/seed' && method === 'POST') {
    // Owner button: start again with the fictional sample data (same as the tests' reset + seed).
    const owner = sameOrigin(request, url) ? await realOwner(request, env) : null;
    if (!owner && !(await hasCiKey(request, env))) return json({ error: 'Only an owner or a CI key can do this.' }, 403);
    await resetStaging(env, { seed: true });
    if (form) return new Response(null, { status: 303, headers: { location: '/__staging/', 'cache-control': 'no-store' } });
    return json({ ok: true });
  }

  // Everything else needs a sign-in (real or test), like the rest of the app.
  if (!signedIn) return method === 'GET'
    ? new Response(null, { status: 302, headers: { location: loginUrl(request), 'cache-control': 'no-store' } })
    : json({ error: 'Please sign in.' }, 401);

  const owner = await realOwner(request, env);
  if (path === '/__staging/keys' && method === 'POST') {
    if (!owner || !sameOrigin(request, url)) return json({ error: 'Only an owner, signed in with their own account, can do this.' }, 403);
    const b = Object.fromEntries(await request.formData());
    if (b.revoke) {
      await env.DB.prepare('UPDATE staging_test_keys SET revoked_at = ? WHERE hash = ? AND revoked_at IS NULL').bind(new Date().toISOString(), String(b.revoke)).run();
      return new Response(null, { status: 303, headers: { location: '/__staging/' } });
    }
    const raw = new Uint8Array(32);
    crypto.getRandomValues(raw);
    const key = 'stgkey_' + b64u(raw);
    const label = String(b.label || 'GitHub Actions').slice(0, 80);
    await env.DB.prepare('INSERT INTO staging_test_keys (hash, label, created_by, created_at) VALUES (?, ?, ?, ?)').bind(await sha256(key), label, owner, new Date().toISOString()).run();
    return page('New CI key', `<h1>Your new CI key</h1>
<p>Copy it now: it is shown <strong>only once</strong> and only its fingerprint is stored. Don't paste it into chat or email.</p>
<code class="key">${esc(key)}</code>
<h2>Add it to GitHub (one time)</h2>
<ol><li>Open <a href="https://github.com/Overyondrdev/christmass-cards/settings/secrets/actions/new" rel="noreferrer" target="_blank">github.com/Overyondrdev/christmass-cards → Settings → Secrets and variables → Actions → New repository secret</a>.</li>
<li>Name: <strong>STAGING_TEST_SESSION_KEY</strong></li><li>Secret: paste the key above, then <strong>Add secret</strong>.</li></ol>
<p>The end-to-end tests run against staging from then on. Revoke a key any time on the <a href="/__staging/">staging tools</a> page.</p>`);
  }
  if (path === '/__staging/outbox' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT * FROM staging_outbox ORDER BY id DESC LIMIT 500').all();
    return page('Outbox', `<h1>Outbox</h1>
<p>What <a href="/admin/send">Send the card to a list</a> would have sent. On staging nothing leaves: no Google sign-in, no Gmail, no email.
Emptied by every staging reset.</p>
<p class="muted">${results.length} message${results.length === 1 ? '' : 's'} (newest first).</p>
${results.map((r) => `<div class="card"><strong>${esc(r.to_email)}</strong> · ${esc(r.subject || '')}<br><span class="muted">${esc(r.first_line || '')} · from ${esc(r.account || '?')} · run by ${esc(r.sent_by)} · ${esc(r.created_at.replace('T', ' ').slice(0, 19))}</span></div>`).join('')}`);
  }
  if (path === '/__staging' && method === 'GET') {
    const keys = owner ? (await env.DB.prepare('SELECT hash, label, created_at, last_used_at FROM staging_test_keys WHERE revoked_at IS NULL ORDER BY created_at DESC').all()).results : [];
    const acting = !!(await stagingTestUser(request, env));
    const state = await currentState(env);
    return page('Staging tools', `<h1>Staging: Christmas Cards</h1>
<p>This is the <strong>staging twin</strong> of the Christmas card list: the next version of the code, with fictional people and clients.
Try changes here before they go live. Nothing you do here touches the live list or its real addresses.</p>
<p><a href="/__staging/outbox">Outbox</a>: what “Send the card to a list” would have sent (nothing leaves staging).</p>
<p class="muted">You are signed in as <strong>${esc(signedIn)}</strong>${acting ? ' (a staging test person)' : ''}. The list is <strong>${esc(state)}</strong>.</p>
${acting ? `<form method="post" action="/__staging/test-logout"><button type="submit" class="alt">Stop acting as ${esc(signedIn)}</button></form>` : ''}
${owner ? `<h2>Open, closed or retired</h2><p>Switch the whole staging list between its three seasons (the same settings an admin changes in Settings).</p>
<div class="row">${STATES.map((s) => `<form method="post" action="/__staging/state"><input type="hidden" name="state" value="${s}"><button type="submit" aria-pressed="${s === state}">${esc(STATE_LABEL[s])}</button></form>`).join('')}</div>
<h2>Try it as someone else</h2><p>Sign in as one of the fictional test people (for 2 hours, on staging only).</p>
<div class="row">${Object.values(TEST_PEOPLE).map((p) => `<form method="post" action="/__staging/test-login"><input type="hidden" name="as" value="${esc(p.email)}"><button type="submit">${esc(p.name)} · ${esc(p.role || 'staff')}</button></form>`).join('')}</div>
<h2>Sample data</h2><form method="post" action="/__staging/seed"><button type="submit" class="alt">Start again with the sample clients</button></form>
<h2>CI keys for the end-to-end tests</h2>
<p>The automatic tests sign in as the test people with a CI key, kept as the GitHub secret <strong>STAGING_TEST_SESSION_KEY</strong>.</p>
${keys.map((k) => `<div class="card row"><span><strong>${esc(k.label)}</strong> · created ${esc(k.created_at.slice(0, 10))} · last used ${esc(k.last_used_at ? k.last_used_at.replace('T', ' ').slice(0, 16) : 'never')}</span><form method="post" action="/__staging/keys"><input type="hidden" name="revoke" value="${esc(k.hash)}"><button type="submit" class="alt">Revoke</button></form></div>`).join('')}
<form method="post" action="/__staging/keys" class="row"><label for="label">Label</label><input id="label" name="label" value="GitHub Actions" maxlength="80"><button type="submit">Create a CI key</button></form>`
    : '<p class="muted">Owners signed in with their own account also see the state switch, the test sign-in and the CI key tools here.</p>'}`);
  }
  return json({ error: 'Not found' }, 404);
}
