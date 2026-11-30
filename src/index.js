// Yondr Christmas cards (cards.overyondrdev.com). The only way in is the shared Yondr Google sign-in
// (auth.overyondrdev.com, checked in src/auth.js); Cloudflare Access is Bypass for this host.
//   /        the staff page: add clients one by one or upload a list, see and edit your own
//   /admin   the card team's view: everyone's clients, who added them, export, settings
//   /auth    sends signed-out people to the Yondr sign-in, then back to the page they wanted
//   /signin  old sign-in link, kept as a redirect to /auth for bookmarks
//   /api/*   JSON API (src/api.js); 401 when signed out
import { loginUrl } from './yondr-session.js';
import { handleApi } from './api.js';
import { currentUser } from './auth.js';
import FILES from './static.generated.js';

const PAGES = { '/': '/index.html', '/admin': '/admin.html', '/admin/': '/admin.html' };
const PROTECTED = new Set(['/', '/admin', '/admin/', '/index.html', '/admin.html']);
const bytes = new Map();
function serveStatic(request, path) {
  const f = FILES[PAGES[path] || path];
  if (!f) return null;
  const headers = { 'content-type': f.type, etag: `"${f.etag}"`,
    'cache-control': f.type.startsWith('text/html') ? 'no-cache' : f.type.startsWith('font/') ? 'public, max-age=31536000, immutable' : 'public, max-age=300' };
  if (request.headers.get('if-none-match') === headers.etag) return new Response(null, { status: 304, headers });
  if (!bytes.has(f.etag)) bytes.set(f.etag, Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)));
  return new Response(request.method === 'HEAD' ? null : bytes.get(f.etag), { headers });
}

const SECURITY = {
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' https://auth.overyondrdev.com; connect-src 'self' https://auth.overyondrdev.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function withHeaders(res) {
  const out = new Response(res.body, res); // copy: redirect responses have immutable headers
  for (const [k, v] of Object.entries(SECURITY)) out.headers.set(k, v);
  return out;
}

// Only same-site page paths (e.g. "/admin") are accepted as a return destination.
const safeNext = (next) => (next && /^\/[a-z]*$/.test(next) ? next : '/');

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/auth') {
      // Signed out: the Yondr Google sign-in (auth.overyondrdev.com), which returns here with the yondr_session
      // cookie. Signed in: on to the page they asked for.
      const user = await currentUser(request, env);
      const location = user ? new URL(safeNext(url.searchParams.get('next')), url).toString() : loginUrl(request);
      return withHeaders(new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store' } }));
    }
    if (url.pathname === '/signin') {
      // The old email-code sign-in page is gone; old links and bookmarks go through /auth.
      const next = safeNext(url.searchParams.get('next'));
      return withHeaders(Response.redirect(new URL('/auth' + (next === '/' ? '' : '?next=' + encodeURIComponent(next)), url), 302));
    }
    let res;
    if (url.pathname.startsWith('/api/')) res = await handleApi(request, env, url.pathname.slice(5));
    else if (PROTECTED.has(url.pathname) && !(await currentUser(request, env))) {
      // Straight to the Yondr sign-in page (auth.overyondrdev.com) via /auth.
      const next = url.pathname === '/' ? '' : '?next=' + encodeURIComponent(url.pathname);
      return withHeaders(Response.redirect(new URL('/auth' + next, url), 302));
    } else {
      res = serveStatic(request, url.pathname);
      if (!res) return withHeaders(Response.redirect(new URL('/', url), 302));
    }
    return withHeaders(res);
  },
};
