// The digital holiday card: the ONLY public (no sign-in) part of this Worker.
//   /holiday                    the card (card/index.html)
//   /holiday/<file>             its files, plus the email GIF, poster and MP4
//   /holiday-preview[/<file>]   the testing address: 301 to the same path under /holiday
// Static files only, from the ASSETS binding (directory card/ in wrangler.jsonc). No app data, no API, no cookies
// read; the only thing looked up is the "retired" switch (Settings), which turns the card into a short
// "this card has ended" page after the holidays. Exactly the paths below are public; anything else falls through to
// the normal sign-in gate in src/index.js.
import CARD_BUNDLE from './card.generated.js';
import { retryRead } from './resilience.js';

export const CARD_PATH = '/holiday';
export const OLD_CARD_PATH = '/holiday-preview';
// Default public address of the card. Override with the CARD_PUBLIC_URL var (e.g. the final holiday.overyondr.com
// address) without code changes. No trailing slash.
export const DEFAULT_CARD_URL = 'https://cards.overyondrdev.com/holiday';
export const CARD_FILES = new Set([
  'card.css', 'card.js', 'inter-tight-600.woff2', 'fraunces-500.woff2', 'base.png', 'signoff.png', 'flap.webp', 'flapback.webp', 'flapinner.webp',
  'frontclosed.webp', 'insert1.jpg', 'insert2.jpg', 'yondr-holiday.gif', 'yondr-holiday.jpg', 'yondr-holiday.mp4',
]);
export const MEDIA = { gif: 'yondr-holiday.gif', poster: 'yondr-holiday.jpg', mp4: 'yondr-holiday.mp4' };

export function cardUrl(env) {
  let v = String((env && env.CARD_PUBLIC_URL) || '').trim();
  while (v.endsWith('/')) v = v.slice(0, -1);
  // https only (http://localhost for local development).
  return /^(?:https:\/\/|http:\/\/localhost[:/])[^\s"'<>]+$/.test(v) ? v : DEFAULT_CARD_URL;
}
export function cardLinks(env) {
  const url = cardUrl(env);
  return { url, gif: `${url}/${MEDIA.gif}`, poster: `${url}/${MEDIA.poster}`, mp4: `${url}/${MEDIA.mp4}` };
}

/** The asset file a public card path maps to ('index.html' for the card itself), or null if it isn't public. */
export function cardFile(pathname, base = CARD_PATH) {
  if (pathname === base || pathname === base + '/') return 'index.html';
  if (!pathname.startsWith(base + '/')) return null;
  const name = pathname.slice(base.length + 1);
  return CARD_FILES.has(name) ? name : null;
}
/** The /holiday address for an old /holiday-preview path (exact public paths only), else null. */
export function oldCardRedirect(pathname) {
  const f = cardFile(pathname, OLD_CARD_PATH);
  return f ? CARD_PATH + (f === 'index.html' ? '' : '/' + f) : null;
}

// After the holidays (Settings → "Retire the digital card"): the card and its files are replaced by this page.
// Nothing is deleted; turning the switch off brings the card back.
const ENDED = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>Happy Holidays from Yondr</title><style>html,body{height:100%;margin:0}body{display:flex;align-items:center;justify-content:center;background:#0b0c0e;color:#eceee8;font:17px/1.5 "Helvetica Neue",Helvetica,Arial,sans-serif;text-align:center;padding:24px;box-sizing:border-box}h1{font-weight:400;font-size:clamp(26px,6vw,36px);margin:0 0 8px}p{margin:0;color:rgba(236,238,232,.6)}</style></head><body><main><h1>This holiday card has ended.</h1><p>Thank you for opening it. Happy new year from Yondr.</p></main></body></html>`;
export function cardEnded(request, file) {
  if (file !== 'index.html') return new Response('Gone', { status: 410, headers: { ...CARD_HEADERS, 'cache-control': 'no-store' } });
  return new Response(request.method === 'HEAD' ? null : ENDED, { status: 410, headers: { ...CARD_HEADERS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, no-transform' } });
}

const CARD_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'cross-origin', // email clients and link previews load the GIF and poster
  // Self only. Inline styles are needed by the card's own markup (style attributes); no inline script, no
  // connections anywhere, not framable.
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self'; connect-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};
const TYPES = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  woff2: 'font/woff2', png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', gif: 'image/gif', mp4: 'video/mp4',
};

// Where the card's files come from: the ASSETS binding (production, and any Workers Builds deploy). A staging deploy from
// a Claude cloud session can't upload static assets, so scripts/deploy-staging.mjs bundles the card's own files into the
// Worker instead (src/card.generated.js) and sends the two big email files (GIF, MP4) to the identical public copies on
// the live card. Production always has ASSETS, so this never runs there.
export const LIVE_CARD_URL = DEFAULT_CARD_URL;
const bundleBytes = new Map();
export function cardAssets(env, bundle = CARD_BUNDLE) {
  if (env.ASSETS) return env.ASSETS;
  if (!bundle) return null;
  return {
    async fetch(req) {
      const name = new URL(req.url).pathname.slice(1);
      const f = bundle[name];
      if (!f) return [MEDIA.gif, MEDIA.mp4].includes(name)
        ? new Response(null, { status: 302, headers: { location: `${LIVE_CARD_URL}/${name}` } })
        : new Response('Not found', { status: 404 });
      if (!bundleBytes.has(f.etag)) bundleBytes.set(f.etag, Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)));
      return new Response(req.method === 'HEAD' ? null : bundleBytes.get(f.etag), { headers: { etag: `"${f.etag}"` } });
    },
  };
}

export async function serveCard(request, env, file) {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD', ...CARD_HEADERS } });
  }
  const assets = cardAssets(env);
  if (!assets) return new Response('Not found', { status: 404, headers: CARD_HEADERS });
  // Ask the static-assets binding for the file only (no query, no cookies, no other request headers except
  // the ones needed for ranges and revalidation).
  const fwd = new Headers();
  for (const h of ['range', 'if-none-match', 'if-modified-since']) if (request.headers.get(h) && file !== 'index.html') fwd.set(h, request.headers.get(h));
  // Only GET/HEAD reach here, so a brief failure of the static-assets binding (a throw or a 5xx) is retried.
  const res = await retryRead(async () => {
    const r = await assets.fetch(new Request(new URL('/' + file, url.origin), { method: request.method, headers: fwd }));
    if (r.status >= 500) throw new Error(`card asset ${file}: ${r.status}`);
    return r;
  });
  if (res.status === 404) return new Response('Not found', { status: 404, headers: CARD_HEADERS });
  const ext = file.split('.').pop();
  if (res.status === 302) return new Response(null, { status: 302, headers: { ...CARD_HEADERS, location: res.headers.get('location'), 'cache-control': 'public, max-age=3600' } });
  const headers = new Headers(res.headers);
  headers.set('content-type', TYPES[ext]);
  for (const [k, v] of Object.entries(CARD_HEADERS)) headers.set(k, v);
  headers.delete('set-cookie');
  if (file === 'index.html') {
    // Link-preview tags need the card's absolute address: one config value (CARD_PUBLIC_URL).
    const html = (await res.text()).replaceAll('__CARD_URL__', cardUrl(env));
    // no-transform: Cloudflare must not inject its analytics beacon, which this CSP blocks (a console error for every
    // visitor) and which the card doesn't want anyway.
    headers.set('cache-control', 'public, max-age=300, no-transform');
    headers.delete('content-length');
    headers.delete('etag');
    return new Response(request.method === 'HEAD' ? null : html, { status: 200, headers });
  }
  // Media and the card's own files change rarely; a new card would get new file names.
  headers.set('cache-control', ['css', 'js'].includes(ext) ? 'public, max-age=3600' : 'public, max-age=604800');
  if (url.searchParams.has('download') && (ext === 'gif' || ext === 'mp4')) {
    headers.set('content-disposition', `attachment; filename="${ext === 'gif' ? 'yondr-holiday-card.gif' : 'yondr-holiday-card.mp4'}"`);
  }
  return new Response(res.body, { status: res.status, headers });
}
