// Send the card to a list (/admin/send): reading the list (columns matched automatically, duplicates), sorting it
// (already sent, do-not-email), the run plan and its caps, the send runner (about one a second, retries with backoff,
// Stop, expired sign-in, daily limit) with a fake clock and a fake Gmail, the opt-out line, and the admin-only API
// (src/send.js) with the staging Outbox. The real Gmail API is never called. Fictional people only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseList, rowsToRecipients, prepareList, clientsToRecipients, mapColumns, listNameFrom, listEmails, columnChoices } from '../public/send-list.js';
import { planRun, runSends, gmailTransport, eta, contentKey, RUN_CAP, DAILY_CAP, SEND_GAP_MS, BACKOFF_MS, LIST_SCOPES } from '../public/send-run.js';
import { buildEmail, OPT_OUT_LINE, personalUrl } from '../public/holiday-email.js';
import { merge, usesOrg, insertAt, listMessage, ORG_FALLBACK } from '../public/merge.js';
import { withoutOrg } from '../public/send-list.js';
import { fromBase64url, GMAIL_API } from '../public/gmail.js';
import { withGmailCsp } from '../src/index.js';
import { fakeD1, call, JWK } from './helpers.mjs';

// ------------------------------------------------------------------ reading the list
test('CSV with a header: email, first and last name, company matched; names and "Dear <first>" filled in', () => {
  const r = parseList('First Name,Last Name,Company,E-mail Address\nAvery,Example,Northwind,AVERY@northwind.example\nBlake,Sample,Contoso,blake@contoso.example\n');
  assert.deepEqual(r.columns, ['Email', 'First name', 'Last name', 'School or company']);
  assert.deepEqual(r.recipients, [
    { email: 'avery@northwind.example', name: 'Avery Example', first: 'Avery', company: 'Northwind' },
    { email: 'blake@contoso.example', name: 'Blake Sample', first: 'Blake', company: 'Contoso' },
  ]);
  assert.deepEqual(r.invalid, []);
});

test('a full-name column gives the first name; titles and "Last, First" are handled; bad rows are reported', () => {
  const r = rowsToRecipients([['Name', 'Email', 'Organization'], ['Dr. Maria Lopez', 'maria@example.com', 'Tailspin'], ['Lopez, Ana', 'ana@example.com', ''],
    ['No Email', '', 'Fabrikam'], ['Typo', 'typo@example', 'X']]);
  assert.deepEqual(r.recipients.map((x) => [x.email, x.first]), [['maria@example.com', 'Maria'], ['ana@example.com', 'Ana']]);
  assert.deepEqual(r.invalid, ['No Email Fabrikam', 'typo@example']);
});

test('pasted spreadsheet cells without a header: the email column is found by its content', () => {
  const r = parseList('Avery Example\tNorthwind\tavery@northwind.example\nBlake Sample\tContoso\tblake@contoso.example');
  assert.deepEqual(r.recipients.map((x) => [x.name, x.company, x.email, x.first]), [
    ['Avery Example', 'Northwind', 'avery@northwind.example', 'Avery'], ['Blake Sample', 'Contoso', 'blake@contoso.example', 'Blake']]);
});

test('plain pasted addresses ("Name <email>", commas, semicolons, new lines) and their duplicates', () => {
  const r = parseList('pat@example.com, "Lopez, Maria" <maria@example.com>; not-an-email\nPAT@example.com');
  assert.deepEqual(r.recipients.map((x) => [x.email, x.first]), [['pat@example.com', ''], ['maria@example.com', 'Maria']]);
  assert.deepEqual(r.invalid, ['not-an-email']);
  assert.equal(prepareList(r).duplicates, 1);
});

test('columns: exact names first, then names that contain one', () => {
  assert.deepEqual(mapColumns(['Contact name', 'Work Email', 'Company name']), { email: 1, name: 0, company: 2 });
  assert.deepEqual(mapColumns(['Primary email address', 'Client first name']), { email: 0, first: 1 });
});

test('prepareList: each address once, then do-not-email, then already sent; the rest are ready', () => {
  const parsed = parseList('Email,Name\na@example.com,Avery\nb@example.com,Blake\nc@example.com,\nC@example.com,Charlie\nd@example.com,Dana\nbad,Bad');
  const p = prepareList(parsed, { sent: new Set(['b@example.com', 'd@example.com']), blocked: new Set(['d@example.com']) });
  assert.deepEqual(p.ready.map((r) => r.email), ['a@example.com', 'c@example.com']);
  assert.equal(p.ready[1].first, 'Charlie', 'a later copy fills in a missing name');
  assert.deepEqual(p.alreadySent.map((r) => r.email), ['b@example.com']);
  assert.deepEqual(p.doNotEmail.map((r) => r.email), ['d@example.com'], 'do-not-email wins over already sent');
  assert.equal(p.duplicates, 1);
  assert.deepEqual(p.invalid, ['bad']);
  assert.deepEqual(listEmails(parsed), ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com']);
});

test('clients from the card list: only those with an email', () => {
  const r = clientsToRecipients([{ name: 'Avery Example', company: 'Northwind', email: 'Avery@northwind.example ' }, { name: 'Charlie', email: '' }, { name: 'X', email: 'x@y' }]);
  assert.deepEqual(r, [{ email: 'avery@northwind.example', name: 'Avery Example', first: 'Avery', company: 'Northwind' }]);
});

test('list names', () => {
  assert.equal(listNameFrom('Holiday partners 2026.xlsx'), 'Holiday partners 2026');
  assert.equal(listNameFrom('', new Date('2026-12-16T12:00:00Z')), 'Pasted list 16 Dec');
});

// ------------------------------------------------------------------ plan and caps
test('planRun: at most RUN_CAP a run, and never past the mailbox’s daily allowance', () => {
  const ready = Array.from({ length: 700 }, (_, i) => ({ email: `p${i}@example.com` }));
  assert.equal(RUN_CAP, 500);
  assert.ok(DAILY_CAP < 2000, 'under Google Workspace’s daily limit');
  const a = planRun(ready);
  assert.equal(a.now.length, 500); assert.equal(a.later.length, 200); assert.equal(a.reason, 'run');
  const b = planRun(ready, { sentToday: DAILY_CAP - 120 });
  assert.equal(b.now.length, 120); assert.equal(b.reason, 'daily');
  const c = planRun(ready, { sentToday: DAILY_CAP + 5 });
  assert.equal(c.now.length, 0); assert.equal(c.reason, 'daily');
  const d = planRun(ready.slice(0, 3));
  assert.equal(d.now.length, 3); assert.equal(d.reason, '');
});

test('eta and the test fingerprint', () => {
  assert.equal(eta(10), 'under a minute');
  assert.equal(eta(238), 'about 5 minutes');
  assert.equal(contentKey({ subject: 'A ', message: 'B' }), contentKey({ subject: 'A', message: 'B ' }));
  assert.notEqual(contentKey({ subject: 'A', message: 'B' }), contentKey({ subject: 'A', message: 'C' }));
});

// ------------------------------------------------------------------ the runner
const okRes = (id = 'm1') => ({ ok: true, status: 200, json: async () => ({ id }) });
const errRes = (status, reason = '', message = 'error') => ({ ok: false, status, json: async () => ({ error: { message, errors: reason ? [{ reason }] : [] } }) });
const clock = () => { const waits = []; return { waits, sleep: async (ms) => { waits.push(ms); } }; };
const jobsFor = (k) => Array.from({ length: k }, (_, i) => ({ key: `p${i}@example.com` }));

test('runSends: about one a second, each message recorded right after it is sent', async () => {
  const c = clock();
  const order = [];
  const progress = [];
  const r = await runSends({ jobs: jobsFor(3), sleep: c.sleep, send: async (j) => { order.push('send ' + j.key); return okRes(j.key); },
    record: async (j) => { order.push('record ' + j.key); }, onProgress: (p) => progress.push(p.done) });
  assert.equal(SEND_GAP_MS, 1000);
  assert.deepEqual(c.waits, [1000, 1000], 'a gap between messages, none before the first');
  assert.deepEqual(order, ['send p0@example.com', 'record p0@example.com', 'send p1@example.com', 'record p1@example.com', 'send p2@example.com', 'record p2@example.com']);
  assert.deepEqual(r.sent.map((s) => s.key), ['p0@example.com', 'p1@example.com', 'p2@example.com']);
  assert.deepEqual(progress, [1, 2, 3]);
  assert.equal(r.stopped, '');
});

test('runSends: rate limits and server errors are retried with backoff; a refused address fails alone', async () => {
  const c = clock();
  const answers = { 'p0@example.com': [errRes(429, 'rateLimitExceeded'), errRes(503), okRes()], 'p1@example.com': [errRes(400, 'invalidArgument', 'Invalid To header')],
    'p2@example.com': [errRes(403, 'userRateLimitExceeded'), okRes()] };
  const r = await runSends({ jobs: jobsFor(3), sleep: c.sleep, send: async (j) => answers[j.key].shift() });
  assert.deepEqual(c.waits, [BACKOFF_MS[0], BACKOFF_MS[1], 1000, 1000, BACKOFF_MS[0]]);
  assert.deepEqual(r.sent.map((s) => s.key), ['p0@example.com', 'p2@example.com']);
  assert.deepEqual(r.failed, [{ key: 'p1@example.com', error: 'Invalid To header' }]);
});

test('runSends: gives up after the last backoff; network errors are retried too', async () => {
  const c = clock();
  let calls = 0;
  const r = await runSends({ jobs: jobsFor(1), sleep: c.sleep, send: async () => { calls += 1; throw new Error('offline'); } });
  assert.equal(calls, BACKOFF_MS.length + 1);
  assert.deepEqual(c.waits, BACKOFF_MS);
  assert.deepEqual(r.failed, [{ key: 'p0@example.com', error: 'Network problem' }]);
});

test('runSends: Stop, an expired sign-in, a missing permission and the daily limit stop the run; the rest are kept', async () => {
  let stop = false;
  const a = await runSends({ jobs: jobsFor(5), sleep: async () => {}, send: async (j) => { if (j.key === 'p1@example.com') stop = true; return okRes(); }, shouldStop: () => stop });
  assert.equal(a.stopped, 'user');
  assert.deepEqual(a.sent.map((s) => s.key), ['p0@example.com', 'p1@example.com']);
  assert.deepEqual(a.notAttempted, ['p2@example.com', 'p3@example.com', 'p4@example.com']);

  for (const [res, why] of [[errRes(401), 'auth'], [errRes(403, 'insufficientPermissions'), 'permission'],
    [errRes(403, 'dailyLimitExceeded', 'Daily user sending quota exceeded.'), 'quota'], [errRes(429, '', 'Mail sending limit exceeded'), 'quota']]) {
    let k = 0;
    const r = await runSends({ jobs: jobsFor(3), sleep: async () => {}, send: async () => (++k === 1 ? okRes() : res) });
    assert.equal(r.stopped, why, why);
    assert.deepEqual(r.sent.map((s) => s.key), ['p0@example.com']);
    assert.deepEqual(r.notAttempted, ['p1@example.com', 'p2@example.com']);
  }
});

test('runSends: a message that was sent but could not be recorded still counts as sent and is listed', async () => {
  const r = await runSends({ jobs: jobsFor(2), sleep: async () => {}, send: async () => okRes(), record: async (j) => { if (j.key === 'p1@example.com') throw new Error('down'); } });
  assert.equal(r.sent.length, 2);
  assert.deepEqual(r.unrecorded, ['p1@example.com']);
});

test('gmailTransport: messages/send for Send now, drafts for drafts; the raw MIME is base64url', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) }); return okRes(); };
  await gmailTransport('tok', 'send', fetchImpl)({ raw: 'To: a@example.com\r\n\r\nHi' });
  await gmailTransport('tok', 'draft', fetchImpl)({ raw: () => 'To: b@example.com\r\n\r\nHi' });
  assert.equal(seen[0].url, `${GMAIL_API}/messages/send`);
  assert.equal(fromBase64url(seen[0].body.raw), 'To: a@example.com\r\n\r\nHi');
  assert.equal(seen[1].url, `${GMAIL_API}/drafts`);
  assert.equal(fromBase64url(seen[1].body.message.raw), 'To: b@example.com\r\n\r\nHi');
  assert.equal(seen[0].auth, 'Bearer tok');
  assert.deepEqual(LIST_SCOPES, ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.compose']);
});

test('list emails carry the polite opt-out line (no tracking); staff emails do not', () => {
  const e = buildEmail({ greeting: 'Avery', message: 'Hello', signoff: 'Warm wishes', cardUrl: 'https://cards.overyondrdev.com/holiday', footer: OPT_OUT_LINE });
  assert.ok(e.html.includes('Don’t want holiday cards from Yondr? Reply and let us know.'));
  assert.ok(e.text.endsWith('--\nDon’t want holiday cards from Yondr? Reply and let us know.'));
  assert.ok(!/<img[^>]+(width="1"|height="1")/.test(e.html), 'no tracking pixel');
  assert.ok(!buildEmail({ message: 'Hello' }).html.includes('Reply and let us know'));
});

// ------------------------------------------------------------------ the API (src/send.js)
const OWNER = 'olivia.owner@overyondr.com';
const ADMIN = 'casey.cardteam@overyondr.com';
const STAFF = 'sam.staff@overyondr.com';
function setup(extra = {}) {
  const DB = fakeD1();
  DB.raw.prepare("INSERT INTO admins (email, role, added_at) VALUES (?, 'owner', 'now'), (?, 'admin', 'now')").run(OWNER, ADMIN);
  const as = (email) => ({ YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DB, DEV_EMAIL: email, ...extra });
  return { DB, as };
}

test('the send API is for admins only', async () => {
  const { as } = setup();
  for (const [method, path, body] of [['POST', '/api/admin/send/check', { emails: ['a@example.com'] }], ['POST', '/api/admin/send/record', { email: 'a@example.com' }],
    ['GET', '/api/admin/send/summary'], ['GET', '/api/admin/do-not-email'], ['POST', '/api/admin/do-not-email', { emails: 'a@example.com' }]]) {
    assert.equal((await call(as(STAFF), path, { method, body })).status, 403, `${method} ${path}`);
  }
  assert.equal((await call(as(ADMIN), '/api/admin/send/summary')).status, 200);
});

test('recorded sends are skipped next time; the mailbox’s 24-hour count; only email, time, list and who are kept', async () => {
  const { DB, as } = setup();
  const acct = 'cards.mailbox@overyondr.com';
  for (const e of ['a@example.com', 'B@example.com']) {
    const r = await call(as(ADMIN), '/api/admin/send/record', { method: 'POST', body: { email: e, list: 'Partners', account: acct, via: 'gmail', html: '<p>never stored</p>', token: 'never stored' } });
    assert.equal(r.status, 200);
  }
  assert.equal((await call(as(ADMIN), '/api/admin/send/record', { method: 'POST', body: { email: 'nope' } })).status, 422);
  const c = await (await call(as(ADMIN), '/api/admin/send/check', { method: 'POST', body: { emails: ['a@example.com', 'b@example.com', 'c@example.com', 'junk'], account: acct } })).json();
  assert.deepEqual(c.sent.sort(), ['a@example.com', 'b@example.com']);
  assert.equal(c.sentToday, 2);
  assert.equal(c.runCap, RUN_CAP);
  assert.equal(c.dailyCap, DAILY_CAP);
  const row = DB.raw.prepare('SELECT * FROM card_sends WHERE email = ?').get('b@example.com');
  assert.deepEqual(Object.keys(row).sort(), ['account', 'email', 'id', 'list_name', 'sent_at', 'sent_by', 'via']);
  assert.equal(row.sent_by, ADMIN);
  assert.equal(row.list_name, 'Partners');
  const s = await (await call(as(ADMIN), '/api/admin/send/summary')).json();
  assert.equal(s.total.people, 2);
  assert.equal(s.lists[0].list_name, 'Partners');
});

test('check works past D1’s parameter limit (chunks)', async () => {
  const { DB, as } = setup();
  const emails = Array.from({ length: 250 }, (_, i) => `p${i}@example.com`);
  const ins = DB.raw.prepare("INSERT INTO card_sends (email, sent_at, sent_by) VALUES (?, '2026-12-01', 'x')");
  for (const e of emails.filter((_, i) => i % 50 === 0)) ins.run(e);
  const c = await (await call(as(ADMIN), '/api/admin/send/check', { method: 'POST', body: { emails } })).json();
  assert.equal(c.sent.length, 5);
});

test('do-not-email: add (pasted), list, remove (kept with removed_at), add again; it blocks sending', async () => {
  const { DB, as } = setup();
  const add = await (await call(as(ADMIN), '/api/admin/do-not-email', { method: 'POST', body: { emails: 'Pat <PAT@example.com>, x@example.com\nnot-valid' } })).json();
  assert.equal(add.added, 2);
  assert.deepEqual(add.invalid, ['not-valid']);
  let list = await (await call(as(ADMIN), '/api/admin/do-not-email')).json();
  assert.deepEqual(list.items.map((i) => i.email).sort(), ['pat@example.com', 'x@example.com']);
  let c = await (await call(as(ADMIN), '/api/admin/send/check', { method: 'POST', body: { emails: ['pat@example.com', 'y@example.com'] } })).json();
  assert.deepEqual(c.blocked, ['pat@example.com']);
  assert.equal((await call(as(ADMIN), '/api/admin/do-not-email', { method: 'DELETE', body: { email: 'pat@example.com' } })).status, 200);
  assert.ok(DB.raw.prepare('SELECT removed_at FROM do_not_email WHERE email = ?').get('pat@example.com').removed_at, 'never deleted');
  list = await (await call(as(ADMIN), '/api/admin/do-not-email')).json();
  assert.deepEqual(list.items.map((i) => i.email), ['x@example.com']);
  c = await (await call(as(ADMIN), '/api/admin/send/check', { method: 'POST', body: { emails: ['pat@example.com'] } })).json();
  assert.deepEqual(c.blocked, []);
  await call(as(ADMIN), '/api/admin/do-not-email', { method: 'POST', body: { emails: ['pat@example.com'] } });
  assert.equal(DB.raw.prepare('SELECT removed_at FROM do_not_email WHERE email = ?').get('pat@example.com').removed_at, null);
});

test('the Outbox is staging only; production refuses outbox records', async () => {
  const prod = setup();
  assert.equal((await call(prod.as(ADMIN), '/api/admin/send/outbox', { method: 'POST', body: { to: 'a@example.com' } })).status, 404);
  assert.equal((await call(prod.as(ADMIN), '/api/admin/send/outbox')).status, 404);
  assert.equal((await call(prod.as(ADMIN), '/api/admin/send/record', { method: 'POST', body: { email: 'a@example.com', via: 'outbox' } })).status, 422);
  assert.equal((await (await call(prod.as(ADMIN), '/api/me')).json()).staging, false);

  const st = setup({ STAGING: '1' });
  assert.equal((await (await call(st.as(ADMIN), '/api/me')).json()).staging, true);
  const r = await call(st.as(ADMIN), '/api/admin/send/outbox', { method: 'POST', body: { to: 'A@example.com', subject: 'Happy holidays from Yondr', firstLine: 'Dear Avery,', account: 'x@overyondr.com' } });
  assert.equal(r.status, 200);
  assert.match((await r.json()).id, /^outbox-\d+$/);
  assert.equal((await call(st.as(ADMIN), '/api/admin/send/outbox', { method: 'POST', body: { to: 'bad' } })).status, 400, 'a refused address fails like Gmail');
  const box = await (await call(st.as(ADMIN), '/api/admin/send/outbox')).json();
  assert.deepEqual(box.items.map((i) => [i.to_email, i.first_line]), [['a@example.com', 'Dear Avery,']]);
  assert.equal((await call(st.as(STAFF), '/api/admin/send/outbox')).status, 403);
  assert.equal((await call(st.as(ADMIN), '/api/admin/send/record', { method: 'POST', body: { email: 'a@example.com', via: 'outbox' } })).status, 200);
});

test('/admin/send: signed-in page with the Gmail CSP; signed-out goes to the sign-in and comes back', async () => {
  const { as } = setup();
  const res = await call(as(ADMIN), '/admin/send');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Send the card to a list/);
  // The policy as directives → sources, compared as exact tokens.
  const directives = (h) => Object.fromEntries(h.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  const csp = res.headers.get('content-security-policy');
  const d = directives(csp);
  const has = (list, source) => list.some((x) => x === source);
  assert.ok(has(d['connect-src'], 'https://gmail.googleapis.com'), csp);
  assert.ok(has(d['script-src'], 'https://accounts.google.com/gsi/client'), csp);
  const admin = directives((await call(as(ADMIN), '/admin')).headers.get('content-security-policy'));
  assert.ok(!has(admin['connect-src'], 'https://gmail.googleapis.com'), 'other pages keep the strict policy');
  assert.deepEqual(d, directives(withGmailCsp(Object.entries(admin).map(([k, v]) => [k, ...v].join(' ')).join('; '))));
  const out = { YONDR_AUTH_PUBLIC_JWK: JSON.stringify(JWK), ALLOWED_EMAIL_DOMAINS: 'overyondr.com', DB: fakeD1() };
  const r = await call(out, '/admin/send');
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), 'https://cards.overyondrdev.com/auth?next=%2Fadmin%2Fsend');
});

test('a CSV without a header keeps the names next to the addresses', () => {
  const r = parseList('Jane Doe,jane@example.com\nBob Roe,bob@example.com');
  assert.deepEqual(r.recipients.map((x) => [x.email, x.first]), [['jane@example.com', 'Jane'], ['bob@example.com', 'Bob']]);
  assert.deepEqual(parseList('one@example.com\ntwo@example.com').recipients.map((x) => x.email), ['one@example.com', 'two@example.com']);
});

// ------------------------------------------------------------------ school or company, merge fields
test('school, district, university, venue… columns are the "School or company"', () => {
  for (const h of ['School', 'School name', 'District', 'School District', 'Institution', 'University', 'College', 'Venue', 'Organisation', 'Account', 'Academy', 'Name of school'])
    assert.equal(mapColumns(['Full name', 'Email', h]).company, 2, h);
  assert.deepEqual(mapColumns(['Name of school', 'Contact name', 'Email']), { email: 2, name: 1, company: 0 });
  const r = parseList('Name,School District,Email\nMaria Lopez,Springfield Unified,maria@example.com');
  assert.deepEqual(r.columns, ['Email', 'Name', 'School or company']);
  assert.equal(r.recipients[0].company, 'Springfield Unified');
});

const AVERY = { email: 'avery@example.com', name: 'Avery Example', first: 'Avery', company: 'Northwind Schools' };
const NOBODY = { email: 'x@example.com', name: '', first: '', company: '' };

test('merge fields: first name, full name, school or company', () => {
  assert.equal(merge('Happy holidays, {first name}, from Yondr to {school or company}!', AVERY), 'Happy holidays, Avery, from Yondr to Northwind Schools!');
  assert.equal(merge('{full name} · { School or Company }', AVERY), 'Avery Example · Northwind Schools');
  assert.equal(merge(listMessage(), AVERY).split('.')[0], 'As the year comes to a close, we wanted to send you something a little different: a digital holiday card from all of us at Yondr to you and the team at Northwind Schools');
  assert.ok(usesOrg('', listMessage()));
  assert.ok(!usesOrg('Hello {first name}'));
});

test('fallbacks read naturally: never a blank or a "{…}"', () => {
  const noOrg = { ...AVERY, company: '' };
  assert.match(merge(listMessage(), noOrg), /from all of us at Yondr to you and your team\. Open it/);
  assert.equal(merge('Greetings to everyone at {school or company}.', noOrg), 'Greetings to your team.');
  assert.equal(merge('Our friends at {school or company} made our year.', noOrg), 'Our friends made our year.');
  assert.equal(merge('Thank you, {school or company}!', noOrg), `Thank you, ${ORG_FALLBACK}!`);
  assert.equal(merge('Dear {first name},', NOBODY), 'Hello,');
  assert.equal(merge('Happy holidays, {first name}!', NOBODY), 'Happy holidays!');
  assert.equal(merge('{first name}, thank you.\nHi {first name}!', NOBODY), 'Thank you.\nHi!');
  assert.equal(merge('Season’s greetings, {full name}', NOBODY), 'Season’s greetings');
  assert.equal(merge('For {full name}', { first: 'Ana' }), 'For Ana', 'full name falls back to the first name');
  for (const r of [AVERY, noOrg, NOBODY]) assert.ok(!/[{}]/.test(merge(listMessage() + ' {first name} {full name} {school or company}', r)));
  assert.equal(withoutOrg([AVERY, noOrg, NOBODY]), 2);
});

test('list values can’t inject HTML or merge fields', () => {
  const evil = { email: 'e@example.com', name: 'Eve <script>alert(1)</script>', first: '<img src=x onerror=alert(1)>', company: '{first name} & "Co" <b>' };
  const text = merge('Dear {first name} at {school or company}', evil);
  assert.ok(!text.includes('{first name}') || text.indexOf('{') === -1, 'a value is never expanded again');
  assert.ok(!/[{}]/.test(text));
  const e = buildEmail({ greeting: evil.first, hello: 'Hello', message: merge(listMessage(), evil), signoff: merge('From {full name}', evil), cardUrl: personalUrl('https://cards.overyondrdev.com/holiday', 'the team', evil.first) });
  assert.ok(!/<script|<img src=x|<b>/i.test(e.html), e.html);
  assert.ok(e.html.includes('&lt;script&gt;') && e.html.includes('&amp; &quot;Co&quot; &lt;b&gt;'));
  assert.ok(buildEmail({ greeting: '', hello: 'Hello', message: 'Hi' }).html.includes('>Hello,</p>'));
});

test('the card link says "For <first name>" (?to=, length-limited, no markup) next to ?from=', () => {
  assert.equal(personalUrl('https://cards.overyondrdev.com/holiday', 'the team', 'Avery'), 'https://cards.overyondrdev.com/holiday?from=the%20team&to=Avery');
  assert.equal(personalUrl('https://cards.overyondrdev.com/holiday', '', ''), 'https://cards.overyondrdev.com/holiday');
  const u = new URL(personalUrl('https://cards.overyondrdev.com/holiday', 'the team', '<b>' + 'x'.repeat(80)));
  assert.equal(u.searchParams.get('to'), 'b' + 'x'.repeat(39));
});

test('insert buttons put the field at the cursor with spaces around it', () => {
  assert.deepEqual(insertAt('Hello', 5, 5, '{first name}'), { value: 'Hello {first name}', caret: 18 });
  assert.deepEqual(insertAt('Dear ,', 5, 5, '{first name}'), { value: 'Dear {first name},', caret: 17 });
  assert.equal(insertAt('to the team', 3, 11, '{school or company}').value, 'to {school or company}');
});

test('send list: the person can say which column is which', () => {
  // Headers we can't match: "Contact" is a name, "Site" is the school, "Notes" isn't either.
  const rows = [['Site', 'Contact', 'Addr', 'Notes'], ['Lincoln High', 'Maria Lopez', 'maria@example.com', 'VIP'], ['', 'Ana Ruiz', 'ana@example.com', '']];
  const auto = rowsToRecipients(rows);
  assert.equal(auto.sheet.header, true); // no "email" header, but a first row without addresses
  assert.equal(auto.invalid.length, 0);
  const choices = columnChoices(auto.sheet);
  assert.equal(choices.length, 4);
  assert.equal(choices[2].example, 'maria@example.com');
  assert.equal(choices[2].label, 'Addr (column C)');
  const chosen = rowsToRecipients(rows, { email: 2, name: 1, company: 0 });
  assert.deepEqual(chosen.recipients[0], { email: 'maria@example.com', name: 'Maria Lopez', first: 'Maria', company: 'Lincoln High' });
  assert.equal(chosen.recipients[1].company, '');
  assert.deepEqual(chosen.columns, ['Email', 'Name', 'School or company']);
  // With a header row the labels name the column; without an email column nobody is ready.
  const h = rowsToRecipients([['Email', 'Org'], ['a@example.com', 'Tailspin']]);
  assert.equal(columnChoices(h.sheet)[1].label, 'Org (column B)');
  assert.equal(rowsToRecipients(rows, { name: 1 }).recipients.length, 0);
  // Junk in a chosen map is ignored.
  assert.deepEqual(rowsToRecipients(rows, { email: 2, name: -1, company: 'x', bogus: 3 }).columns, ['Email']);
});

test('sending from the signed-in address: Resend, From and Reply-To the sender, built by the server, recorded, never twice', async () => {
  const { DB, as } = setup({ RESEND_API_KEY: 're_test', SEND_FROM_DOMAIN: 'overyondr.com' });
  const realFetch = globalThis.fetch;
  const sentMail = [];
  globalThis.fetch = async (url, init) => {
    if (String(url) === 'https://api.resend.com/emails') { sentMail.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: 'em_' + sentMail.length }), { status: 200 }); }
    return realFetch(url, init);
  };
  try {
    const me = await (await call(as(ADMIN), '/api/me')).json();
    assert.deepEqual(me.sender, { mode: 'resend', from: ADMIN });
    const body = { to: 'avery@northwind.example', name: 'Avery Quinn', first: 'Avery', company: 'Northwind', list: 'Partners',
      subject: 'Happy holidays, {first name}', message: 'To you and the team at {school or company}.', signoff: 'Warm wishes' };
    // A test goes to the sender, whatever `to` says, and isn't recorded.
    let r = await call(as(ADMIN), '/api/admin/send/email', { method: 'POST', body: { ...body, test: true } });
    assert.equal(r.status, 200);
    assert.deepEqual(sentMail[0].to, [`Avery Quinn <${ADMIN}>`]);
    r = await call(as(ADMIN), '/api/admin/send/email', { method: 'POST', body });
    assert.equal(r.status, 200);
    const m = sentMail[1];
    assert.equal(m.from, `Yondr <${ADMIN}>`);
    assert.equal(m.reply_to, ADMIN);
    assert.deepEqual(m.to, ['Avery Quinn <avery@northwind.example>']);
    assert.equal(m.subject, 'Happy holidays, Avery');
    assert.match(m.html, /Dear Avery,/);
    assert.match(m.html, /the team at Northwind\./);
    assert.match(m.html, /to=Avery/);
    const rows = DB.raw.prepare('SELECT email, list_name, account, via FROM card_sends').all();
    assert.deepEqual(rows.map((x) => ({ ...x })), [{ email: 'avery@northwind.example', list_name: 'Partners', account: ADMIN, via: 'resend' }]);
    // Never twice; never to the do-not-email list.
    assert.equal((await call(as(ADMIN), '/api/admin/send/email', { method: 'POST', body })).status, 409);
    await call(as(ADMIN), '/api/admin/do-not-email', { method: 'POST', body: { emails: 'kim@woodgrove.example' } });
    assert.equal((await call(as(ADMIN), '/api/admin/send/email', { method: 'POST', body: { ...body, to: 'kim@woodgrove.example' } })).status, 409);
    assert.equal(sentMail.length, 2);
    // Staff can't send; an address off the verified domain can't send.
    assert.equal((await call(as(STAFF), '/api/admin/send/email', { method: 'POST', body })).status, 403);
  } finally { globalThis.fetch = realFetch; }
});

test('without Resend set up, or off the verified domain, there is no server sender (the page falls back to Gmail)', async () => {
  const { as } = setup();
  assert.equal((await (await call(as(ADMIN), '/api/me')).json()).sender, null);
  assert.equal((await call(as(ADMIN), '/api/admin/send/email', { method: 'POST', body: { to: 'a@example.com' } })).status, 403);
  const { as: as2 } = setup({ RESEND_API_KEY: 're_test', SEND_FROM_DOMAIN: 'example.org' });
  assert.equal((await (await call(as2(ADMIN), '/api/me')).json()).sender, null);
});
