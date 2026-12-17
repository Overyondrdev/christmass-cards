// Google sign-in for Gmail drafts, in the browser only: Google Identity Services' token client
// (https://accounts.google.com/gsi/client) gives a short-lived access token with the gmail.compose scope for the
// person's OWN Google account. The token stays in this page's memory (never stored, never sent to our server) and is
// used only to call the Gmail API directly (gmail.js). The client ID is GOOGLE_GMAIL_CLIENT_ID (wrangler.jsonc, not
// secret), served by /api/me as `gmailClientId`; without it the draft buttons say drafts aren't set up yet.
import { GMAIL_SCOPE } from './gmail.js';

const GIS_URL = 'https://accounts.google.com/gsi/client';
let loading = null;

/** Load the Google script once (on page load, so the click that asks for the token can open Google's popup). */
export function loadGoogle() {
  if (window.google && window.google.accounts && window.google.accounts.oauth2) return Promise.resolve();
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = GIS_URL;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { loading = null; reject(new Error('Google sign-in couldn’t load')); };
      document.head.append(s);
    });
  }
  return loading;
}

const MESSAGES = {
  popup_closed: 'The Google window was closed before you allowed Gmail drafts.',
  popup_failed_to_open: 'Your browser blocked the Google window. Allow pop-ups for this site and try again.',
  access_denied: 'Gmail drafts need your permission. Nothing was created.',
  scope: 'Tick the Gmail permission in the Google window so we can save the drafts.',
};
export const authMessage = (code) => MESSAGES[code] || 'Google sign-in didn’t finish. Please try again.';

/**
 * A token source for one person. Call `get()` straight from a click (Google opens its window only on a click).
 * Resolves to an access token; rejects with an Error whose `code` is popup_closed, access_denied, scope, …
 * Options (the list page, /admin/send): `scopes` (default: gmail.compose only), `prompt` for the first request
 * ('select_account' shows Google's account chooser, so a shared Yondr mailbox can be picked with "Use another
 * account"). `get({ prompt: 'select_account' })` asks again for a different account.
 */
export function gmailToken(clientId, hint = '', { scopes = [GMAIL_SCOPE], prompt: firstPrompt = '' } = {}) {
  let client = null;
  let token = '';
  let expires = 0;
  let pending = null;
  let asked = false;
  const settle = (fn, v) => { const p = pending; pending = null; if (p) p[fn](v); };
  const fail = (code) => { const e = new Error(authMessage(code)); e.code = code; settle('reject', e); };
  return {
    get({ prompt } = {}) {
      if (prompt) { token = ''; expires = 0; }
      if (token && Date.now() < expires - 60_000) return Promise.resolve(token);
      const oauth2 = window.google && window.google.accounts && window.google.accounts.oauth2;
      if (!oauth2) return loadGoogle().then(() => Promise.reject(Object.assign(new Error('Google sign-in is ready now. Click again.'), { code: 'retry' })));
      if (!client) {
        client = oauth2.initTokenClient({
          client_id: clientId,
          scope: scopes.join(' '),
          hint,
          callback: (r) => {
            if (!r || r.error) return fail((r && r.error) || 'unknown');
            if (oauth2.hasGrantedAllScopes && !oauth2.hasGrantedAllScopes(r, ...scopes)) return fail('scope');
            token = r.access_token;
            expires = Date.now() + (Number(r.expires_in) || 3600) * 1000;
            settle('resolve', token);
          },
          error_callback: (e) => fail((e && e.type) || 'unknown'),
        });
      }
      if (pending) fail('popup_closed'); // an earlier request that never came back
      const ask = prompt ?? (asked ? '' : firstPrompt);
      asked = true;
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
        client.requestAccessToken({ prompt: ask });
      });
    },
    /** Forget the token (e.g. Gmail said it expired), so the next click asks Google again. */
    forget() { token = ''; expires = 0; },
  };
}
