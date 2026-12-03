// "Registration is closed" page: thank-you with the person's own count, and sending the digital holiday card from
// their own email (copy a ready-made email, open Gmail, paste). Served at /closed-preview, and at / once registration
// has closed (src/index.js). The card's public address comes from the API (CARD_PUBLIC_URL), never hard-coded here.
import { api, esc, $, toast } from './shared.js';
import { buildEmail, defaultMessage, defaultSignoff, nameFromEmail, personalUrl, gmailComposeUrl, SUBJECT } from './holiday-email.js';

const state = { me: null, name: '' };

// The person's name from the Yondr directory (same source as the people picker); their email name otherwise.
async function directoryName(email) {
  try {
    const r = await fetch('https://auth.overyondrdev.com/api/people/lookup?emails=' + encodeURIComponent(email), { credentials: 'include', headers: { accept: 'application/json' } });
    if (r.ok) {
      const p = ((await r.json()).people || []).find((x) => x.email && x.email.toLowerCase() === email && x.name);
      if (p) return p.name;
    }
  } catch { /* directory unavailable: fall back */ }
  return nameFromEmail(email);
}

const fields = () => ({ greeting: $('[data-greeting]').value, message: $('[data-message]').value, signoff: $('[data-signoff]').value });
function email() {
  const c = state.me.card;
  return buildEmail({ ...fields(), cardUrl: personalUrl(c.url, state.name), gifUrl: c.gif });
}
function render() {
  $('[data-preview]').innerHTML = email().html; // built from escaped values only (holiday-email.js)
}

async function copyCard() {
  const { html, text } = email();
  try {
    if (!window.ClipboardItem || !navigator.clipboard || !navigator.clipboard.write) throw new Error('no rich clipboard');
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
  } catch {
    // Older browsers: copy the rendered preview as a selection (keeps the formatting), else plain text.
    if (!copySelection($('[data-preview]'))) {
      try { await navigator.clipboard.writeText(text); } catch { return toast('Couldn’t copy. Select the preview and copy it instead.', { bad: true }); }
    }
  }
  toast('Copied — paste it into a new email');
}
function copySelection(el) {
  try {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    const ok = document.execCommand('copy');
    sel.removeAllRanges();
    return ok;
  } catch { return false; }
}
async function copyLink() {
  try { await navigator.clipboard.writeText(state.me.card.url); toast('Link copied'); }
  catch { toast('Couldn’t copy. The link is ' + state.me.card.url, { bad: true, ms: 10000 }); }
}

function setupSignout(via) {
  const b = $('[data-signout]');
  if (via === 'dev') return;
  b.hidden = false;
  b.onclick = () => { location.href = 'https://auth.overyondrdev.com/logout?return=' + encodeURIComponent(location.origin + '/'); };
}

async function boot() {
  $('[data-year]').textContent = 'Christmas ' + new Date().getFullYear();
  const me = await api('me');
  if (!me.ok) { $('[data-count]').textContent = me.data.error || 'We couldn’t load the page. Please refresh.'; return; }
  state.me = me.data;
  const s = me.data.settings;
  $('[data-who]').textContent = me.data.email;
  if (me.data.isAdmin) { $('[data-admin]').hidden = false; $('[data-admin-note]').hidden = false; }
  if (location.pathname === '/closed-preview' && !s.registrationClosed) $('[data-preview-note]').hidden = false;
  setupSignout(me.data.via);
  const n = me.data.count;
  $('[data-count]').innerHTML = n
    ? `You added <b>${esc(n)}</b> client${n === 1 ? '' : 's'}. Thank you!`
    : 'You didn’t add any clients this year, and that’s fine. You can still send the digital card below.';
  if (!n) $('[data-list-link]').parentElement.hidden = !me.data.isAdmin;

  if (s.cardRetired) {
    // After the holidays (Settings → "Retire the digital card"): a plain "closed" page; the data stays for admins.
    $('[data-send]').hidden = true;
    $('.skip').hidden = true;
    $('.lede').textContent = 'Thank you for sharing your clients’ addresses. The card list is closed for this year.';
    return;
  }
  const c = me.data.card;
  $('[data-dl-gif]').href = c.gif + '?download';
  $('[data-dl-mp4]').href = c.mp4 + '?download';
  $('[data-gmail]').href = gmailComposeUrl(SUBJECT);
  $('[data-subject]').textContent = SUBJECT;

  state.name = nameFromEmail(me.data.email);
  $('[data-message]').value = defaultMessage();
  $('[data-signoff]').value = defaultSignoff(state.name);
  render();
  // Buttons work straight away; the directory lookup below can be slow and must never hold them up.
  $('[data-form]').addEventListener('input', render);
  $('[data-form]').addEventListener('submit', (e) => e.preventDefault());
  $('[data-reset]').onclick = () => { $('[data-message]').value = defaultMessage(); $('[data-signoff]').value = defaultSignoff(state.name); render(); };
  $('[data-copy-card]').onclick = copyCard;
  $('[data-copy-link]').onclick = copyLink;
  // Better name from the directory, unless they already changed the sign-off.
  const name = await directoryName(me.data.email);
  if (name && name !== state.name) {
    const untouched = $('[data-signoff]').value === defaultSignoff(state.name);
    state.name = name;
    if (untouched) $('[data-signoff]').value = defaultSignoff(name);
    render();
  }
}
boot();
