// Shared by the tests: a tiny D1 stand-in over node:sqlite, and request helpers.
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA } from '../src/schema.js';
import worker from '../src/index.js';

export const BASE = 'https://cards.overyondrdev.com';
export const JWK = { kty: 'EC', crv: 'P-256', x: 'BpCjLJMykOsJbtPTm63rdbw2BzRUTNTz3jj9LWqK6AM', y: 'RyW0y7Dki1BQ6GnYdD-4FPovGYfoaMmDgr21lNU7xXQ', kid: 'k' };

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  for (const sql of SCHEMA) db.exec(sql); // ensureSchema runs once per process, so each fake starts with it
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: /^\s*(SELECT|PRAGMA|WITH)/i.test(sql) || /RETURNING/i.test(sql) ? db.prepare(sql).all(...args) : (db.prepare(sql).run(...args), []) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
    _exec: () => (/^\s*(SELECT|PRAGMA)/i.test(sql) ? { results: db.prepare(sql).all(...args) } : (db.prepare(sql).run(...args), { results: [] })),
  });
  return { raw: db, prepare: (sql) => stmt(sql), batch: async (list) => list.map((s) => s._exec()) };
}

/** A request to the Worker as `env` (DEV_EMAIL = who is signed in). JSON body; same-origin for writes. */
export function call(env, path, { method = 'GET', body, headers = {} } = {}) {
  const init = { method, redirect: 'manual', headers: { ...(method === 'GET' ? {} : { origin: BASE, 'content-type': 'application/json' }), ...headers } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return worker.fetch(new Request(BASE + path, init), env);
}
