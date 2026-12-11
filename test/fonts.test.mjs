// The brand fonts (Exposure, Milling; 205TF) for the staff pages and /admin: served from the read-only YONDR_FONTS
// bucket at /fonts/205tf-*, only to a signed-in person, only known files, same-origin only (src/yondr-fonts.js;
// overyondr-website-v1 handbook 13 "Brand type"). The public card (/holiday) never uses them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { YONDR_FONT_FILES } from '../src/yondr-fonts.js';
import FILES from '../src/static.generated.js';
import { fakeD1, call, JWK } from './helpers.mjs';

const FONT = '/fonts/205tf-milling-triplex1mm-98ffbd27.woff2';
const STAFF = 'sam.staff@overyondr.com';

function fontBucket() {
  const m = new Map(YONDR_FONT_FILES.map((f) => [f.slice(1), new Uint8Array([119, 79, 70, 50])]));
  return { async get(key) { const b = m.get(key); return b ? { size: b.byteLength, body: new Response(b).body, httpEtag: `"${b.byteLength}"` } : null; } };
}
const env = (extra = {}) => ({ YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DB: fakeD1(), YONDR_FONTS: fontBucket(), ...extra });

test('signed in: a brand font, same-origin only, cached privately for good, never as an attachment', async () => {
  const res = await call(env({ DEV_EMAIL: STAFF }), FONT, { headers: { origin: 'https://v1.overyondrdev.com' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'font/woff2');
  assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.equal(res.headers.get('content-disposition'), null);
  assert.equal((await res.arrayBuffer()).byteLength, 4);
});

test('signed out: the sign-in redirect, never the font or the type stylesheet', async () => {
  const font = await call(env(), FONT);
  assert.equal(font.status, 302);
  assert.match(font.headers.get('location'), /^https:\/\/auth\.overyondrdev\.com\/login/);
  assert.equal((await call(env(), '/yondr-type.css')).status, 302);
  assert.equal((await call(env(), FONT, { method: 'POST' })).status, 401);
});

test('unknown files and a missing bucket answer 404; the OFL fonts stay where they were', async () => {
  const e = env({ DEV_EMAIL: STAFF });
  assert.equal((await call(e, '/fonts/205tf-milling-other.woff2')).status, 404);
  assert.equal((await call(env({ DEV_EMAIL: STAFF, YONDR_FONTS: undefined }), FONT)).status, 404);
  const ofl = await call(env(), '/fonts/fraunces-latin-500-normal.woff2');
  assert.equal(ofl.status, 200);
});

test('staff pages and /admin load the shared type stylesheet first; every font it names is served', async () => {
  const e = env({ DEV_EMAIL: STAFF });
  for (const page of ['/index.html', '/admin.html', '/closed.html']) {
    const html = new TextDecoder().decode(Uint8Array.from(atob(FILES[page].b64), (c) => c.charCodeAt(0)));
    const type = html.indexOf('<link rel="stylesheet" href="/yondr-type.css" />');
    assert.ok(type > 0 && type < html.indexOf('<link rel="stylesheet" href="/app.css" />'), page);
  }
  const css = await call(e, '/yondr-type.css');
  assert.equal(css.status, 200);
  const urls = [...(await css.text()).matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(urls.length >= 10);
  for (const u of urls) assert.ok(YONDR_FONT_FILES.includes(u), u);
});

test('the public card never names or loads the licensed fonts', () => {
  for (const f of readdirSync(new URL('../card/', import.meta.url))) {
    if (!/\.(html|css|js)$/.test(f)) continue;
    assert.doesNotMatch(readFileSync(new URL('../card/' + f, import.meta.url), 'utf8'), /205tf|Yondr Exposure|Yondr Milling|yondr-type\.css/i, f);
  }
  assert.doesNotMatch(readFileSync(new URL('../src/holiday.js', import.meta.url), 'utf8'), /205tf|yondr-type|yondr-fonts/i);
});
