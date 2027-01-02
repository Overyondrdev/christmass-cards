// Yondr Christmas cards (cards.overyondrdev.com). The only way in is the shared Yondr Google sign-in
// (auth.overyondrdev.com, checked in src/auth.js); Cloudflare Access is Bypass for this host.
//   /        the staff page: add clients one by one or upload a list, see and edit your own
//   /admin   the card team's view: everyone's clients, who added them, export, settings
//   /admin/send  "Send the card to a list" (admins; the page checks, the API enforces): upload a list, preview, test,
//            send from a Gmail mailbox with the admin's own Google token in the browser (public/send.js, src/send.js)
//   /auth    sends signed-out people to the Yondr sign-in, then back to the page they wanted
//   /signin  old sign-in link, kept as a redirect to /auth for bookmarks
//   /api/*   JSON API (src/api.js); 401 when signed out
//   /api/ops/health  Yondr Ops' deep health check: token-only (X-Ops-Token = the OPS_HEALTH_TOKEN secret), no session,
//            { ok, db_ms } only (src/ops-health.js); otherwise 401
//   /closed-preview  the "registration is closed / send the digital card" page (signed in). Once registration
//            closes (Settings → "Registration closes at", or "Close the list") it is also what / shows; the
//            add-clients page stays at /list (read-only for staff, full access for admins).
//   /fonts/205tf-*  the licensed brand fonts (Exposure, Milling) from R2 for the staff pages and /admin, signed in
//            only, same-origin only (./yondr-fonts.js). Never on the public card. /fonts/<OFL font> stay as they were.
//   /holiday the public digital card (src/holiday.js): the ONLY paths served without sign-in (plus the old
//            /holiday-preview testing address, which redirects there). "Retire the digital card" in Settings
//            turns it into a "this card has ended" page and the staff home into a plain "closed" page; /admin,
//            the exports and all data are unaffected.
import { loginUrl } from './yondr-session.js';
import { handleApi } from './api.js';
import { currentUser } from './auth.js';
import FILES from './static.generated.js';
import { cardFile, serveCard, cardUrl, oldCardRedirect, cardEnded } from './holiday.js';
import { registrationState } from './api.js';
import { ensureSchemaSoft } from './schema.js';
import { retryRead } from './resilience.js';
import { isStaging, stagingRoute, withRibbon } from './staging.js';
import { OPS_HEALTH_PATH, opsHealth } from './ops-health.js';
import { serveFont } from './yondr-fonts.js';

/**
 * Does the browser's If-None-Match name this ETag? Cloudflare turns a strong ETag into a weak one (W/"…") when it
 * compresses a response, and the browser sends that back, so compare without the W/ (RFC 9110 weak comparison; a list
 * or * allowed). An exact string match never matched a compressed file: every revalidation downloaded it again.
 */
export function etagMatches(header, etag) {
  if (!header || !etag) return false;
  const bare = (t) => t.trim().replace(/^W\//, '');
  return header.split(',').some((t) => t.trim() === '*' || bare(t) === bare(etag));
}


const PAGES = { '/': '/index.html', '/list': '/index.html', '/admin': '/admin.html', '/admin/': '/admin.html', '/closed-preview': '/closed.html', '/admin/send': '/send.html' };
const PROTECTED = new Set(['/', '/list', '/admin', '/admin/', '/index.html', '/admin.html', '/closed-preview', '/closed.html', '/admin/send', '/send.html', '/yondr-type.css']);
// The licensed brand fonts (205TF): signed in only, from R2 (handbook 13 "Brand type"); the OFL fonts in public/fonts are not.
const LICENSED_FONT = /^\/fonts\/205tf-/;
const bytes = new Map();
function serveStatic(request, path) {
  const f = FILES[PAGES[path] || path];
  if (!f) return null;
  const headers = { 'content-type': f.type, etag: `"${f.etag}"`,
    'cache-control': f.type.startsWith('text/html') ? 'no-cache' : f.type.startsWith('font/') ? 'public, max-age=31536000, immutable' : 'public, max-age=300' };
  if (etagMatches(request.headers.get('if-none-match'), headers.etag)) return new Response(null, { status: 304, headers });
  if (!bytes.has(f.etag)) bytes.set(f.etag, Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)));
  return new Response(request.method === 'HEAD' ? null : bytes.get(f.etag), { headers });
}

export const securityFor = (env) => {
  // The send-the-card page previews the email, which shows the GIF from the card's public address.
  let card = '';
  try { const o = new URL(cardUrl(env)).origin; if (o !== 'https://cards.overyondrdev.com') card = ' ' + o; } catch { /* default */ }
  return { ...SECURITY, 'Content-Security-Policy': SECURITY['Content-Security-Policy'].replace("img-src 'self' data: blob:", "img-src 'self' data: blob:" + card) };
};
const SECURITY = {
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  // auth.overyondrdev.com: the people picker and directory names. feedback.overyondrdev.com: the feedback widget on the
  // staff pages (never on the public card, which has its own policy in src/holiday.js).
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https://feedback.overyondrdev.com; style-src 'self' 'unsafe-inline'; script-src 'self' https://auth.overyondrdev.com https://feedback.overyondrdev.com; connect-src 'self' https://auth.overyondrdev.com https://feedback.overyondrdev.com; font-src 'self' https://feedback.overyondrdev.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
};

// The closed page (send the digital card) and the list page (/admin/send) only: Google Identity Services for the Gmail-drafts token
// (accounts.google.com/gsi: script, its popup/iframe, its styles) and the Gmail API (gmail.googleapis.com), which
// the browser calls directly with the person's own short-lived token. Every other page keeps the policy above.
export function withGmailCsp(csp) {
  return csp
    .replace("script-src 'self'", "script-src 'self' https://accounts.google.com/gsi/client")
    .replace("connect-src 'self'", "connect-src 'self' https://accounts.google.com/gsi/ https://gmail.googleapis.com")
    .replace("style-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style")
    .replace("frame-ancestors 'none'", "frame-src https://accounts.google.com/gsi/; frame-ancestors 'none'");
}
const GMAIL_PAGES = new Set(['/closed.html', '/send.html']);

let headersFor = SECURITY;
function withHeaders(res, gmail = false) {
  const out = new Response(res.body, res); // copy: redirect responses have immutable headers
  for (const [k, v] of Object.entries(headersFor)) out.headers.set(k, v);
  if (gmail) out.headers.set('Content-Security-Policy', withGmailCsp(headersFor['Content-Security-Policy']));
  return out;
}

// Only same-site page paths (e.g. "/admin", "/admin/send") are accepted as a return destination.
const safeNext = (next) => (next && /^\/[a-z]*(?:\/[a-z]+)?$/.test(next) ? next : '/');

// "Retire the digital card" (Settings). Any problem reading it = not retired (the card is static and harmless).
async function cardRetired(env) {
  if (!env.DB) return false;
  try {
    await ensureSchemaSoft(env.DB);
    return (await retryRead(() => registrationState(env.DB))).cardRetired;
  } catch (e) {
    console.error(e);
    return false;
  }
}

// Closed by the time setting or the "Close the list" switch. Any problem reading it = not closed (current page).
async function registrationClosed(env) {
  if (!env.DB) return false;
  try {
    await ensureSchemaSoft(env.DB);
    return (await retryRead(() => registrationState(env.DB))).registrationClosed;
  } catch (e) {
    console.error(e);
    return false;
  }
}

// The last line of defence: an unexpected error is a calm page with "Try again", never the runtime's bare error page.
const ERROR_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>Please try again · Yondr</title><style>html,body{height:100%;margin:0}body{display:flex;align-items:center;justify-content:center;background:#f4f1ea;color:#13281f;font:17px/1.5 "Helvetica Neue",Helvetica,Arial,sans-serif;text-align:center;padding:16px;box-sizing:border-box}
main{max-width:28rem}h1{font-weight:500;font-size:clamp(24px,6vw,32px);margin:0 0 8px}a{display:inline-block;margin-top:16px;padding:10px 20px;border-radius:999px;background:#13281f;color:#fff;text-decoration:none}a:focus-visible{outline:3px solid #a3b18a;outline-offset:2px}</style></head>
<body><main><h1>Something went wrong for a moment</h1><p>Nothing has been lost. Please try again in a few seconds.</p><a href="">Try again</a></main></body></html>`;
export function errorResponse(request) {
  const path = new URL(request.url).pathname;
  const headers = { 'cache-control': 'no-store', 'retry-after': '2', 'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff' };
  if (path.startsWith('/api/') || (request.method !== 'GET' && request.method !== 'HEAD'))
    return new Response(JSON.stringify({ error: 'Something went wrong. Please try again.' }), { status: 500, headers: { ...headers, 'content-type': 'application/json; charset=utf-8' } });
  return new Response(request.method === 'HEAD' ? null : ERROR_PAGE, { status: 503, headers: { ...headers, 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" } });
}

export default {
  async fetch(request, env) {
    let res;
    try {
      res = await handle(request, env);
    } catch (e) {
      console.error('unhandled', request.method, new URL(request.url).pathname, e && (e.stack || e));
      res = errorResponse(request);
    }
    // Staging only: the "STAGING · test data" ribbon on every page.
    return isStaging(env) ? withRibbon(res) : res;
  },
};

async function handle(request, env) {
    const url = new URL(request.url);
    // The public digital card: exact paths only (src/holiday.js), static files, its own strict headers.
    const card = cardFile(url.pathname);
    if (card) return (await cardRetired(env)) ? cardEnded(request, card) : serveCard(request, env, card);
    const moved = oldCardRedirect(url.pathname);
    if (moved) return new Response(null, { status: 301, headers: { location: moved + url.search, 'cache-control': 'public, max-age=3600', 'x-robots-tag': 'noindex, nofollow' } });
    headersFor = securityFor(env);
    // Yondr Ops' token-only deep health check (src/ops-health.js): no session, 401 without the right token.
    if (url.pathname === OPS_HEALTH_PATH) return withHeaders(await opsHealth(request, env));
    // The staging twin's tools (test sign-in, reset, open/closed/retired). A plain 404 in production: src/staging.js.
    if (url.pathname === '/__staging' || url.pathname.startsWith('/__staging/')) {
      const who = await currentUser(request, env);
      return withHeaders(await stagingRoute(request, env, url, who ? who.email : null));
    }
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
    let user = null;
    if (LICENSED_FONT.test(url.pathname)) {
      // The brand fonts: only after the sign-in, same-origin (no CORS); never public, never a download.
      user = await currentUser(request, env);
      if (!user) return withHeaders(new Response(null, { status: request.method === 'GET' || request.method === 'HEAD' ? 302 : 401, headers: { location: loginUrl(request), 'cache-control': 'no-store' } }));
      const font = await serveFont(request, env, { signedIn: true });
      return withHeaders(font || new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }));
    }
    if (url.pathname.startsWith('/api/')) res = await handleApi(request, env, url.pathname.slice(5));
    else if (PROTECTED.has(url.pathname) && !(user = await currentUser(request, env))) {
      // Straight to the Yondr sign-in page (auth.overyondrdev.com) via /auth.
      const next = url.pathname === '/' ? '' : '?next=' + encodeURIComponent(url.pathname);
      return withHeaders(Response.redirect(new URL('/auth' + next, url), 302));
    } else if (url.pathname === '/' && user && (await registrationClosed(env))) {
      // After registration closes, the staff home is the closed page (thank you + send the digital card).
      return withHeaders(serveStatic(request, '/closed-preview'), true);
    } else {
      res = serveStatic(request, url.pathname);
      if (!res) return withHeaders(Response.redirect(new URL('/', url), 302));
      return withHeaders(res, GMAIL_PAGES.has(PAGES[url.pathname] || url.pathname));
    }
    return withHeaders(res);
}
