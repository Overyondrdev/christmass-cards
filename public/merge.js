// Merge fields for "Send the card to a list" (/admin/send): {first name}, {full name} and {school or company} in the
// subject, message and sign-off, filled in per person from the list. Plain functions, no DOM; tests in
// test/send.test.mjs. Values are plain text: the email builder (holiday-email.js) escapes them for HTML and gmail.js
// encodes the subject, so a list value can never become markup. Tokens inside a value are never expanded (one pass).
//
// Missing values read naturally instead of leaving a gap or a "{…}":
//   no school or company: "the team at {school or company}" / "everyone at …" → "your team"; "at/from/with {…}" is
//                         dropped; anywhere else → "your team"
//   no first name:        "Dear {first name}," → "Hello,"; ", {first name}" and "{first name}, " are dropped; else ""
//   no full name:         like the first name

export const TOKENS = { first: '{first name}', full: '{full name}', org: '{school or company}' };
/** The insert buttons on the page: label → token. */
export const INSERTS = [['First name', TOKENS.first], ['Full name', TOKENS.full], ['School or company', TOKENS.org]];
export const ORG_FALLBACK = 'your team';

const TOKEN = /\{\s*(first name|full name|school or company)\s*\}/gi;
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f{}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** Does this text use the school-or-company field? */
export const usesOrg = (...texts) => texts.some((t) => /\{\s*school or company\s*\}/i.test(String(t ?? '')));

/** Rewrite the phrases around a field that has no value for this person, before the single fill-in pass. */
function fallbacks(text, { first, full, org }) {
  let t = String(text ?? '');
  if (!org) {
    t = t.replace(/\b(?:everyone|all of you|the team|the whole team|all your colleagues|your colleagues|the people|everybody) at \{\s*school or company\s*\}/gi, ORG_FALLBACK)
      .replace(/[ \t]*\b(?:at|from|with) \{\s*school or company\s*\}/gi, '');
  }
  for (const [name, value] of [['first name', first], ['full name', full]]) {
    if (value) continue;
    const tok = `\\{\\s*${name}\\s*\\}`;
    t = t.replace(new RegExp(`\\bDear ${tok}`, 'gi'), 'Hello')
      .replace(new RegExp(`,[ \\t]*${tok}`, 'gi'), '')
      .replace(new RegExp(`(^|[\\n.!?][ \\t]*)${tok},?[ \\t]*(\\p{L})`, 'giu'), (m, lead, ch) => lead + ch.toUpperCase());
  }
  return t;
}

/**
 * Fill in the merge fields of `text` for one recipient ({ name, first, company }). Missing values use the natural
 * fallbacks above; the result never contains a "{…}" field.
 */
export function merge(text, r = {}) {
  const v = { first: clean(r.first, 60), full: clean(r.name, 120), org: clean(r.company, 120) };
  const filled = fallbacks(text, v).replace(TOKEN, (_, k) => {
    const key = k.toLowerCase();
    if (key === 'first name') return v.first;
    if (key === 'full name') return v.full || v.first;
    return v.org || ORG_FALLBACK;
  });
  return filled.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.!?;:])/g, '$1');
}

/** Insert `token` into a text field's value at the cursor: { value, caret }. Adds spaces so it doesn't touch words. */
export function insertAt(value, start, end, token) {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const pre = before && !/\s$/.test(before) ? ' ' : '';
  const post = after && !/^[\s,.!?;:]/.test(after) ? ' ' : '';
  const out = before + pre + token + post + after;
  return { value: out, caret: (before + pre + token + post).length };
}

/** The list page's default message: the staff wording, plus "to you and the team at {school or company}". */
export function listMessage() {
  return 'As the year comes to a close, we wanted to send you something a little different: a digital holiday card from all of us at Yondr to you and the team at {school or company}. Open it when you have a quiet minute.\n\nThank you for being part of our year. Wishing you a restful holiday season and a happy new year.';
}
