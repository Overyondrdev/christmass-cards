// Roles from Yondr Ops (owner's decision, 4 Dec 2026: "ops should have control over the entire site and all portals and
// profiles"). Ops → People & roles shows everyone's role in every portal and lets OWNERS change them there; the card list
// changes its OWN roles with its OWN rules (the same as /admin → Admins). Ops never writes this database.
//
//   GET /api/ops/roles   the roles and who holds them
//   PUT /api/ops/roles   { email, role }  role: 'admin' | 'owner' | null (= staff, no role)
//
// Who: the signed-in person's own Yondr session (Ops forwards only the yondr_session cookie, over its service binding),
// and only an OWNER here; admins and staff get 403.
// CSRF: PUT needs X-Yondr-Cards: 1 and Origin https://ops.overyondrdev.com (or this site's own; src/api.js).
// Never locks out: nobody changes their own role from Ops, and there is always at least one owner (one statement, as on
// the Admins tab). Every change is in access_log with via = 'ops'.
import { isOwner, roleOf } from './auth.js';

export const OPS_ROLES_PATH = 'ops/roles';
export const OPS_ORIGIN = 'https://ops.overyondrdev.com';
export const CSRF_HEADER = 'x-yondr-cards';
export const ROLES = [
  { id: 'admin', label: 'Admin', admin: true },
  { id: 'owner', label: 'Owner', admin: true },
];
const HINT = 'Staff add their own clients. Admins run the card list; only owners make admins and owners, and there is always at least one owner.';

const now = () => new Date().toISOString();
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const err = (status, error) => json({ error }, status);
const changes = (r) => Number((r && r.meta && r.meta.changes) ?? 0);

async function people(db) {
  const { results } = await db.prepare('SELECT email, role, added_by, added_at FROM admins ORDER BY role DESC, email').all();
  return results.map((a) => ({ email: a.email, name: null, role: a.role, locked: null, granted_by: a.added_by || null, granted_at: a.added_at || null }));
}

/** Why this change may not happen, as [status, message], or null. Pure (tests). */
export function opsRoleProblem({ actorEmail, targetEmail, current, next, owners }) {
  if (!/^[^@\s]+@overyondr\.com$/.test(targetEmail || '')) return [422, 'Use an @overyondr.com email address.'];
  if (targetEmail === actorEmail) return [403, 'You can’t change your own role from Ops. Ask another owner.'];
  if (next !== null && !ROLES.some((r) => r.id === next)) return [400, 'Choose Admin, Owner or No role.'];
  if (current === 'owner' && next !== 'owner' && owners <= 1) return [409, 'There must always be at least one owner. Make someone else an owner first.'];
  return null;
}

export async function opsRoles(request, env, user, role) {
  const db = env.DB;
  if (!isOwner(role)) return err(403, 'Only owners of the card list can manage its roles from Ops.');
  if (request.method === 'GET') return json({ portal: 'cards', roles: ROLES, none_label: 'Staff (no role)', hint: HINT, people: await people(db) });
  if (request.method !== 'PUT') return err(405, 'Method not allowed');

  const b = await request.json().catch(() => ({}));
  const email = String((b && b.email) || '').trim().toLowerCase().slice(0, 254);
  const next = !b || b.role === null || b.role === '' || b.role === undefined ? null : String(b.role);
  const current = email ? await roleOf(db, email) : null;
  const owners = (await db.prepare("SELECT COUNT(*) AS n FROM admins WHERE role = 'owner'").first()).n;
  const problem = opsRoleProblem({ actorEmail: user.email, targetEmail: email, current, next, owners });
  if (problem) return err(problem[0], problem[1]);
  if (current === next) return json({ ok: true, changed: false, people: await people(db) });

  let action;
  if (current === 'owner') {
    // Demote or remove an owner: one statement, so two owners stepping down at once can't leave nobody in charge.
    const keep = "AND (SELECT COUNT(*) FROM admins WHERE role = 'owner') > 1";
    const r = next === 'admin'
      ? await db.prepare(`UPDATE admins SET role = 'admin' WHERE email = ? AND role = 'owner' ${keep}`).bind(email).run()
      : await db.prepare(`DELETE FROM admins WHERE email = ? AND role = 'owner' ${keep}`).bind(email).run();
    if (!changes(r)) return err(409, 'There must always be at least one owner. Make someone else an owner first.');
    action = next === 'admin' ? 'owner_removed' : 'admin_removed';
  } else if (next === null) {
    await db.prepare("DELETE FROM admins WHERE email = ? AND role <> 'owner'").bind(email).run();
    action = 'admin_removed';
  } else if (current) {
    await db.prepare('UPDATE admins SET role = ? WHERE email = ?').bind(next, email).run();
    action = next === 'owner' ? 'owner_added' : 'owner_removed';
  } else {
    await db.prepare('INSERT INTO admins (email, role, added_by, added_at) VALUES (?, ?, ?, ?)').bind(email, next, user.email, now()).run();
    action = next === 'owner' ? 'owner_added' : 'admin_added';
  }
  await db.prepare('INSERT INTO access_log (created_at, actor, action, target, via) VALUES (?, ?, ?, ?, ?)').bind(now(), user.email, action, email, 'ops').run();
  return json({ ok: true, changed: true, people: await people(db) });
}
