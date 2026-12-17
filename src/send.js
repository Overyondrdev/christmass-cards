// "Send the card to a list" (/admin/send, public/send.js): the server's small part. Admins only (the caller in api.js
// checks the role first). The emails themselves go from the browser straight to Gmail with the admin's own
// short-lived Google token; this server never sees a token or a message. It keeps:
//   - card_sends: who was sent the card (email, time, list name, who ran it, which mailbox), so a re-run or a stopped
//     run carries on without sending anyone the card twice, and the mailbox's daily limit can be respected;
//   - do_not_email: addresses that asked not to get it (removing one only sets removed_at).
// Staging (STAGING = "1") never sends email: the page posts each message to POST /api/admin/send/outbox instead, a
// staging-only table shown at /__staging/outbox. In production that path is a 404.
//
//   POST   /api/admin/send/check     { emails, account? } → { sent, blocked, sentToday, runCap, dailyCap }
//   POST   /api/admin/send/record    { email, list, account, via } → { ok }   (after each message Gmail accepted)
//   GET    /api/admin/send/summary   → { total, lists }
//   GET    /api/admin/do-not-email   → { items }
//   POST   /api/admin/do-not-email   { emails } (array or pasted text) → { added, invalid }
//   DELETE /api/admin/do-not-email   { email } → { ok }
//   GET|POST /api/admin/send/outbox  staging only (the simulator)
import { isEmail, parseRecipients } from '../public/gmail.js';
import { RUN_CAP, DAILY_CAP } from '../public/send-run.js';
import { isStaging, stagingTables } from './staging.js';

const now = () => new Date().toISOString();
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const err = (status, message) => json({ error: message }, status);
const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const lower = (e) => String(e ?? '').trim().toLowerCase();
/** At most this many addresses in one check (a run is at most RUN_CAP; a list can be bigger). */
export const CHECK_MAX = 5000;
const CHUNK = 90; // D1 allows 100 bound parameters per statement

async function inChunks(db, sql, emails, extra = []) {
  const found = new Set();
  for (let i = 0; i < emails.length; i += CHUNK) {
    const part = emails.slice(i, i + CHUNK);
    const { results } = await db.prepare(sql.replace('$IN', part.map(() => '?').join(','))).bind(...part, ...extra).all();
    for (const r of results) found.add(r.email);
  }
  return found;
}

/** Messages sent from this mailbox in the last 24 hours. */
async function sentToday(db, account) {
  if (!isEmail(account)) return 0;
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const r = await db.prepare('SELECT COUNT(*) AS n FROM card_sends WHERE account = ? AND sent_at > ?').bind(lower(account), since).first();
  return Number((r && r.n) || 0);
}

async function check(request, env) {
  const b = await request.json().catch(() => ({}));
  const emails = [...new Set((Array.isArray(b.emails) ? b.emails : []).map(lower).filter(isEmail))].slice(0, CHECK_MAX);
  const [sent, blocked, today] = await Promise.all([
    inChunks(env.DB, 'SELECT DISTINCT email FROM card_sends WHERE email IN ($IN)', emails),
    inChunks(env.DB, 'SELECT email FROM do_not_email WHERE email IN ($IN) AND removed_at IS NULL', emails),
    sentToday(env.DB, b.account),
  ]);
  return json({ sent: [...sent], blocked: [...blocked], sentToday: today, runCap: RUN_CAP, dailyCap: DAILY_CAP });
}

async function record(request, env, user) {
  const b = await request.json().catch(() => ({}));
  const email = lower(b.email);
  if (!isEmail(email)) return err(422, 'Not a valid email address.');
  const via = b.via === 'outbox' ? 'outbox' : 'gmail';
  if (via === 'outbox' && !isStaging(env)) return err(422, 'The Outbox exists on staging only.');
  const account = isEmail(lower(b.account)) ? lower(b.account) : null;
  await env.DB.prepare('INSERT INTO card_sends (email, sent_at, list_name, sent_by, account, via) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(email, now(), clip(b.list, 120) || null, user.email, account, via).run();
  return json({ ok: true });
}

async function summary(env) {
  const [tot, lists] = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(DISTINCT email) AS people, COUNT(*) AS messages FROM card_sends'),
    env.DB.prepare(`SELECT COALESCE(list_name, '') AS list_name, COUNT(*) AS messages, MAX(sent_at) AS last_at FROM card_sends
      GROUP BY 1 ORDER BY last_at DESC LIMIT 20`),
  ]);
  return json({ total: tot.results[0] || { people: 0, messages: 0 }, lists: lists.results });
}

async function doNotEmail(request, env, user, m) {
  const db = env.DB;
  if (m === 'GET') {
    const { results } = await db.prepare('SELECT email, added_by, added_at FROM do_not_email WHERE removed_at IS NULL ORDER BY added_at DESC, email LIMIT 5000').all();
    return json({ items: results });
  }
  const b = await request.json().catch(() => ({}));
  if (m === 'POST') {
    const text = Array.isArray(b.emails) ? b.emails.join('\n') : String(b.emails ?? '');
    const p = parseRecipients(text.slice(0, 200_000));
    const emails = p.recipients.map((r) => r.email).slice(0, CHECK_MAX);
    const ts = now();
    if (emails.length) {
      await db.batch(emails.map((e) => db.prepare(`INSERT INTO do_not_email (email, added_by, added_at) VALUES (?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET added_by = excluded.added_by, added_at = excluded.added_at, removed_at = NULL, removed_by = NULL
        WHERE do_not_email.removed_at IS NOT NULL`).bind(e, user.email, ts)));
    }
    return json({ added: emails.length, invalid: p.invalid });
  }
  if (m === 'DELETE') {
    const email = lower(b.email);
    if (!isEmail(email)) return err(422, 'Not a valid email address.');
    await db.prepare('UPDATE do_not_email SET removed_at = ?, removed_by = ? WHERE email = ? AND removed_at IS NULL').bind(now(), user.email, email).run();
    return json({ ok: true });
  }
  return err(404, 'Not found');
}

// The staging simulator: what would have been sent, kept in a staging-only table (fictional people only).
async function outbox(request, env, user, m) {
  if (!isStaging(env)) return err(404, 'Not found');
  await stagingTables(env);
  if (m === 'GET') {
    const { results } = await env.DB.prepare('SELECT id, created_at, sent_by, account, to_email, subject, first_line FROM staging_outbox ORDER BY id DESC LIMIT 500').all();
    return json({ items: results });
  }
  if (m !== 'POST') return err(404, 'Not found');
  const b = await request.json().catch(() => ({}));
  const to = lower(b.to);
  if (!isEmail(to)) return json({ error: { message: 'Invalid To header', errors: [{ reason: 'invalidArgument' }] } }, 400);
  const r = await env.DB.prepare('INSERT INTO staging_outbox (created_at, sent_by, account, to_email, subject, first_line) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
    .bind(now(), user.email, clip(b.account, 254), to, clip(b.subject, 200), clip(b.firstLine, 200)).first();
  return json({ id: 'outbox-' + r.id });
}

/** Every /api/admin/send/* and /api/admin/do-not-email call (the caller has checked that the person is an admin). */
export async function handleSend(request, env, user, m, parts) {
  if (parts[1] === 'do-not-email' && !parts[2]) return doNotEmail(request, env, user, m);
  if (parts[1] !== 'send') return err(404, 'Not found');
  if (parts[2] === 'check' && m === 'POST') return check(request, env);
  if (parts[2] === 'record' && m === 'POST') return record(request, env, user);
  if (parts[2] === 'summary' && m === 'GET') return summary(env);
  if (parts[2] === 'outbox') return outbox(request, env, user, m);
  return err(404, 'Not found');
}
