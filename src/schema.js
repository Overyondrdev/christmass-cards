// D1 schema, applied idempotently on the first request (CREATE ... IF NOT EXISTS).
// Keep schema.sql in sync for anyone applying it by hand.
import { sleep } from './resilience.js';

import { TOUR_TABLE } from './tour.js';

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    added_by TEXT NOT NULL,             -- email of the staff member who added the client
    updated_by TEXT,
    name TEXT NOT NULL,                 -- name on the envelope
    company TEXT,
    title TEXT,
    line1 TEXT NOT NULL,
    line2 TEXT,
    city TEXT NOT NULL,
    region TEXT,                        -- state / province / county
    postal_code TEXT,
    country TEXT NOT NULL DEFAULT 'US', -- ISO 3166-1 alpha-2
    email TEXT,
    notes TEXT,
    status TEXT NOT NULL,               -- verified | needs_review | unverified
    kept_as_entered INTEGER NOT NULL DEFAULT 0, -- 1 = person saved despite a suggestion or issue
    reviewed_by TEXT,                   -- admin who marked a flagged address as OK
    verification TEXT NOT NULL DEFAULT '{}',
    source TEXT NOT NULL DEFAULT 'single', -- single | bulk
    upload_id INTEGER,
    dedupe_key TEXT NOT NULL,
    department TEXT,                    -- Yondr department the client is sent on behalf of
    archived_at TEXT,                   -- set when someone removes the client: hidden, never deleted; admins can restore
    archived_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS clients_added_by ON clients(added_by, created_at)`,
  `CREATE INDEX IF NOT EXISTS clients_dedupe ON clients(dedupe_key)`,
  `CREATE TABLE IF NOT EXISTS uploads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    added_by TEXT NOT NULL,
    filename TEXT,
    row_count INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,               -- added | imported | edited | deleted (old) | archived | restored | reviewed
    client_id INTEGER,
    detail TEXT NOT NULL DEFAULT '{}'
  )`,
  `CREATE INDEX IF NOT EXISTS activity_time ON activity(created_at)`,
  `CREATE TABLE IF NOT EXISTS admins (
    email TEXT PRIMARY KEY,
    role TEXT NOT NULL DEFAULT 'admin', -- owner | admin
    added_by TEXT,
    added_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS users (
    email TEXT PRIMARY KEY,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    tutorial_done_at TEXT,              -- set when the person finishes or skips the first-visit tour
    department TEXT                     -- last department they picked (pre-fills the form)
  )`,
  // login_codes and sessions belonged to the removed email-code sign-in. Unused now; kept (data is additive-only).
  `CREATE TABLE IF NOT EXISTS login_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,            -- sha256(email:code), never the code itself
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    ip TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS login_codes_email ON login_codes(email, created_at)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,        -- sha256 of the cookie value
    email TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_seen TEXT NOT NULL
  )`,
  // Who changed the admin list and the owners (append-only audit, shown on the admin page's Admins tab).
  `CREATE TABLE IF NOT EXISTS access_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,               -- admin_added | admin_removed | owner_added | owner_removed
    target TEXT NOT NULL,
    via TEXT                            -- 'ops' when an owner made the change from Yondr Ops (src/ops-roles.js)
  )`,
  `CREATE TABLE IF NOT EXISTS verify_cache (
    key TEXT PRIMARY KEY,
    result TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,  // The staff page's tour: which version each person has seen (src/tour.js, handbook 13 "Tours").
  TOUR_TABLE,
  // "Send the card to a list" (src/send.js): one row per card sent from a Gmail mailbox, so a re-run skips people who
  // already have it. Only the address, when, which list and who ran it: never a token or the message itself.
  `CREATE TABLE IF NOT EXISTS card_sends (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,                -- recipient, lower case
    sent_at TEXT NOT NULL,
    list_name TEXT,
    sent_by TEXT NOT NULL,              -- the admin who ran the send
    account TEXT,                       -- the Google mailbox it went from (for the daily limit)
    via TEXT NOT NULL DEFAULT 'gmail'   -- gmail | resend (sent by the server) | outbox (the staging simulator)
  )`,
  `CREATE INDEX IF NOT EXISTS card_sends_email ON card_sends(email)`,
  `CREATE INDEX IF NOT EXISTS card_sends_account ON card_sends(account, sent_at)`,
  // Addresses that asked not to get the card (src/send.js). Removing one sets removed_at (never deleted).
  `CREATE TABLE IF NOT EXISTS do_not_email (
    email TEXT PRIMARY KEY,             -- lower case
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL,
    removed_at TEXT,
    removed_by TEXT
  )`,
];

// Columns added after the first release (CREATE TABLE IF NOT EXISTS doesn't add them to existing tables).
const ADDED_COLUMNS = [['clients', 'department', 'TEXT'], ['clients', 'archived_at', 'TEXT'], ['clients', 'archived_by', 'TEXT'], ['access_log', 'via', 'TEXT']];

async function apply(db) {
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
  for (const [table, col, type] of ADDED_COLUMNS) {
    const { results } = await db.prepare(`PRAGMA table_info(${table})`).all();
    if (results.some((r) => r.name === col)) continue;
    try {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`).run();
    } catch (e) {
      // Another isolate added it at the same moment.
      if (!/duplicate column/i.test(String(e && e.message))) throw e;
    }
  }
}

/** apply(), retried: D1 now and then answers "internal error" for a moment (Asset Library, 4 Dec 2026). */
export async function applyWithRetry(db, { tries = 3, wait = sleep } = {}) {
  for (let i = 1; ; i++) {
    try { return await apply(db); } catch (e) {
      if (i >= tries) throw e;
      await wait(150 * i * i);
    }
  }
}

// Remember only that the schema is done, never the promise: a promise made in one request can't be awaited by
// another once the first request ends (workerd: "This promise was created by a request that has since ended"), which
// failed every waiting request on staging when an aborted test run ended the first one (17 Dec 2026). apply() is
// idempotent, so two requests running it at once is fine.
let ready = false;
/** Create missing tables/columns once per isolate. */
export async function ensureSchema(db) {
  if (ready) return;
  await applyWithRetry(db);
  ready = true;
}
/**
 * For ordinary requests: the schema already exists in production, so a failed check must not take the list down.
 * Logs and carries on; the next request tries again. (The staging tools still await ensureSchema.)
 */
export async function ensureSchemaSoft(db) {
  try { await ensureSchema(db); } catch (e) { console.error('schema check failed; serving anyway', e && e.message); }
}
/** For tests: forget that the schema was applied in this isolate. */
export function resetSchemaCache() { ready = false; }
