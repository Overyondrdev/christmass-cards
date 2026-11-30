import { yondrUser } from './yondr-session.js';

// Who is signed in. The only way in is the shared Yondr Google sign-in (auth.overyondrdev.com): its
// yondr_session cookie is verified by src/yondr-session.js (ES256, @overyondr.com only). There is no
// Cloudflare Access or email-code fallback. Local development (`wrangler dev`) may set DEV_EMAIL in .dev.vars.
export async function currentUser(request, env) {
  // DEV_EMAIL is only ever set in a local .dev.vars file (never in wrangler.jsonc / production).
  if (env.DEV_EMAIL) return { email: env.DEV_EMAIL.toLowerCase(), via: 'dev' };
  const yondr = await yondrUser(request, env);
  if (yondr) return { email: yondr.email, via: 'yondr' };
  return null;
}

export async function roleOf(db, email) {
  const row = await db.prepare('SELECT role FROM admins WHERE email = ?').bind(email).first();
  return row ? row.role : null;
}
