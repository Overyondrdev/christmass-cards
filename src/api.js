// JSON API at /api/*. Identity = the Yondr Google sign-in (auth.js). Data in D1 (env.DB).
import { ensureSchemaSoft } from './schema.js';
import { retryRead, soft } from './resilience.js';
import { currentUser, roleOf, isOwner } from './auth.js';
import { CSRF_HEADER as OPS_CSRF_HEADER, OPS_ORIGIN, OPS_ROLES_PATH, opsRoles } from './ops-roles.js';
import { cardLinks } from './holiday.js';
import { verifyMany, verifyAddress, cleanAddress, norm, FIELDS } from './address.js';
import { tourGet, tourSave } from './tour.js';
import { handleSend, senderFor } from './send.js';
import { isStaging } from './staging.js';

const now = () => new Date().toISOString();
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const err = (status, message, extra = {}) => json({ error: message, ...extra }, status);
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
/** GOOGLE_GMAIL_CLIENT_ID (wrangler.jsonc vars) when it looks like a Google web client ID, else ''. */
export const gmailClientId = (env) => {
  const v = String((env && env.GOOGLE_GMAIL_CLIENT_ID) || '').trim();
  return /^[\w.-]+\.apps\.googleusercontent\.com$/.test(v) ? v : '';
};
const STATUSES = ['verified', 'reviewed', 'needs_review', 'unverified'];
const BATCH_CHECK = 25;
const BATCH_SAVE = 100;

// The activity feed is a record, not the change itself: if writing it fails, the change still stands (no error that
// would make someone add the same client twice). Logged.
async function log(db, actor, action, clientId, detail = {}) {
  await soft(`activity log (${action})`, () => db.prepare('INSERT INTO activity (created_at, actor, action, client_id, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(now(), actor, action, clientId, JSON.stringify(detail)).run());
}

function row(r) {
  if (!r) return r;
  return { ...r, verification: JSON.parse(r.verification || '{}') };
}

// Person fields (not address) from a request body.
function person(b) {
  return {
    name: clip(b.name, 200), company: clip(b.company, 200), title: clip(b.title, 200),
    email: clip(b.email, 254).toLowerCase(), notes: String(b.notes ?? '').trim().slice(0, 1000),
    department: clip(b.department, 100),
  };
}
function address(b) {
  const a = {};
  for (const f of FIELDS) a[f] = clip(b[f], f === 'country' ? 60 : 200);
  return a;
}
const words = (s) => norm(s).replace(/[^a-z0-9 ]+/g, '').trim();
// Same person at the same street address and postal code (ignoring case, punctuation and "Street"/"St").
export function dedupeKey(name, a) {
  return [words(name), words(a.line1), String(a.postal_code || '').replace(/\s/g, '').slice(0, 5).toLowerCase()].join('|');
}

export const DEFAULT_DEPARTMENTS = ['Education', 'Commercial', 'Entertainment', 'Operations'];
async function settings(db) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all();
  const s = Object.fromEntries(results.map((r) => [r.key, r.value]));
  let departments = DEFAULT_DEPARTMENTS;
  try { if (s.departments) departments = JSON.parse(s.departments); } catch { /* keep defaults */ }
  const closesAt = validClosesAt(s.closes_at);
  const closedByTime = isClosedByTime(closesAt);
  return { deadline: s.deadline || '', closed: s.closed === '1', message: s.message || '', departments,
    closesAt, closedByTime, registrationClosed: s.closed === '1' || closedByTime || s.card_retired === '1',
    cardRetired: s.card_retired === '1' };
}

// "Registration closes at": an exact moment (ISO 8601, stored in UTC), separate from the display-only deadline
// date. Empty = no automatic close. Once it has passed, staff can no longer add or change clients and the staff
// home shows the closed page; admins keep full access.
export function validClosesAt(v) {
  const t = Date.parse(String(v || ''));
  return /^\d{4}-\d{2}-\d{2}T/.test(String(v || '')) && Number.isFinite(t) ? new Date(t).toISOString() : '';
}
export const isClosedByTime = (closesAt, now = Date.now()) => !!closesAt && now >= Date.parse(closesAt);
export async function registrationState(db) {
  const s = await settings(db);
  return { closesAt: s.closesAt, closedByTime: s.closedByTime, registrationClosed: s.registrationClosed, cardRetired: s.cardRetired };
}

export async function findDuplicates(db, keys, exceptId = 0) {
  const map = new Map();
  const uniq = [...new Set(keys.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += 90) {
    const part = uniq.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT id, name, company, added_by, created_at, dedupe_key FROM clients
      WHERE dedupe_key IN (${part.map(() => '?').join(',')}) AND id != ? AND archived_at IS NULL`).bind(...part, exceptId).all();
    for (const r of results) if (!map.has(r.dedupe_key)) map.set(r.dedupe_key, r);
  }
  return map;
}

// The status stored for a client, given the check result and what the person chose.
function storedStatus(v, mode) {
  if (v.status === 'verified') return 'verified';
  if (v.status === 'unverified') return 'unverified';
  if (mode === 'accept' && v.status === 'suggested') return 'verified';
  return 'needs_review';
}
function storedVerification(v) {
  return JSON.stringify({ provider: v.provider, issues: v.issues || [], suggestion: v.suggestion || null, changed: v.changed || [], checkedAt: v.checkedAt, note: v.note || null });
}

// ------------------------------------------------------------------ save one (create or update)
async function saveClient(req, env, user, isAdmin, id) {
  const b = await req.json().catch(() => null);
  if (!b || !b.client) return err(400, 'Missing client.');
  const p = person(b.client);
  if (!p.name) return err(422, 'Add the name that should go on the envelope.', { field: 'name' });
  if (!p.company) return err(422, 'Add the organization they work for.', { field: 'company' });
  if (!p.department) return err(422, 'Choose your department.', { field: 'department' });
  const mode = ['check', 'accept', 'keep'].includes(b.mode) ? b.mode : 'check';
  let existing = null;
  if (id) {
    existing = await env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first();
    if (!existing || (!isAdmin && (existing.added_by !== user.email || existing.archived_at))) return err(404, 'Not found');
  }
  let a = address(b.client);
  const sameAddress = existing && FIELDS.every((f) => (existing[f === 'postal_code' ? 'postal_code' : f] || '') === cleanAddress(a)[f]);

  let v;
  if (sameAddress) {
    v = { status: existing.status, ...JSON.parse(existing.verification || '{}'), cleaned: cleanAddress(a), unchanged: true };
  } else {
    v = await verifyAddress(a, env);
    if (v.status === 'invalid') return json({ saved: false, verification: v }, 422);
    if (mode === 'check' && (v.status === 'suggested' || v.status === 'needs_review')) return json({ saved: false, verification: v });
  }
  if (mode === 'accept' && v.status === 'suggested' && v.suggestion) a = { ...v.suggestion };
  const stored = sameAddress ? existing : null;
  const clean = cleanAddress(a);
  const key = dedupeKey(p.name, clean);
  if (!b.allowDuplicate) {
    const dup = (await findDuplicates(env.DB, [key], id || 0)).get(key);
    if (dup) return json({ saved: false, duplicate: dup, verification: v });
  }
  const status = stored ? stored.status : storedStatus(v, mode);
  const verification = stored ? stored.verification : storedVerification(v);
  const kept = stored ? stored.kept_as_entered : (mode === 'keep' && status === 'needs_review' ? 1 : 0);
  const ts = now();
  let saved;
  if (id) {
    saved = await env.DB.prepare(`UPDATE clients SET updated_at = ?, updated_by = ?, name = ?, company = ?, title = ?, email = ?, notes = ?, department = ?,
        line1 = ?, line2 = ?, city = ?, region = ?, postal_code = ?, country = ?, status = ?, kept_as_entered = ?, verification = ?,
        reviewed_by = ?, dedupe_key = ? WHERE id = ? RETURNING *`)
      .bind(ts, user.email, p.name, p.company, p.title, p.email, p.notes, p.department, clean.line1, clean.line2, clean.city, clean.region,
        clean.postal_code, clean.country, status, kept, verification, stored ? existing.reviewed_by : null, key, id).first();
    await log(env.DB, user.email, 'edited', id, { name: p.name, status });
  } else {
    saved = await env.DB.prepare(`INSERT INTO clients (created_at, updated_at, added_by, name, company, title, email, notes, department,
        line1, line2, city, region, postal_code, country, status, kept_as_entered, verification, source, dedupe_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'single', ?) RETURNING *`)
      .bind(ts, ts, user.email, p.name, p.company, p.title, p.email, p.notes, p.department, clean.line1, clean.line2, clean.city, clean.region,
        clean.postal_code, clean.country, status, kept, verification, key).first();
    await log(env.DB, user.email, 'added', saved.id, { name: p.name, status });
  }
  // Remembers the department for the next form (a convenience): never fails the save.
  if (saved.added_by === user.email) await soft('remember department', () => env.DB.prepare('UPDATE users SET department = ? WHERE email = ?').bind(p.department, user.email).run());
  return json({ saved: true, client: row(saved), verification: v }, id ? 200 : 201);
}

// ------------------------------------------------------------------ bulk
async function checkBatch(req, env) {
  const b = await req.json().catch(() => null);
  const rows = Array.isArray(b?.rows) ? b.rows.slice(0, BATCH_CHECK) : [];
  const results = await verifyMany(rows.map(address), env);
  const keys = rows.map((r, i) => dedupeKey(clip(r.name, 200), results[i].cleaned));
  const dups = await findDuplicates(env.DB, keys);
  return json({ results: results.map((v, i) => ({ verification: v, duplicate: dups.get(keys[i]) || null })) });
}

async function saveBatch(req, env, user) {
  const b = await req.json().catch(() => null);
  const rows = Array.isArray(b?.rows) ? b.rows.slice(0, BATCH_SAVE) : [];
  if (!rows.length) return err(400, 'Nothing to add.');
  let uploadId = parseInt(b.uploadId, 10) || 0;
  if (uploadId) {
    const up = await env.DB.prepare('SELECT * FROM uploads WHERE id = ? AND added_by = ?').bind(uploadId, user.email).first();
    if (!up) uploadId = 0;
  }
  if (!uploadId) {
    uploadId = (await env.DB.prepare('INSERT INTO uploads (created_at, added_by, filename, row_count) VALUES (?, ?, ?, 0) RETURNING id')
      .bind(now(), user.email, clip(b.filename, 200) || 'Pasted list').first()).id;
  }
  const valid = rows.map((r) => ({ p: person(r.client || {}), a: address(r.client || {}), mode: r.choice === 'suggested' ? 'accept' : 'keep' }))
    .filter((r) => r.p.name && r.p.company); // name and organization are required
  const checks = await verifyMany(valid.map((r) => r.a), env);
  const ts = now();
  const stmts = [];
  const skipped = [];
  valid.forEach((r, i) => {
    const v = checks[i];
    if (v.status === 'invalid') { skipped.push(r.p.name); return; }
    const a = cleanAddress(r.mode === 'accept' && v.suggestion ? v.suggestion : v.cleaned);
    const status = storedStatus(v, r.mode);
    stmts.push(env.DB.prepare(`INSERT INTO clients (created_at, updated_at, added_by, name, company, title, email, notes, department,
        line1, line2, city, region, postal_code, country, status, kept_as_entered, verification, source, upload_id, dedupe_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'bulk', ?, ?)`)
      .bind(ts, ts, user.email, r.p.name, r.p.company, r.p.title, r.p.email, r.p.notes, r.p.department || null, a.line1, a.line2, a.city, a.region,
        a.postal_code, a.country, status, status === 'needs_review' ? 1 : 0, storedVerification(v), uploadId, dedupeKey(r.p.name, a)));
  });
  if (stmts.length) await env.DB.batch(stmts);
  // The clients are saved; the upload's row count is a label. A hiccup here must not make someone upload the list again.
  await soft('upload row count', () => env.DB.prepare('UPDATE uploads SET row_count = row_count + ? WHERE id = ?').bind(stmts.length, uploadId).run());
  await log(env.DB, user.email, 'imported', null, { uploadId, count: stmts.length, filename: clip(b.filename, 200) });
  return json({ uploadId, added: stmts.length, skipped });
}

// ------------------------------------------------------------------ lists
export function listQuery(q, user, isAdmin) {
  const where = [];
  const args = [];
  const admin = isAdmin && q.get('scope') === 'all';
  if (!admin) { where.push('added_by = ?'); args.push(user.email); }
  else if (q.get('added_by')) { where.push('added_by = ?'); args.push(q.get('added_by').toLowerCase()); }
  // Removed clients are archived, never deleted. Hidden by default (and always from staff); admins can ask for
  // archived=only (just the archived ones) or archived=include (everything).
  const archived = admin ? q.get('archived') : '';
  if (archived === 'only') where.push('archived_at IS NOT NULL');
  else if (archived !== 'include') where.push('archived_at IS NULL');
  const st = (q.get('status') || '').split(',').filter((s) => STATUSES.includes(s));
  if (st.length) { where.push(`status IN (${st.map(() => '?').join(',')})`); args.push(...st); }
  // "Needs verification" (public/admin-filters.js needsVerification): flagged by the address check, not yet checked.
  if (q.get('verify') === '1') where.push("status = 'needs_review'");
  if (q.get('country')) { where.push('country = ?'); args.push(q.get('country').toUpperCase()); }
  if (q.get('department') === 'Not set') where.push("(department IS NULL OR department = '')");
  else if (q.get('department')) { where.push('department = ?'); args.push(q.get('department')); }
  if (q.get('upload')) { where.push('upload_id = ?'); args.push(parseInt(q.get('upload'), 10) || 0); }
  if (q.get('q')) {
    const like = `%${q.get('q')}%`;
    where.push('(name LIKE ? OR company LIKE ? OR line1 LIKE ? OR city LIKE ? OR postal_code LIKE ? OR added_by LIKE ? OR department LIKE ?)');
    args.push(like, like, like, like, like, like, like);
  }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

async function listClients(url, env, user, isAdmin) {
  const { sql, args } = listQuery(url.searchParams, user, isAdmin);
  const { results } = await env.DB.prepare(`SELECT * FROM clients ${sql} ORDER BY created_at DESC, id DESC LIMIT 5000`).bind(...args).all();
  return json({ items: results.map(row) });
}

const CSV_COLS = [
  ['Name', 'name'], ['Organization', 'company'], ['Title', 'title'], ['Address line 1', 'line1'], ['Address line 2', 'line2'],
  ['City', 'city'], ['State / region', 'region'], ['Postal code', 'postal_code'], ['Country', 'country_name'], ['Country code', 'country'], ['Email', 'email'],
  ['Notes', 'notes'], ['Department', 'department'], ['Address status', 'status'], ['Added by', 'added_by'], ['Added on', 'created_at'],
];
// Only when archived clients are asked for (archived=only or include): when and by whom each was removed.
const CSV_ARCHIVED = [['Archived on', 'archived_on'], ['Archived by', 'archived_by']];
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keep spreadsheet formulas from running
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
async function exportCsv(url, env, user) {
  const q = new URLSearchParams(url.searchParams); q.set('scope', 'all');
  const { sql, args } = listQuery(q, user, true);
  const { results } = await env.DB.prepare(`SELECT * FROM clients ${sql} ORDER BY country, region, city, name`).bind(...args).all();
  const cols = ['only', 'include'].includes(q.get('archived')) ? [...CSV_COLS, ...CSV_ARCHIVED] : CSV_COLS;
  const lines = [cols.map((c) => c[0]).join(',')];
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  for (const r of results) {
    const rec = { ...r, created_at: r.created_at.slice(0, 10), archived_on: (r.archived_at || '').slice(0, 10), country_name: (() => { try { return names.of(r.country); } catch { return r.country; } })() };
    lines.push(cols.map(([, k]) => csvCell(rec[k])).join(','));
  }
  return new Response('﻿' + lines.join('\r\n') + '\r\n', {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store',
      'content-disposition': `attachment; filename="yondr-christmas-cards-${now().slice(0, 10)}.csv"` },
  });
}

async function overview(env) {
  const [tot, people, recent, uploads, depts] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS total, SUM(status = 'verified') AS verified, SUM(status = 'reviewed') AS reviewed,
      SUM(status = 'needs_review') AS needs_review, SUM(status = 'unverified') AS unverified, COUNT(DISTINCT added_by) AS contributors,
      COUNT(DISTINCT country) AS countries, (SELECT COUNT(*) FROM clients WHERE archived_at IS NOT NULL) AS archived
      FROM clients WHERE archived_at IS NULL`),
    env.DB.prepare(`SELECT added_by, COUNT(*) AS total, SUM(status = 'needs_review') AS needs_review, SUM(source = 'bulk') AS bulk,
      MIN(created_at) AS first_at, MAX(created_at) AS last_at FROM clients WHERE archived_at IS NULL GROUP BY added_by ORDER BY total DESC`),
    env.DB.prepare('SELECT * FROM activity ORDER BY created_at DESC, id DESC LIMIT 40'),
    env.DB.prepare('SELECT * FROM uploads ORDER BY created_at DESC LIMIT 50'),
    env.DB.prepare(`SELECT COALESCE(NULLIF(department, ''), 'Not set') AS department, COUNT(*) AS total FROM clients WHERE archived_at IS NULL GROUP BY 1 ORDER BY total DESC`),
  ]);
  return json({
    totals: tot.results[0], contributors: people.results, uploads: uploads.results, departments: depts.results,
    activity: recent.results.map((a) => ({ ...a, detail: JSON.parse(a.detail || '{}') })),
  });
}

// ------------------------------------------------------------------ admins and owners
// Every admin can see who has access. Only OWNERS can add or remove admins and make or unmake owners, and there is
// always at least one owner (the last one can't step down). Every change is written to access_log.
const changes = (r) => Number((r && r.meta && r.meta.changes) ?? (r && r.changes) ?? 0);
async function audit(db, actor, action, target) {
  await db.prepare('INSERT INTO access_log (created_at, actor, action, target) VALUES (?, ?, ?, ?)').bind(now(), actor, action, target).run();
}
export async function manageAccess(request, env, user, role, kind, m) {
  const db = env.DB;
  if (kind === 'admins' && m === 'GET') {
    const [admins, log] = await db.batch([
      db.prepare('SELECT * FROM admins ORDER BY role DESC, added_at'),
      db.prepare('SELECT * FROM access_log ORDER BY id DESC LIMIT 50'),
    ]);
    return json({ admins: admins.results, log: log.results, canManage: isOwner(role) });
  }
  if (!isOwner(role)) return err(403, 'Only owners can change who is an admin or an owner.');
  const b = await request.json().catch(() => ({}));
  const email = clip(b.email, 254).toLowerCase();
  if (!/^[^@\s]+@overyondr\.com$/.test(email)) return err(422, 'Use an @overyondr.com email address.');
  const target = await roleOf(db, email);
  if (kind === 'admins' && m === 'POST') {
    const r = await db.prepare('INSERT OR IGNORE INTO admins (email, role, added_by, added_at) VALUES (?, ?, ?, ?)').bind(email, 'admin', user.email, now()).run();
    if (changes(r)) await audit(db, user.email, 'admin_added', email);
    return json({ ok: true, added: !!changes(r) });
  }
  if (kind === 'admins' && m === 'DELETE') {
    if (!target) return err(404, 'Not an admin.');
    if (target === 'owner') return err(403, 'Owners can’t be removed. Make them an admin first.');
    if (email === user.email) return err(403, 'You can’t remove yourself.');
    await db.prepare("DELETE FROM admins WHERE email = ? AND role <> 'owner'").bind(email).run();
    await audit(db, user.email, 'admin_removed', email);
    return json({ ok: true });
  }
  if (kind === 'owners' && m === 'POST') {
    if (target === 'owner') return json({ ok: true, added: false });
    if (target) await db.prepare("UPDATE admins SET role = 'owner' WHERE email = ?").bind(email).run();
    else await db.prepare('INSERT INTO admins (email, role, added_by, added_at) VALUES (?, ?, ?, ?)').bind(email, 'owner', user.email, now()).run();
    await audit(db, user.email, 'owner_added', email);
    return json({ ok: true, added: true });
  }
  if (kind === 'owners' && m === 'DELETE') {
    if (target !== 'owner') return err(404, 'Not an owner.');
    // One statement, so two owners stepping down at once can't leave nobody in charge.
    const r = await db.prepare(`UPDATE admins SET role = 'admin' WHERE email = ? AND role = 'owner'
      AND (SELECT COUNT(*) FROM admins WHERE role = 'owner') > 1`).bind(email).run();
    if (!changes(r)) return err(409, 'There must always be at least one owner. Make someone else an owner first.');
    await audit(db, user.email, 'owner_removed', email);
    return json({ ok: true });
  }
  return err(404, 'Not found');
}

// ------------------------------------------------------------------ router
export async function handleApi(request, env, path) {
  const user = await currentUser(request, env);
  if (!user) return err(401, 'Please sign in with your Yondr email.');
  if (!env.DB) return err(503, 'Database not configured');
  const m = request.method;
  const url = new URL(request.url);
  const parts = path.split('/').filter(Boolean);
  try {
    await ensureSchemaSoft(env.DB);
    // Essential reads retry briefly: a passing D1 hiccup is not an error page.
    const role = await retryRead(() => roleOf(env.DB, user.email));
    const isAdmin = !!role;

    if (m !== 'GET' && m !== 'HEAD') {
      // Same-origin JSON only (the sign-in cookie would otherwise ride along on cross-site form posts).
      const origin = request.headers.get('origin');
      // Roles from Yondr Ops (./ops-roles.js): its own header, and the Ops origin is accepted on this path only. No CORS is
      // ever sent, so a page in a browser can't make this call; only the Ops Worker, with the person's own session.
      const opsPath = parts.join('/') === OPS_ROLES_PATH;
      if (opsPath && request.headers.get(OPS_CSRF_HEADER) !== '1') return err(403, 'Missing X-Yondr-Cards header.');
      if (origin && new URL(origin).host !== url.host && !(opsPath && origin === OPS_ORIGIN)) return err(403, 'Cross-origin request blocked');
      const s = await retryRead(() => settings(env.DB));
      if (s.registrationClosed && !isAdmin && parts[0] !== 'check' && parts[0] !== 'tutorial' && parts[0] !== 'tour') return err(403, 'The card list is closed for this year. Contact the card team to make changes.');
      // Changes are not retried: a retry could save them twice.
      return await route(request, env, user, role, isAdmin, m, url, parts);
    }
    // Every GET only reads (and /me's idempotent "last seen"), so the whole read is retried briefly.
    return await retryRead(() => route(request, env, user, role, isAdmin, m, url, parts));
  } catch (e) {
    console.error('api error', m, path, e && (e.stack || e));
    return err(500, 'Something went wrong. Please try again.');
  }
}

async function route(request, env, user, role, isAdmin, m, url, parts) {
  if (parts[0] === 'me' && m === 'GET') {
    const ts = now();
    // "Last seen" is bookkeeping: it never stops the page from loading.
    await soft('last seen', () => env.DB.prepare('INSERT INTO users (email, first_seen, last_seen) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET last_seen = excluded.last_seen')
      .bind(user.email, ts, ts).run());
    const [mine, u] = await env.DB.batch([
      env.DB.prepare('SELECT COUNT(*) AS n FROM clients WHERE added_by = ? AND archived_at IS NULL').bind(user.email),
      env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(user.email),
    ]);
    const me = u.results[0] || {};
    return json({ email: user.email, via: user.via, role, isAdmin, settings: await settings(env.DB),
      verifier: env.GOOGLE_MAPS_API_KEY ? 'google' : 'free', count: mine.results[0].n,
      tutorialDone: !!me.tutorial_done_at, department: me.department || '', card: cardLinks(env),
      // Web OAuth client for "Save as Gmail draft" (not secret). Empty = drafts not set up; the page says so.
      gmailClientId: gmailClientId(env),
      // Staging: "Send the card to a list" simulates sending (the Outbox) and never calls Google.
      staging: isStaging(env),
      // Who "Send the card to a list" sends from: the signed-in address through the server (src/send.js), or null (Gmail).
      sender: senderFor(env, user) });
  }
  // The tour (src/tour.js): which version this person has seen. tutorial is the old guide's call, kept for open pages.
  if (parts[0] === 'tour' && parts.length === 1 && (m === 'GET' || m === 'POST')) {
    const t = m === 'GET' ? await tourGet(env.DB, user.email, request.url) : await tourSave(env.DB, user.email, await request.json().catch(() => null));
    return json(t.body, t.status);
  }
  if (parts[0] === 'tutorial' && m === 'POST') {
    await env.DB.prepare('UPDATE users SET tutorial_done_at = ? WHERE email = ?').bind(now(), user.email).run();
    return json({ ok: true });
  }
  if (parts[0] === 'check' && m === 'POST') {
    if (parts[1] === 'batch') return checkBatch(request, env);
    const b = await request.json().catch(() => ({}));
    return json({ verification: await verifyAddress(address(b), env) });
  }
  if (parts[0] === 'clients') {
    if (!parts[1] && m === 'GET') return listClients(url, env, user, isAdmin);
    if (!parts[1] && m === 'POST') return saveClient(request, env, user, isAdmin, 0);
    if (parts[1] === 'bulk' && m === 'POST') return saveBatch(request, env, user);
    const id = parseInt(parts[1], 10);
    if (!id) return err(404, 'Not found');
    if (!parts[2] && m === 'PUT') return saveClient(request, env, user, isAdmin, id);
    if (!parts[2] && m === 'DELETE') {
      // "Remove" archives the client: hidden from the person's list, the admin list and the exports, but never
      // deleted (admins can restore it from the Archived filter).
      const c = await env.DB.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first();
      if (!c || (!isAdmin && (c.added_by !== user.email || c.archived_at))) return err(404, 'Not found');
      if (!c.archived_at) {
        await env.DB.prepare('UPDATE clients SET archived_at = ?, archived_by = ? WHERE id = ? AND archived_at IS NULL').bind(now(), user.email, id).run();
        await log(env.DB, user.email, 'archived', id, { name: c.name, added_by: c.added_by });
      }
      return json({ ok: true, archived: true });
    }
    if (parts[2] === 'restore' && m === 'POST' && isAdmin) {
      const c = await env.DB.prepare('UPDATE clients SET archived_at = NULL, archived_by = NULL, updated_at = ?, updated_by = ? WHERE id = ? RETURNING *')
        .bind(now(), user.email, id).first();
      if (!c) return err(404, 'Not found');
      await log(env.DB, user.email, 'restored', id, { name: c.name, added_by: c.added_by });
      return json({ client: row(c) });
    }
    if (parts[2] === 'review' && m === 'POST' && isAdmin) {
      const c = await env.DB.prepare(`UPDATE clients SET status = 'reviewed', reviewed_by = ?, updated_at = ?, updated_by = ? WHERE id = ? RETURNING *`)
        .bind(user.email, now(), user.email, id).first();
      if (!c) return err(404, 'Not found');
      await log(env.DB, user.email, 'reviewed', id, { name: c.name });
      return json({ client: row(c) });
    }
  }
  // Roles from Yondr Ops: owners only (./ops-roles.js).
  if (parts.join('/') === OPS_ROLES_PATH) return opsRoles(request, env, user, role);
  if (parts[0] === 'admin') {
    if (!isAdmin) return err(403, 'Admins only');
    if (parts[1] === 'overview' && m === 'GET') return overview(env);
    if (parts[1] === 'export.csv' && m === 'GET') return exportCsv(url, env, user);
    if (parts[1] === 'settings' && m === 'PUT') {
      const b = await request.json().catch(() => ({}));
      const stmts = [];
      if ('deadline' in b) stmts.push(['deadline', /^\d{4}-\d{2}-\d{2}$/.test(b.deadline) ? b.deadline : '']);
      if ('closed' in b) stmts.push(['closed', b.closed ? '1' : '0']);
      if ('closes_at' in b) stmts.push(['closes_at', validClosesAt(b.closes_at)]);
      if ('card_retired' in b) stmts.push(['card_retired', b.card_retired ? '1' : '0']);
      if ('message' in b) stmts.push(['message', String(b.message || '').slice(0, 500)]);
      if ('departments' in b) {
        const list = [...new Set((Array.isArray(b.departments) ? b.departments : []).map((d) => clip(d, 100)).filter(Boolean))].slice(0, 60);
        stmts.push(['departments', JSON.stringify(list.length ? list : DEFAULT_DEPARTMENTS)]);
      }
      await env.DB.batch(stmts.map(([k, v]) => env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(k, v)));
      return json({ settings: await settings(env.DB) });
    }
    if (parts[1] === 'admins' || parts[1] === 'owners') return manageAccess(request, env, user, role, parts[1], m);
    // Send the card to a list (src/send.js): what was sent, the do-not-email list, the staging Outbox.
    if (parts[1] === 'send' || parts[1] === 'do-not-email') return handleSend(request, env, user, m, parts);
  }
  return err(404, 'Not found');
}
