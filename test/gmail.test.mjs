// Sending the card from Gmail (public/gmail.js): pasted addresses, the compose link and its length limit, the MIME
// draft (UTF-8, both parts), the draft runner (rate, retries, expired sign-in) with a fake Gmail API, and the closed
// page's CSP and setup flag. The real Gmail API is never called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isEmail, parseOne, parseRecipients, mergeRecipients, firstName, composeUrl, COMPOSE_MAX, encodeHeader, formatAddress,
  buildMime, base64url, fromBase64url, createDrafts, draftLink, gmailAccount, GMAIL_API,
} from '../public/gmail.js';
import { buildEmail, defaultMessage } from '../public/holiday-email.js';
import { withGmailCsp, securityFor } from '../src/index.js';
import { gmailClientId } from '../src/api.js';
import worker from '../src/index.js';
import { fakeD1, call, JWK } from './helpers.mjs';

test('isEmail accepts ordinary addresses and refuses the rest', () => {
  for (const ok of ['a@b.co', 'maria.lopez+card@example.com', "o'neil@example.org", 'x@sub.domain.example', 'a@xn--bcher-kva.example'])
    assert.ok(isEmail(ok), ok);
  for (const bad of ['', 'a', 'a@b', '@b.com', 'a@@b.com', 'a@b.c', 'a b@c.com', 'a@b..com', '.a@b.com', 'a.@b.com', 'a@-b.com',
    'a@b.com\r\nBcc: x@y.com', '"a"@b.com', 'a@[1.2.3.4]', 'x'.repeat(65) + '@b.com', 'a@b.123'])
    assert.ok(!isEmail(bad), JSON.stringify(bad));
});

test('pasted addresses: separators, names, validation and duplicates', () => {
  const r = parseRecipients([
    'maria@example.com, John Smith <JOHN@example.com>; "Doe, Jane" <jane@example.com>',
    'not an email',
    'Sam Lee\tsam@example.com',
    '<ana@example.com>',
    'mailto:li@example.com',
    'john@example.com',
    'MARIA@example.com',
    'Maria Lopez <maria@example.com>',
    'two@example.com three@example.com',
    '',
    '   ',
    'bad@ex ample.com',
  ].join('\n'));
  assert.deepEqual(r.recipients, [
    { email: 'maria@example.com', name: 'Maria Lopez' }, // a later copy fills in the missing name
    { email: 'john@example.com', name: 'John Smith' },
    { email: 'jane@example.com', name: 'Doe, Jane' },
    { email: 'sam@example.com', name: 'Sam Lee' },
    { email: 'ana@example.com', name: '' },
    { email: 'li@example.com', name: '' },
  ]);
  assert.deepEqual(r.invalid, ['not an email', 'two@example.com three@example.com', 'bad@ex ample.com']);
  assert.equal(r.duplicates, 3);
  assert.deepEqual(parseOne('Name <bad@x>'), null);
  assert.deepEqual(parseRecipients(''), { recipients: [], invalid: [], duplicates: 0 });
});

test('merging ticked clients and pasted addresses drops repeats', () => {
  const m = mergeRecipients([{ email: 'A@example.com', name: 'Avery' }, { email: '', name: 'No email' }], [{ email: 'a@example.com', name: '' }, { email: 'b@example.com', name: '' }]);
  assert.deepEqual(m.recipients.map((r) => r.email), ['a@example.com', 'b@example.com']);
  assert.equal(m.recipients[0].name, 'Avery');
  assert.equal(m.duplicates, 1);
});

test('first names for "Dear …,"', () => {
  assert.equal(firstName('Maria Lopez'), 'Maria');
  assert.equal(firstName('Dr. Maria Lopez'), 'Maria');
  assert.equal(firstName('Mrs Ana-Sofía Ruiz'), 'Ana-Sofía');
  assert.equal(firstName('Lopez, Maria'), 'Maria');
  assert.equal(firstName('"Jane Doe"'), 'Jane');
  assert.equal(firstName('maria@example.com'), '');
  assert.equal(firstName('J. Smith'), '');
  assert.equal(firstName(''), '');
});

test('the Gmail compose link carries To, subject and the plain-text message, and stays under the limit', () => {
  const e = buildEmail({ greeting: 'Maria', message: defaultMessage(), signoff: 'Warm wishes,\nJane', cardUrl: 'https://cards.overyondrdev.com/holiday?from=Jane', gifUrl: 'https://cards.overyondrdev.com/holiday/yondr-holiday.gif' });
  const url = composeUrl({ to: 'maria@example.com', subject: 'Happy holidays from Yondr', intro: e.intro, outro: e.outro });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://mail.google.com/mail/');
  assert.equal(u.searchParams.get('view'), 'cm');
  assert.equal(u.searchParams.get('to'), 'maria@example.com');
  assert.equal(u.searchParams.get('su'), 'Happy holidays from Yondr');
  assert.equal(u.searchParams.get('body'), e.text);
  assert.match(e.text, /^Dear Maria,\n\nAs the year/);
  assert.match(e.text, /Open your card: https:\/\/cards\.overyondrdev\.com\/holiday\?from=Jane\n\nWarm wishes,\nJane$/);
  // An invalid recipient is left out rather than put in the link.
  assert.equal(new URL(composeUrl({ to: 'x@y.com&bcc=evil@z.com', subject: 's', intro: 'hi' })).searchParams.get('to'), null);
  // Too long: the message is shortened (never mid-character), the card link and sign-off are kept.
  const long = '😀 Ünïcødé '.repeat(400);
  const cut = composeUrl({ to: 'a@example.com', subject: 's', intro: long, outro: 'Open your card: https://x.example/holiday\n\nJane' });
  assert.ok(cut.length <= COMPOSE_MAX, `${cut.length}`);
  const body = new URL(cut).searchParams.get('body');
  assert.match(body, /…\n\nOpen your card: https:\/\/x\.example\/holiday\n\nJane$/);
  assert.ok(!body.includes('�'));
  assert.ok(composeUrl({ subject: 's', intro: 'x'.repeat(50), outro: 'end', max: 150 }).length <= 150);
});

test('MIME draft: UTF-8 subject, To/Bcc, plain text and HTML parts, base64url', () => {
  const e = buildEmail({ greeting: 'José', message: 'Felices fiestas — 🎄 & <b>you</b>', signoff: 'Warm wishes,\nZoë', cardUrl: 'https://cards.overyondrdev.com/holiday', gifUrl: 'https://cards.overyondrdev.com/holiday/yondr-holiday.gif' });
  const mime = buildMime({ to: [{ email: 'jose@example.com', name: 'José Núñez' }], bcc: [{ email: 'b@example.com' }, { email: 'bad' }], subject: '¡Felices fiestas de Yondr! 🎄', text: e.text, html: e.html, boundary: 'B' });
  assert.ok(/^[\x00-\x7f]*$/.test(mime), 'the MIME text itself is ASCII');
  assert.ok(!/[^\r]\n/.test(mime), 'CRLF line endings');
  const [head, ...rest] = mime.split('\r\n\r\n');
  assert.match(head, /^MIME-Version: 1\.0\r\n/);
  assert.match(head, /\r\nTo: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <jose@example\.com>\r\n/);
  assert.match(head, /\r\nBcc: b@example\.com\r\n/);
  assert.match(head, /Content-Type: multipart\/alternative; boundary="B"$/);
  const subj = head.match(/Subject: ([\s\S]*?)\r\nContent-Type/)[1];
  const decoded = subj.split('\r\n ').map((w) => Buffer.from(w.match(/^=\?UTF-8\?B\?(.*)\?=$/)[1], 'base64').toString('utf8')).join('');
  assert.equal(decoded, '¡Felices fiestas de Yondr! 🎄');
  for (const w of subj.split('\r\n ')) assert.ok(w.length <= 75, w);
  const body = rest.join('\r\n\r\n');
  const parts = body.split('--B').slice(1, -1);
  assert.equal(parts.length, 2);
  assert.ok(body.trimEnd().endsWith('--B--'));
  const partBody = (p) => Buffer.from(p.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
  assert.match(parts[0], /Content-Type: text\/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64/);
  assert.match(parts[1], /Content-Type: text\/html; charset="UTF-8"\r\nContent-Transfer-Encoding: base64/);
  assert.equal(partBody(parts[0]), e.text.replace(/\n/g, '\r\n'));
  const html = partBody(parts[1]);
  assert.ok(html.includes(e.html));
  assert.match(html, /<meta charset="utf-8">/);
  assert.match(html, /Felices fiestas — 🎄 &amp; &lt;b&gt;you&lt;\/b&gt;/);
  for (const line of body.split('\r\n')) assert.ok(line.length <= 78, line.length);
  // base64url round trip, URL-safe alphabet, no padding.
  const raw = base64url(mime);
  assert.match(raw, /^[A-Za-z0-9_-]+$/);
  assert.equal(fromBase64url(raw), mime);
  assert.equal(fromBase64url(base64url('ÿ€😀')), 'ÿ€😀');
});

test('headers can’t be injected through names, subjects or addresses', () => {
  assert.equal(encodeHeader('Hi\r\nBcc: x@y.com'), 'Hi Bcc: x@y.com');
  assert.equal(formatAddress({ email: 'a@example.com', name: 'Evil\r\nBcc: x@y.com' }), '"Evil Bcc: x@y.com" <a@example.com>');
  assert.equal(formatAddress({ email: 'a@example.com', name: 'Doe, "Jane"' }), '"Doe, \\"Jane\\"" <a@example.com>');
  assert.equal(formatAddress({ email: 'a@example.com', name: 'Jane Doe' }), 'Jane Doe <a@example.com>');
  assert.equal(formatAddress({ email: 'a@example.com\r\nBcc: x@y.com' }), null);
  const mime = buildMime({ to: [{ email: 'x@y.com>\r\nBcc: evil@z.com' }], subject: 's\r\nBcc: evil@z.com', text: 't', html: 'h', boundary: 'B' });
  assert.doesNotMatch(mime, /\r\nBcc:/);
  assert.doesNotMatch(mime, /\r\nTo:/);
});

// A fake Gmail API: records requests, answers from a script of statuses.
function fakeGmail(statuses = []) {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    const status = statuses[calls.length - 1] ?? 200;
    if (status === 'network') throw new TypeError('Failed to fetch');
    if (status === 200) { n += 1; return new Response(JSON.stringify({ id: 'r-' + n, message: { id: 'abc' + n.toString(16).padStart(6, '0') } }), { status }); }
    const reason = status === 403 && statuses.rate ? 'userRateLimitExceeded' : 'forbidden';
    return new Response(JSON.stringify({ error: { message: 'Error ' + status, errors: [{ reason }] } }), { status });
  };
  return { calls, fetchImpl };
}
const sleeps = [];
const sleep = async (ms) => { sleeps.push(ms); };
const jobs = (k) => Array.from({ length: k }, (_, i) => ({ key: 'k' + i, raw: () => `To: r${i}@example.com\r\n\r\nhi` }));

test('drafts are created one by one at a gentle pace, with the token and the raw message', async () => {
  sleeps.length = 0;
  const g = fakeGmail();
  const progress = [];
  const r = await createDrafts({ jobs: jobs(3), token: 'tok', fetchImpl: g.fetchImpl, sleep, onProgress: (p) => progress.push(p.done) });
  assert.equal(r.created.length, 3);
  assert.deepEqual(r.created[0], { key: 'k0', id: 'r-1', messageId: 'abc000001' });
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.notAttempted, []);
  assert.equal(r.stopped, '');
  assert.deepEqual(progress, [1, 2, 3]);
  assert.deepEqual(sleeps, [500, 500], 'about 2 a second');
  for (const c of g.calls) {
    assert.equal(c.url, GMAIL_API + '/drafts');
    assert.equal(c.url, 'https://gmail.googleapis.com/gmail/v1/users/me/drafts');
    assert.equal(c.init.method, 'POST');
    assert.equal(c.init.headers.authorization, 'Bearer tok');
  }
  assert.equal(fromBase64url(g.calls[1].body.message.raw), 'To: r1@example.com\r\n\r\nhi');
});

test('rate limits and server errors are retried; other errors are reported and the run goes on', async () => {
  sleeps.length = 0;
  const g = fakeGmail([429, 503, 200, 400, 'network', 200]);
  const r = await createDrafts({ jobs: jobs(3), token: 't', fetchImpl: g.fetchImpl, sleep });
  assert.deepEqual(r.created.map((c) => c.key), ['k0', 'k2']);
  assert.deepEqual(r.failed, [{ key: 'k1', error: 'Error 400' }]);
  assert.deepEqual(sleeps, [1000, 2000, 500, 500, 1000]);
  const limited = fakeGmail(Object.assign([403, 200], { rate: true }));
  const r2 = await createDrafts({ jobs: jobs(1), token: 't', fetchImpl: limited.fetchImpl, sleep });
  assert.equal(r2.created.length, 1, "Gmail's rate-limit 403 is retried");
  const always = fakeGmail([500, 500, 500, 500]);
  const r3 = await createDrafts({ jobs: jobs(1), token: 't', fetchImpl: always.fetchImpl, sleep });
  assert.equal(always.calls.length, 4);
  assert.equal(r3.failed.length, 1);
});

test('an expired sign-in, missing permission or Stop ends the run; the rest is left for next time', async () => {
  const g = fakeGmail([200, 401]);
  const r = await createDrafts({ jobs: jobs(4), token: 't', fetchImpl: g.fetchImpl, sleep });
  assert.equal(r.stopped, 'auth');
  assert.deepEqual(r.created.map((c) => c.key), ['k0']);
  assert.deepEqual(r.notAttempted, ['k1', 'k2', 'k3']);
  assert.equal(g.calls.length, 2);
  const p = await createDrafts({ jobs: jobs(2), token: 't', fetchImpl: fakeGmail([403]).fetchImpl, sleep });
  assert.equal(p.stopped, 'permission');
  assert.deepEqual(p.notAttempted, ['k0', 'k1']);
  let k = 0;
  const s = await createDrafts({ jobs: jobs(5), token: 't', fetchImpl: fakeGmail().fetchImpl, sleep, shouldStop: () => k++ >= 2 });
  assert.equal(s.stopped, 'user');
  assert.equal(s.created.length, 2);
  assert.deepEqual(s.notAttempted, ['k2', 'k3', 'k4']);
});

test('draft links and the account name', async () => {
  assert.equal(draftLink('jane@overyondr.com', '18c2f0a1b2c3d4e5'), 'https://mail.google.com/mail/u/0/?authuser=jane%40overyondr.com#drafts?compose=18c2f0a1b2c3d4e5');
  assert.equal(draftLink('', ''), 'https://mail.google.com/mail/#drafts');
  assert.equal(draftLink('jane@overyondr.com', 'javascript:alert(1)'), 'https://mail.google.com/mail/u/0/?authuser=jane%40overyondr.com#drafts');
  const ok = async () => new Response(JSON.stringify({ emailAddress: 'Jane@overyondr.com' }));
  assert.equal(await gmailAccount('t', ok), 'jane@overyondr.com');
  assert.equal(await gmailAccount('t', async () => new Response('', { status: 401 })), '');
  assert.equal(await gmailAccount('t', async () => { throw new Error('offline'); }), '');
});

test('the closed page alone may load Google sign-in and call the Gmail API', async () => {
  const csp = securityFor({})['Content-Security-Policy'];
  const g = withGmailCsp(csp);
  assert.match(g, /script-src 'self' https:\/\/accounts\.google\.com\/gsi\/client https:\/\/auth/);
  assert.match(g, /connect-src 'self' https:\/\/accounts\.google\.com\/gsi\/ https:\/\/gmail\.googleapis\.com /);
  assert.match(g, /frame-src https:\/\/accounts\.google\.com\/gsi\/; frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /google/);
  const env = { YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DEV_EMAIL: 'jane@overyondr.com', DB: fakeD1() };
  const closed = await call(env, '/closed-preview');
  assert.equal(closed.status, 200);
  assert.match(closed.headers.get('content-security-policy'), /gmail\.googleapis\.com/);
  for (const path of ['/', '/list', '/admin']) {
    const res = await call(env, path);
    assert.equal(res.status, 200, path);
    assert.doesNotMatch(res.headers.get('content-security-policy'), /google/, path);
  }
  const api = await call(env, '/api/me');
  assert.doesNotMatch(api.headers.get('content-security-policy'), /google/);
  // Once registration closes, "/" is the closed page and gets the Gmail policy too.
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('closed', '1')").run();
  const home = await call(env, '/');
  assert.match(await home.text(), /Many clients/);
  assert.match(home.headers.get('content-security-policy'), /gmail\.googleapis\.com/);
  assert.equal(worker.fetch.length >= 1, true);
});

test('the Gmail client ID is passed on only when it looks like one', async () => {
  assert.equal(gmailClientId({}), '');
  assert.equal(gmailClientId({ GOOGLE_GMAIL_CLIENT_ID: '' }), '');
  assert.equal(gmailClientId({ GOOGLE_GMAIL_CLIENT_ID: 'x"><script>' }), '');
  assert.equal(gmailClientId({ GOOGLE_GMAIL_CLIENT_ID: ' 123-abc.apps.googleusercontent.com ' }), '123-abc.apps.googleusercontent.com');
  const env = { YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DEV_EMAIL: 'jane@overyondr.com', DB: fakeD1() };
  assert.equal((await (await call(env, '/api/me')).json()).gmailClientId, '');
  const me = await (await call({ ...env, GOOGLE_GMAIL_CLIENT_ID: '123-abc.apps.googleusercontent.com' }, '/api/me')).json();
  assert.equal(me.gmailClientId, '123-abc.apps.googleusercontent.com');
});
