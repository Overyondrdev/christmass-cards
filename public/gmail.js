// Gmail helpers for sending the digital holiday card: plain functions, no DOM, no network of their own (the draft
// runner is given `fetch`). Used by the closed page (closed.js) and the tests (test/gmail.test.mjs).
//   - parseRecipients: pasted addresses ("a@x.com, Name <b@y.com>; …") → validated, de-duplicated recipients
//   - composeUrl: a Gmail "new message" link with the address, subject and plain-text message filled in
//   - buildMime: the MIME message for a Gmail draft (text/plain + the card's HTML, UTF-8, base64)
//   - createDrafts: creates drafts one by one through the Gmail API (gentle rate, retries, stops on expired sign-in)
// Nothing here stores anything or talks to this app's server: the drafts go straight into the person's own Gmail.

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';
export const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
/** At most this many drafts per run ("Create N drafts"); run again for the rest. */
export const DRAFT_CAP = 200;
/** Milliseconds between two draft requests (about 2 a second). */
export const DRAFT_GAP_MS = 500;
/** "One draft, everyone in BCC": at most this many addresses per draft (bigger groups get several drafts). */
export const BCC_CHUNK = 100;
/** Gmail compose links longer than this are shortened (Google's servers refuse very long addresses). */
export const COMPOSE_MAX = 7000;
const COMPOSE_BASE = 'https://mail.google.com/mail/?view=cm&fs=1';

// ------------------------------------------------------------------ addresses
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
/** A plain, deliverable-looking address: local@domain.tld (no spaces, quotes, comments or IP literals). */
export function isEmail(value) {
  const s = String(value ?? '');
  if (s.length > 254 || /\s/.test(s)) return false;
  const at = s.lastIndexOf('@');
  if (at < 1 || at !== s.indexOf('@')) return false;
  const local = s.slice(0, at);
  const labels = s.slice(at + 1).split('.');
  if (local.length > 64 || !/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local) || /^\.|\.$|\.\./.test(local)) return false;
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return false;
  return /^(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/.test(labels[labels.length - 1]);
}

const tidyName = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/^\s*["']+|["']+\s*$/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);

// Split on new lines, commas and semicolons, but not inside "quoted names" or <angle brackets>.
function tokens(text) {
  const out = [];
  let cur = '';
  let quote = false;
  let angle = false;
  for (const ch of String(text ?? '')) {
    if (ch === '"') quote = !quote;
    else if (ch === '<' && !quote) angle = true;
    else if (ch === '>' && !quote) angle = false;
    if (!quote && !angle && /[\n\r,;]/.test(ch)) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((t) => t.trim()).filter(Boolean);
}

/** One pasted entry → { email, name } or null: "a@x.com", "Name <a@x.com>", "\"Doe, Jane\" <a@x.com>", "Jane Doe\ta@x.com". */
export function parseOne(entry) {
  const t = String(entry ?? '').trim();
  const angled = t.match(/^(.*?)<\s*(?:mailto:)?([^<>\s]+)\s*>\s*$/i);
  if (angled) return isEmail(angled[2]) ? { email: angled[2].toLowerCase(), name: tidyName(angled[1]) } : null;
  const parts = t.split(/\s+/).map((p) => p.replace(/^mailto:/i, '').replace(/^[(<"']+|[)>"'.]+$/g, ''));
  const found = parts.filter(isEmail);
  if (found.length !== 1) return null;
  const email = found[0];
  const name = t.split(/\s+/).filter((p) => !p.toLowerCase().includes(email.toLowerCase())).join(' ');
  return { email: email.toLowerCase(), name: tidyName(name) };
}

/**
 * Pasted addresses (one per line, or separated by commas or semicolons; "Name <email>" allowed) →
 * { recipients: [{ email, name }], invalid: [what was typed], duplicates: number }. Emails are lower-cased; the
 * first time an address appears wins, and a later copy only fills in a missing name.
 */
export function parseRecipients(text) {
  const recipients = [];
  const invalid = [];
  const seen = new Map();
  let duplicates = 0;
  for (const t of tokens(text)) {
    const r = parseOne(t);
    if (!r) { invalid.push(t.slice(0, 200)); continue; }
    const prev = seen.get(r.email);
    if (prev) { duplicates += 1; if (!prev.name && r.name) prev.name = r.name; continue; }
    seen.set(r.email, r);
    recipients.push(r);
  }
  return { recipients, invalid, duplicates };
}

/** Merge recipient lists (e.g. ticked clients + pasted addresses), dropping repeated addresses. */
export function mergeRecipients(...lists) {
  const seen = new Map();
  let duplicates = 0;
  for (const r of lists.flat()) {
    if (!r || !isEmail(r.email)) continue;
    const email = r.email.toLowerCase();
    const prev = seen.get(email);
    if (prev) { duplicates += 1; if (!prev.name && r.name) prev.name = r.name; continue; }
    seen.set(email, { ...r, email, name: tidyName(r.name) });
  }
  return { recipients: [...seen.values()], duplicates };
}

const TITLES = /^(?:mr|mrs|ms|miss|mx|dr|prof|professor|sir|dame|rev|fr|sr|sra|srta|lic|ing|herr|frau|mme|mlle|m)\.?$/i;
/** "Dr. Maria Lopez" → "Maria"; "Lopez, Maria" → "Maria"; "" when there's no usable first name. */
export function firstName(name) {
  let n = tidyName(name);
  if (!n || n.includes('@')) return '';
  if (n.includes(',')) n = n.split(',').slice(1).join(' ').trim() || n.split(',')[0];
  const words = n.split(/\s+/).filter((w) => !TITLES.test(w));
  const w = (words[0] || '').replace(/[^\p{L}\p{M}'’-]/gu, '');
  return w.length > 1 ? w.slice(0, 60) : '';
}

// ------------------------------------------------------------------ the Gmail "new message" link
const enc = encodeURIComponent;
/**
 * A Gmail compose link: To, subject and plain-text body. `intro` (greeting and message) is shortened if the link
 * would be too long; `outro` (card link and sign-off) is always kept whole. Never cuts inside a character.
 */
export function composeUrl({ to = '', subject = '', intro = '', outro = '', max = COMPOSE_MAX } = {}) {
  const head = COMPOSE_BASE + (isEmail(to) ? '&to=' + enc(to) : '') + '&su=' + enc(String(subject).slice(0, 200));
  const join = (a) => [a, outro].filter(Boolean).join('\n\n');
  const url = (body) => head + '&body=' + enc(body);
  const full = url(join(intro));
  if (full.length <= max) return full;
  const chars = Array.from(String(intro));
  let lo = 0;
  let hi = chars.length;
  const fits = (n) => url(join(n ? chars.slice(0, n).join('').trimEnd() + '…' : '')).length <= max;
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (fits(mid)) lo = mid; else hi = mid - 1; }
  // Prefer to stop at a space a few characters back, so the cut doesn't fall mid-word.
  let n = lo;
  const space = chars.slice(0, n).lastIndexOf(' ');
  if (space > n - 40 && space > 0) n = space;
  const shortened = url(join(n ? chars.slice(0, n).join('').trimEnd() + '…' : ''));
  return shortened.length <= max ? shortened : url(join('')).slice(0, max).replace(/%[0-9A-F]?$/i, '');
}

// ------------------------------------------------------------------ MIME
const utf8 = (s) => new TextEncoder().encode(String(s));
function b64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
/** UTF-8 text → base64url (no padding), as the Gmail API's `raw` wants. */
export const base64url = (s) => b64(utf8(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** base64url → UTF-8 text (tests and debugging). */
export function fromBase64url(s) {
  const bin = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
const wrap76 = (s) => s.replace(/.{1,76}/g, '$&\r\n');
const oneLine = (s) => String(s ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim();

/** A header value: as is when plain ASCII, else RFC 2047 encoded words (UTF-8, base64, ≤ 75 characters each). */
export function encodeHeader(value) {
  const s = oneLine(value);
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const words = [];
  let cur = '';
  for (const ch of s) {
    if (utf8(cur + ch).length > 45) { words.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${b64(utf8(w))}?=`).join('\r\n ');
}

/** { name, email } → "Name <email>" for a header (name quoted or encoded as needed); null if the email is invalid. */
export function formatAddress({ name = '', email = '' } = {}) {
  if (!isEmail(email)) return null;
  const n = oneLine(name).slice(0, 120);
  if (!n) return email;
  if (/^[A-Za-z0-9 !#$%&'*+/=?^_`{|}~-]+$/.test(n)) return `${n} <${email}>`;
  if (/^[\x20-\x7e]*$/.test(n)) return `"${n.replace(/["\\]/g, '\\$&')}" <${email}>`;
  return `${encodeHeader(n)} <${email}>`;
}

/**
 * The draft as a MIME message (CRLF lines, ASCII only): multipart/alternative with the plain text first and the
 * card's HTML second, both UTF-8 in base64. `to` and `bcc` are [{ name, email }]; invalid addresses are left out.
 */
export function buildMime({ to = [], bcc = [], subject = '', text = '', html = '', boundary } = {}) {
  const b = boundary || 'yondr-card-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const list = (xs) => xs.map(formatAddress).filter(Boolean).join(', ');
  const doc = `<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`;
  const headers = ['MIME-Version: 1.0'];
  if (list(to)) headers.push('To: ' + list(to));
  if (list(bcc)) headers.push('Bcc: ' + list(bcc));
  headers.push('Subject: ' + encodeHeader(subject), `Content-Type: multipart/alternative; boundary="${b}"`);
  const part = (type, body) => [`--${b}`, `Content-Type: ${type}; charset="UTF-8"`, 'Content-Transfer-Encoding: base64', '', wrap76(b64(utf8(body)))].join('\r\n');
  return [...headers, '', part('text/plain', String(text).replace(/\r?\n/g, '\r\n')), part('text/html', doc), `--${b}--`, ''].join('\r\n');
}

// ------------------------------------------------------------------ drafts
/** A link that opens one draft in Gmail (in the right account when we know it), or the Drafts folder. */
export function draftLink(account, messageId) {
  const who = isEmail(account) ? `u/0/?authuser=${enc(account)}` : '';
  if (!/^[0-9a-f]{6,32}$/i.test(String(messageId || ''))) return `https://mail.google.com/mail/${who}#drafts`;
  return `https://mail.google.com/mail/${who}#drafts?compose=${messageId}`;
}

const RETRY = new Set([429, 500, 502, 503, 504]);
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function reasonOf(res) {
  try {
    const j = await res.json();
    const e = j && j.error;
    return { message: String((e && e.message) || res.status), reason: String((e && e.errors && e.errors[0] && e.errors[0].reason) || (e && e.status) || '') };
  } catch { return { message: String(res.status), reason: '' }; }
}

/**
 * Create Gmail drafts one at a time. `jobs`: [{ key, raw }] (raw = the MIME text, or a function returning it).
 * Gentle: `gapMs` between requests; 429/5xx and Gmail's rate-limit 403s are retried (1 s, 2 s, 4 s). A 401 (the
 * Google sign-in expired) or a 403 for missing permission stops the run: the rest are returned as `notAttempted`.
 * `shouldStop()` stops it between drafts (the Stop button). Resolves to
 * { created: [{ key, id, messageId }], failed: [{ key, error }], notAttempted: [key], stopped: '' | 'auth' | 'permission' | 'user' }.
 */
export async function createDrafts({ jobs = [], token, fetchImpl = fetch, gapMs = DRAFT_GAP_MS, sleep = defaultSleep, onProgress = () => {}, shouldStop = () => false } = {}) {
  const created = [];
  const failed = [];
  let stopped = '';
  let i = 0;
  for (; i < jobs.length; i++) {
    if (shouldStop()) { stopped = 'user'; break; }
    if (i > 0 && gapMs) await sleep(gapMs);
    const job = jobs[i];
    const raw = base64url(typeof job.raw === 'function' ? job.raw() : job.raw);
    let done = false;
    for (let attempt = 0; attempt < 4 && !done && !stopped; attempt++) {
      let res;
      try {
        res = await fetchImpl(`${GMAIL_API}/drafts`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ message: { raw } }),
        });
      } catch (e) {
        if (attempt < 3) { await sleep(1000 * 2 ** attempt); continue; }
        failed.push({ key: job.key, error: 'Network problem' });
        done = true;
        break;
      }
      if (res.ok) {
        const d = await res.json().catch(() => ({}));
        created.push({ key: job.key, id: d.id || '', messageId: (d.message && d.message.id) || '' });
        done = true;
      } else if (res.status === 401) {
        stopped = 'auth';
      } else {
        const { message, reason } = await reasonOf(res);
        const limited = RETRY.has(res.status) || (res.status === 403 && /rate|limit/i.test(reason));
        if (res.status === 403 && !limited) { stopped = 'permission'; break; }
        if (limited && attempt < 3) { await sleep(1000 * 2 ** attempt); continue; }
        failed.push({ key: job.key, error: message });
        done = true;
      }
    }
    if (stopped) break;
    onProgress({ done: i + 1, total: jobs.length, created: created.length, failed: failed.length });
  }
  return { created, failed, notAttempted: jobs.slice(i).map((j) => j.key), stopped };
}

/** The Google account the token belongs to (drafts land there), or '' if Gmail doesn't say. */
export async function gmailAccount(token, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${GMAIL_API}/profile`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) return '';
    const p = await res.json();
    return isEmail(p.emailAddress) ? p.emailAddress.toLowerCase() : '';
  } catch { return ''; }
}
