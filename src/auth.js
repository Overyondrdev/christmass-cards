import { yondrUser } from './yondr-session.js';
import { stagingTestUser } from './staging.js';

// Who is signed in. The only way in is the shared Yondr Google sign-in (auth.overyondrdev.com): its
// yondr_session cookie is verified by src/yondr-session.js (ES256, @overyondr.com only). There is no
// Cloudflare Access or email-code fallback. Local development (`wrangler dev`) may set DEV_EMAIL in .dev.vars.
export async function currentUser(request, env) {
  // DEV_EMAIL is only ever set in a local .dev.vars file (never in wrangler.jsonc / production).
  if (env.DEV_EMAIL) return { email: env.DEV_EMAIL.toLowerCase(), via: 'dev' };
  // Staging only: a fictional test person's session (src/staging.js). Always null in production, which has no
  // STAGING flag and no STAGING_TEST_JWK; the real Yondr session is then the only way in.
  const test = await stagingTestUser(request, env);
  if (test) return { email: test.email, via: 'staging-test' };
  const yondr = await yondrUser(request, env);
  if (yondr) return { email: yondr.email, via: 'yondr' };
  return null;
}

export const isOwner = (role) => role === 'owner';

export async function roleOf(db, email) {
  const row = await db.prepare('SELECT role FROM admins WHERE email = ?').bind(email).first();
  return row ? row.role : null;
}
