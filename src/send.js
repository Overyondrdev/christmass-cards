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
//   POST   /api/admin/send/email    { to, name, first, company, subject, message, signoff, list, test } → { id }
//
// Sending from the signed-in address (owner, 17 Dec 2026): when RESEND_API_KEY and SEND_FROM_DOMAIN are set, the
// server sends each list email itself through Resend, From and Reply-To the signed-in person's own address (e.g. the
// general Yondr mailbox Kaley signs in with), so nobody needs Google's Gmail permission. Only an address on
// SEND_FROM_DOMAIN can send (the domain is verified in Resend). The server builds the email from the fields with the
// same code as the preview (holiday-email.js, merge.js), so the page can't send arbitrary HTML. Staging writes to the
// Outbox instead and never calls Resend.
import { isEmail, parseRecipients } from '../public/gmail.js';
import { RUN_CAP, DAILY_CAP } from '../public/send-run.js';
import { isStaging, stagingTables } from './staging.js';
import { buildEmail, personalUrl, SUBJECT, MAX, OPT_OUT_LINE } from '../public/holiday-email.js';
import { merge } from '../public/merge.js';
import { cardLinks } from './holiday.js';

/** The card says "For <first name> · From the team at Yondr" (as the page's preview). */
export const CARD_FROM = 'the team';
export const RESEND_API = 'https://api.resend.com/emails';

/**
 * Who list emails come from for this person: { mode: 'resend', from } when the server sends (Resend set up, or staging),
 * else null (the page falls back to Gmail in the browser). Only an address on SEND_FROM_DOMAIN.
 */
export function senderFor(env, user) {
  const email = lower(user && user.email);
  if (!isEmail(email)) return null;
  if (isStaging(env)) return { mode: 'resend', from: email, outbox: true };
  const domain = lower(env.SEND_FROM_DOMAIN);
  if (!env.RESEND_API_KEY || !domain || !email.endsWith('@' + domain)) return null;
  return { mode: 'resend', from: email };
}

/** One person's email, exactly as the page previews it: merge fields, "Dear <first name>," or "Hello,", the card link. */
export function listEmail(env, f, p) {
  const card = cardLinks(env);
  const e = buildEmail({ greeting: p.first || '', hello: 'Hello', message: merge(f.message, p), signoff: merge(f.signoff, p),
    cardUrl: personalUrl(card.url, CARD_FROM, p.first || ''), gifUrl: card.gif, footer: OPT_OUT_LINE });
  return { subject: merge(f.subject, p).slice(0, MAX.subject) || SUBJECT, html: e.html, text: e.text };
}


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

// One list email, sent by the server (see the top of this file). A test goes to the sender's own address and is not
// recorded; a real one is refused for someone on the do-not-email list or already sent the card, and recorded after
// Resend accepts it. The answers runSends (public/send-run.js) understands: 200 { id }, 401 signed out, 403 not allowed,
// 429 slow down (retried), 4xx this address only.
async function sendEmail(request, env, user) {
  const sender = senderFor(env, user);
  if (!sender) return err(403, 'Sending from your address isn’t set up. Ask the owner.');
  const b = await request.json().catch(() => ({}));
  const test = b.test === true;
  const to = test ? sender.from : lower(b.to);
  if (!isEmail(to)) return json({ error: { message: 'Not a valid email address.' } }, 422);
  const p = { email: to, name: clip(b.name, 120), first: clip(b.first, 60), company: clip(b.company, 120) };
  const f = { subject: String(b.subject ?? '').slice(0, MAX.subject), message: String(b.message ?? '').slice(0, MAX.message), signoff: String(b.signoff ?? '').slice(0, MAX.signoff) };
  if (!test) {
    const blocked = await env.DB.prepare('SELECT 1 FROM do_not_email WHERE email = ? AND removed_at IS NULL').bind(to).first();
    if (blocked) return json({ error: { message: 'On the do-not-email list.' } }, 409);
    const sent = await env.DB.prepare('SELECT 1 FROM card_sends WHERE email = ? LIMIT 1').bind(to).first();
    if (sent) return json({ error: { message: 'Already sent the card.' } }, 409);
    if ((await sentToday(env.DB, sender.from)) >= DAILY_CAP) return json({ error: { message: 'Daily sending limit reached', status: 'quota' } }, 429);
  }
  const mail = listEmail(env, f, p);
  let id;
  if (sender.outbox) {
    await stagingTables(env);
    const r = await env.DB.prepare('INSERT INTO staging_outbox (created_at, sent_by, account, to_email, subject, first_line) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .bind(now(), user.email, sender.from, to, clip(mail.subject, 200), clip(mail.text.split('\n\n').slice(0, 2).join(' '), 200)).first();
    id = 'outbox-' + r.id;
  } else {
    const name = clip(env.SEND_FROM_NAME || 'Yondr', 60).replace(/[<>"]/g, '');
    const res = await fetch(RESEND_API, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: `${name} <${sender.from}>`, to: [p.name ? `${p.name.replace(/[<>"]/g, '')} <${to}>` : to], reply_to: sender.from,
        subject: mail.subject, html: mail.html, text: mail.text }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = String((d && (d.message || d.error)) || res.status).slice(0, 300);
      console.error('resend refused', res.status, message);
      // A refused key or unverified domain is the setup, not the person: stop the run (403); rate limits are retried.
      if (res.status === 401 || res.status === 403) return json({ error: { message: `The email service refused: ${message}` } }, 403);
      if (res.status === 429) return json({ error: { message: 'rate limited', errors: [{ reason: 'rateLimitExceeded' }] } }, 429);
      if (res.status >= 500) return json({ error: { message } }, 502);
      return json({ error: { message } }, 422);
    }
    id = String(d.id || '');
  }
  if (!test) {
    await env.DB.prepare('INSERT INTO card_sends (email, sent_at, list_name, sent_by, account, via) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(to, now(), clip(b.list, 120) || null, user.email, sender.from, sender.outbox ? 'outbox' : 'resend').run();
  }
  return json({ id });
}

/** Every /api/admin/send/* and /api/admin/do-not-email call (the caller has checked that the person is an admin). */
export async function handleSend(request, env, user, m, parts) {
  if (parts[1] === 'do-not-email' && !parts[2]) return doNotEmail(request, env, user, m);
  if (parts[1] !== 'send') return err(404, 'Not found');
  if (parts[2] === 'check' && m === 'POST') return check(request, env);
  if (parts[2] === 'record' && m === 'POST') return record(request, env, user);
  if (parts[2] === 'summary' && m === 'GET') return summary(env);
  if (parts[2] === 'outbox') return outbox(request, env, user, m);
  if (parts[2] === 'email' && m === 'POST') return sendEmail(request, env, user);
  return err(404, 'Not found');
}
