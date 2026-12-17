// Sending the card to a list (/admin/send): the send runner and its limits. Plain functions, no DOM; the network is
// passed in (`send`, `record`, `fetchImpl`), so the tests (test/send.test.mjs) run it with fakes and a fake clock.
//   - planRun: how many go in this run (per-run cap, and what is left of the mailbox's daily allowance)
//   - runSends: one message at a time, about one a second, retries with backoff, Stop, stops cleanly on an expired
//     Google sign-in, a missing permission or Gmail's daily limit; records each message right after it is sent
//   - gmailTransport: a message (send) or a draft through the Gmail API with the person's own short-lived token
// The token never leaves the browser. What the server records is only email + time + list name (src/send.js).
import { GMAIL_API, GMAIL_SCOPE, base64url } from './gmail.js';

export const SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
/** Both scopes the list page asks for: send (Send now) and compose (Create drafts, and the account's address). */
export const LIST_SCOPES = [SEND_SCOPE, GMAIL_SCOPE];
/** Milliseconds between two messages: about one a second, well under Gmail's per-second limits. */
export const SEND_GAP_MS = 1000;
/** At most this many messages per run; "Send" again carries on with the rest. */
export const RUN_CAP = 500;
/** At most this many from one mailbox in 24 hours (Google Workspace allows about 2,000; this leaves room for its own mail). */
export const DAILY_CAP = 1500;
/** Waits before each retry after a rate limit or a server error (milliseconds). */
export const BACKOFF_MS = [2000, 4000, 8000, 16000];

/**
 * How much of `ready` goes now. { now, later, limit, reason }: reason is '' (all of it), 'run' (the per-run cap) or
 * 'daily' (the mailbox's 24-hour allowance is the limit; 0 left means nothing can go today).
 */
export function planRun(ready, { runCap = RUN_CAP, dailyCap = DAILY_CAP, sentToday = 0 } = {}) {
  const left = Math.max(0, dailyCap - (Number(sentToday) || 0));
  const limit = Math.min(runCap, left);
  const now = ready.slice(0, limit);
  const reason = ready.length <= limit ? '' : left < runCap ? 'daily' : 'run';
  return { now, later: ready.slice(limit), limit, reason };
}

/** "about 4 minutes" / "under a minute" for this many messages at `gapMs` apart. */
export function eta(count, gapMs = SEND_GAP_MS) {
  const s = Math.ceil((count * (gapMs + 300)) / 1000); // + the request itself
  if (s < 60) return 'under a minute';
  const m = Math.round(s / 60);
  return m === 1 ? 'about a minute' : `about ${m} minutes`;
}

/** A short fingerprint of what the email says, so a test can be marked out of date when the message changes. */
export const contentKey = ({ subject = '', message = '', signoff = '' } = {}) => JSON.stringify([String(subject).trim(), String(message).trim(), String(signoff).trim()]);

const RETRY = new Set([429, 500, 502, 503, 504]);
const QUOTA = /daily|quota|sending limit|limit exceeded for sending/i;
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function errorOf(res) {
  try {
    const j = await res.json();
    const e = j && j.error;
    const reason = String((e && e.errors && e.errors[0] && e.errors[0].reason) || (e && e.status) || '');
    return { message: String((e && e.message) || res.status), reason };
  } catch { return { message: String(res.status), reason: '' }; }
}

/**
 * Send `jobs` ([{ key, ... }]) one at a time with `send(job)` → a fetch Response (or a throw for a network error).
 * After each success `record(job, result)` is awaited; if recording fails the message still counts as sent and its key
 * is listed in `unrecorded`. Waits `gapMs` between messages. Rate limits (429, rate-limit 403s) and 5xx are retried
 * with BACKOFF_MS; a network error too. Stops the whole run on: Stop (`shouldStop()`, checked before each message) →
 * 'user'; 401 → 'auth'; Gmail's daily sending limit → 'quota'; any other 403 → 'permission'. Other errors (e.g. 400 for
 * an address Gmail refuses) fail that message only. Resolves to
 * { sent: [{ key, id }], failed: [{ key, error }], notAttempted: [key], unrecorded: [key], stopped }.
 */
export async function runSends({ jobs = [], send, record = async () => {}, gapMs = SEND_GAP_MS, sleep = defaultSleep, backoff = BACKOFF_MS,
  onProgress = () => {}, shouldStop = () => false } = {}) {
  const sent = [];
  const failed = [];
  const unrecorded = [];
  let stopped = '';
  let i = 0;
  for (; i < jobs.length; i++) {
    if (shouldStop()) { stopped = 'user'; break; }
    if (i > 0 && gapMs) await sleep(gapMs);
    if (shouldStop()) { stopped = 'user'; break; }
    const job = jobs[i];
    let done = false;
    for (let attempt = 0; !done && !stopped; attempt++) {
      const canRetry = attempt < backoff.length;
      let res;
      try { res = await send(job); } catch {
        if (canRetry) { await sleep(backoff[attempt]); continue; }
        failed.push({ key: job.key, error: 'Network problem' });
        break;
      }
      if (res.ok) {
        const d = await res.json().catch(() => ({}));
        const result = { key: job.key, id: String((d && (d.id || (d.message && d.message.id))) || '') };
        sent.push(result);
        try { await record(job, result); } catch { unrecorded.push(job.key); }
        done = true;
        break;
      }
      if (res.status === 401) { stopped = 'auth'; break; }
      const { message, reason } = await errorOf(res);
      if ((res.status === 403 || res.status === 429) && QUOTA.test(`${reason} ${message}`) && !/rate/i.test(reason)) { stopped = 'quota'; break; }
      const limited = RETRY.has(res.status) || (res.status === 403 && /rate|limit/i.test(reason));
      if (res.status === 403 && !limited) { stopped = 'permission'; break; }
      if (limited && canRetry) { await sleep(backoff[attempt]); continue; }
      failed.push({ key: job.key, error: message });
      break;
    }
    if (stopped) break;
    onProgress({ done: i + 1, total: jobs.length, sent: sent.length, failed: failed.length });
  }
  return { sent, failed, notAttempted: jobs.slice(i).map((j) => j.key), unrecorded, stopped };
}

/** `send(job)` for runSends through the Gmail API: kind 'send' → users/me/messages/send, 'draft' → users/me/drafts. */
export function gmailTransport(token, kind = 'send', fetchImpl = fetch) {
  return (job) => {
    const raw = base64url(typeof job.raw === 'function' ? job.raw() : job.raw);
    return fetchImpl(kind === 'draft' ? `${GMAIL_API}/drafts` : `${GMAIL_API}/messages/send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(kind === 'draft' ? { message: { raw } } : { raw }),
    });
  };
}
