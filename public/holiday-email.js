// The email a colleague sends from their own Gmail or Outlook with the digital holiday card (pasted, a Gmail compose
// link, or a Gmail draft built by gmail.js).
// Plain functions, no DOM: the closed page (closed.js) and the tests (test/holiday.test.mjs) use them.
// Simple inline-styled HTML (no tables, no classes): pastes cleanly into Gmail and Outlook on the web.
export const SUBJECT = 'Happy holidays from Yondr';
export const MAX = { greeting: 60, message: 1200, signoff: 200, subject: 150 };
/** The polite opt-out line under list emails (Send the card to a list). No tracking: a reply is the whole mechanism. */
export const OPT_OUT_LINE = 'Don’t want holiday cards from Yondr? Reply and let us know.';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (s, n) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, n);
// Only https addresses (http://localhost in local development) are put into links and images.
const safeUrl = (u) => (/^(?:https:\/\/|http:\/\/localhost[:/])[^\s"'<>]+$/.test(String(u || '')) ? String(u) : '');

export function defaultMessage() {
  return 'As the year comes to a close, we wanted to send you something a little different: a digital holiday card from all of us at Yondr. Open it when you have a quiet minute.\n\nThank you for being part of our year. Wishing you a restful holiday season and a happy new year.';
}
export const defaultSignoff = (name) => `Warm wishes,\n${String(name || '').trim()}`.trim();

/** "jane.doe@overyondr.com" → "Jane Doe" (when the directory doesn't know the person). */
export function nameFromEmail(email) {
  const local = String(email || '').split('@')[0];
  return local.split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/**
 * The card link, optionally with "From <name> at Yondr" (?from=, max 60 characters) and "For <first name>" (?to=, max
 * 40 characters) shown on the card. The card writes both as text only (card/card.js).
 */
export function personalUrl(cardUrl, from, to = '') {
  const base = safeUrl(cardUrl);
  if (!base) return '';
  const one = (v, n) => clean(v, 200).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
  const q = new URLSearchParams();
  if (one(from, 60)) q.set('from', one(from, 60));
  if (one(to, 40)) q.set('to', one(to, 40));
  const qs = q.toString().replace(/\+/g, '%20');
  return qs ? `${base}?${qs}` : base;
}

const paras = (text) => clean(text, MAX.message).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
const P = 'margin:0 0 16px;';

/**
 * { greeting, message, signoff, cardUrl, gifUrl } → { html, text, intro, outro }.
 * greeting: the recipient's first name ("Dear <name>,"), optional; hello: the greeting without a name (the list page
 * uses "Hello"; staff emails have none). footer: a small line under the sign-off (the list
 * page uses OPT_OUT_LINE; staff's own emails have none). Every value is escaped.
 */
export function buildEmail({ greeting = '', message = '', signoff = '', cardUrl = '', gifUrl = '', footer = '', hello = '' } = {}) {
  const name = clean(greeting, MAX.greeting).replace(/\s+/g, ' ').trim();
  const hi = name ? `Dear ${name},` : clean(hello, 40).replace(/\s+/g, ' ').trim() ? `${clean(hello, 40).replace(/\s+/g, ' ').trim()},` : '';
  const body = paras(message);
  const sign = clean(signoff, MAX.signoff).split('\n').map((l) => l.trim()).filter(Boolean);
  const link = safeUrl(cardUrl);
  const gif = safeUrl(gifUrl);
  const foot = clean(footer, 200).replace(/\s+/g, ' ').trim();
  const html = [
    '<div style="max-width:600px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#1e1e1e;">',
    hi ? `<p style="${P}">${esc(hi)}</p>` : '',
    ...body.map((p) => `<p style="${P}">${esc(p).replace(/\n/g, '<br>')}</p>`),
    link && gif ? `<p style="${P}"><a href="${esc(link)}" style="text-decoration:none;"><img src="${esc(gif)}" width="600" alt="Happy holidays from Yondr. Open your card." style="display:block;width:100%;max-width:600px;height:auto;border:0;border-radius:8px;"></a></p>` : '',
    link ? `<p style="margin:0 0 24px;"><a href="${esc(link)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#1c300b;color:#f4f9d1;font-weight:bold;text-decoration:none;">Open your card</a></p>` : '',
    sign.length ? `<p style="${P}">${sign.map(esc).join('<br>')}</p>` : '',
    foot ? `<p style="margin:24px 0 0;padding-top:12px;border-top:1px solid #e3e3e3;font-size:13px;line-height:1.4;color:#6b6b6b;">${esc(foot)}</p>` : '',
    '</div>',
  ].filter(Boolean).join('');
  // intro (greeting + message) and outro (card link + sign-off): the Gmail compose link shortens only the intro.
  const intro = [hi, ...body].filter(Boolean).join('\n\n');
  const outro = [link ? `Open your card: ${link}` : '', sign.join('\n'), foot ? `--\n${foot}` : ''].filter(Boolean).join('\n\n');
  const text = [intro, outro].filter(Boolean).join('\n\n');
  return { html, text, intro, outro };
}

export const gmailComposeUrl = (subject = SUBJECT) => 'https://mail.google.com/mail/?view=cm&fs=1&su=' + encodeURIComponent(subject);
