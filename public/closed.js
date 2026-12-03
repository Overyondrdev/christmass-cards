// "Registration is closed" page: thank-you with the person's own count, and sending the digital holiday card from
// their own Gmail. Served at /closed-preview, and at / once registration has closed (src/index.js). The card's public
// address comes from the API (CARD_PUBLIC_URL), never hard-coded here.
//   - Pick a client (their own list; admins coming from /admin's "Send the card to these" get that filtered list)
//   - Save as Gmail draft: the full card (HTML) as a draft in their own Gmail (gmail.js + gmail-auth.js; needs
//     GOOGLE_GMAIL_CLIENT_ID), or Open Gmail (a compose link: plain text + the card link), or Copy card (paste)
//   - Send to many: one personalised draft per person (or one BCC draft), from ticked clients and pasted addresses
// Client data goes nowhere except into the person's own Gmail drafts; the Google token stays in this page's memory.
import { api, esc, $, $$, toast } from './shared.js';
import { buildEmail, defaultMessage, defaultSignoff, nameFromEmail, personalUrl, SUBJECT } from './holiday-email.js';
import { isEmail, parseRecipients, mergeRecipients, firstName, composeUrl, buildMime, createDrafts, draftLink, gmailAccount, formatAddress, DRAFT_CAP, BCC_CHUNK } from './gmail.js';
import { loadGoogle, gmailToken } from './gmail-auth.js';
import { applyFilters, filtersFromQuery } from './admin-filters.js';

const state = { me: null, name: '', clients: [], picked: null, gmail: null, account: '', selected: new Set(), done: new Set(), running: false, stop: false };
const NOT_SET_UP = 'Gmail drafts aren’t set up yet. Use Open Gmail or Copy card for now.';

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
function email(over = {}) {
  const c = state.me.card;
  return buildEmail({ ...fields(), ...over, cardUrl: personalUrl(c.url, state.name), gifUrl: c.gif });
}
const toValue = () => $('[data-to]').value.trim();
function render() {
  const e = email();
  $('[data-preview]').innerHTML = e.html; // built from escaped values only (holiday-email.js)
  const to = toValue();
  $('[data-gmail]').href = composeUrl({ to: isEmail(to) ? to : '', subject: SUBJECT, intro: e.intro, outro: e.outro });
  const bad = to && !isEmail(to);
  $('[data-email-field]').classList.toggle('bad', !!bad);
  $('[data-to-msg]').textContent = bad ? 'This doesn’t look like an email address.' : '';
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

// ------------------------------------------------------------------ clients (own list; admins: the filtered admin list)
async function loadClients() {
  const q = new URLSearchParams(location.search);
  const adminList = state.me.isAdmin && q.get('scope') === 'all';
  const r = await api(adminList ? 'clients?scope=all&archived=include' : 'clients');
  let items = (r.ok && r.data.items) || [];
  if (adminList) {
    items = applyFilters(items, filtersFromQuery(location.search)); // exactly what /admin showed
    const note = $('[data-scope-note]');
    note.hidden = false;
    note.innerHTML = `Using the clients you filtered in Admin: <b>${items.length}</b> client${items.length === 1 ? '' : 's'}. <a href="/admin${esc(location.search.replace(/([?&])scope=all&?/, '$1').replace(/[?&]$/, ''))}#clients">Back to Admin</a>`;
    $('[data-many-legend]').textContent = 'Tick clients from the admin list';
  }
  state.clients = items.map((c) => ({ id: c.id, name: c.name || '', company: c.company || '', email: isEmail(c.email) ? c.email.toLowerCase() : '' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

function clientPicker() {
  const sel = $('[data-client]');
  if (!state.clients.length) return;
  $('[data-client-field]').hidden = false;
  sel.insertAdjacentHTML('beforeend', state.clients.map((c) =>
    `<option value="${c.id}">${esc(c.name)}${c.company ? ' · ' + esc(c.company) : ''} — ${c.email ? esc(c.email) : 'no email on file'}</option>`).join(''));
  sel.onchange = () => {
    const c = state.clients.find((x) => String(x.id) === sel.value);
    state.picked = c || null;
    if (c) {
      $('[data-greeting]').value = firstName(c.name);
      $('[data-to]').value = c.email;
      if (!c.email) toast(`We don’t have an email for ${c.name}. Type it in, or use Copy card.`, { ms: 7000 });
    }
    render();
  };
}

// ------------------------------------------------------------------ Gmail drafts
function setupGmail() {
  const id = String(state.me.gmailClientId || '');
  const on = /^[\w.-]+\.apps\.googleusercontent\.com$/.test(id);
  if (!on) {
    $('[data-draft]').disabled = true;
    $('[data-draft-status]').innerHTML = `<p class="draft-note">${esc(NOT_SET_UP)}</p>`;
    $('[data-many-go]').disabled = true;
    return;
  }
  state.gmail = gmailToken(id, state.me.email);
  loadGoogle().catch(() => { /* retried on click */ });
}

function authProblem(stopped) {
  if (stopped === 'auth') { state.gmail.forget(); return 'Your Google sign-in for Gmail expired. Click again to continue.'; }
  if (stopped === 'permission') { state.gmail.forget(); return 'Gmail didn’t allow drafts for this account. Click again and allow Gmail in the Google window.'; }
  return '';
}

async function account(token) {
  if (!state.account) state.account = await gmailAccount(token);
  return state.account;
}

// Must start straight from the click: Google only opens its window on a click.
function saveDraft() {
  if (!state.gmail || state.running) return;
  const to = toValue();
  if (to && !isEmail(to)) { render(); $('[data-to]').focus(); return; }
  const status = $('[data-draft-status]');
  const btn = $('[data-draft]');
  const tokenP = state.gmail.get();
  btn.disabled = true;
  status.innerHTML = '<p class="draft-note">Saving the draft in your Gmail…</p>';
  (async () => {
    let token;
    try { token = await tokenP; } catch (e) { status.innerHTML = `<p class="draft-note bad">${esc(e.message)}</p>`; return; }
    const e = email();
    const name = state.picked && state.picked.email === to.toLowerCase() ? state.picked.name : '';
    const r = await createDrafts({ jobs: [{ key: 'one', raw: buildMime({ to: to ? [{ email: to, name }] : [], subject: SUBJECT, text: e.text, html: e.html }) }], token, gapMs: 0 });
    const problem = authProblem(r.stopped);
    if (problem || r.failed.length) { status.innerHTML = `<p class="draft-note bad">${esc(problem || 'Gmail couldn’t save the draft: ' + r.failed[0].error)}</p>`; return; }
    const acct = await account(token);
    status.innerHTML = `<p class="draft-note ok">Draft saved${acct ? ` in <b>${esc(acct)}</b>` : ''}${to ? ` to <b>${esc(to)}</b>` : ''}. Open it, check it and press Send.</p>
      <a class="btn btn-lichen" href="${esc(draftLink(acct, r.created[0].messageId))}" target="_blank" rel="noopener" data-open-draft>Open the draft in Gmail<span class="sr"> (opens in a new tab)</span></a>`;
    toast('Draft saved in Gmail');
  })().finally(() => { btn.disabled = false; });
}

// ------------------------------------------------------------------ send to many
function manyList() {
  const list = $('[data-many-list]');
  const q = $('[data-many-filter]').value.trim().toLowerCase();
  const shown = state.clients.filter((c) => !q || `${c.name} ${c.company} ${c.email}`.toLowerCase().includes(q));
  list.innerHTML = shown.map((c) => `<li class="${c.email ? '' : 'no-email'}"><label>
      <input type="checkbox" data-cid="${c.id}" ${c.email ? '' : 'disabled'} ${state.selected.has(c.id) ? 'checked' : ''} />
      <span><b>${esc(c.name)}</b>${c.company ? ` <span class="muted">· ${esc(c.company)}</span>` : ''}
      <small>${c.email ? esc(c.email) : 'No email on file'}${state.done.has(c.email) ? ' · <b class="done">Draft created</b>' : ''}</small></span></label></li>`).join('')
    || `<li class="empty">${state.clients.length ? 'No clients match.' : 'No clients in your list. Paste addresses instead.'}</li>`;
  const missing = state.clients.filter((c) => !c.email).length;
  $('[data-many-noemail]').textContent = missing ? `${missing} of your ${state.clients.length} clients ${missing === 1 ? 'has' : 'have'} no email on file, so they can’t be ticked. You can paste their addresses instead.` : '';
}

function recipients() {
  const ticked = state.clients.filter((c) => state.selected.has(c.id) && c.email).map((c) => ({ email: c.email, name: c.name }));
  const pasted = parseRecipients($('[data-many-paste]').value);
  const merged = mergeRecipients(ticked, pasted.recipients);
  return { list: merged.recipients, invalid: pasted.invalid, duplicates: pasted.duplicates + merged.duplicates };
}
const mode = () => ($('input[name="many-mode"]:checked') || {}).value || 'each';
function plan() {
  const r = recipients();
  const each = mode() === 'each';
  const use = each ? r.list.slice(0, DRAFT_CAP) : r.list.slice(0, DRAFT_CAP * BCC_CHUNK);
  const drafts = each ? use.length : Math.ceil(use.length / BCC_CHUNK);
  return { ...r, use, drafts, each, later: r.list.length - use.length };
}
const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
function manySummary() {
  const p = plan();
  const bits = [p.list.length ? `<b>${n(p.list.length, 'recipient', 'recipients')}</b> ready` : 'No recipients yet: tick clients or paste addresses'];
  if (p.invalid.length) bits.push(`${n(p.invalid.length, 'entry isn’t', 'entries aren’t')} a valid email (skipped)`);
  if (p.duplicates) bits.push(`${n(p.duplicates, 'duplicate', 'duplicates')} removed`);
  if (p.later) bits.push(`only the first ${DRAFT_CAP} in this run; run it again for the other ${p.later}`);
  $('[data-many-summary]').innerHTML = bits.join(' · ');
  const inv = $('[data-many-invalid]');
  inv.hidden = !p.invalid.length;
  inv.innerHTML = p.invalid.length ? `<b>Not valid, skipped:</b> ${p.invalid.slice(0, 20).map(esc).join(', ')}${p.invalid.length > 20 ? ` and ${p.invalid.length - 20} more` : ''}` : '';
  const go = $('[data-many-go]');
  go.textContent = !p.drafts ? 'Create drafts' : p.each ? `Create ${n(p.drafts, 'draft', 'drafts')}` : `Create ${n(p.drafts, 'draft', 'drafts')} (${p.use.length} in BCC)`;
  if (state.gmail && !state.running) go.disabled = !p.drafts;
}

function jobsFor(p) {
  if (p.each) {
    return p.use.map((r) => ({ key: r.email, emails: [r.email], raw: () => { const e = email({ greeting: firstName(r.name) }); return buildMime({ to: [r], subject: SUBJECT, text: e.text, html: e.html }); } }));
  }
  const jobs = [];
  for (let i = 0; i < p.use.length; i += BCC_CHUNK) {
    const chunk = p.use.slice(i, i + BCC_CHUNK);
    jobs.push({ key: 'bcc-' + i, emails: chunk.map((r) => r.email), raw: () => { const e = email({ greeting: '' }); return buildMime({ to: [{ email: state.me.email }], bcc: chunk, subject: SUBJECT, text: e.text, html: e.html }); } });
  }
  return jobs;
}

// Created recipients leave the selection, so "Create drafts" again carries on with the rest.
function dropCreated(emails) {
  for (const e of emails) state.done.add(e);
  for (const c of state.clients) if (emails.has(c.email)) state.selected.delete(c.id);
  const pasted = parseRecipients($('[data-many-paste]').value);
  const left = pasted.recipients.filter((r) => !emails.has(r.email)).map((r) => formatAddress(r) || r.email);
  $('[data-many-paste]').value = [...left, ...pasted.invalid].join('\n');
}

function createMany() {
  if (!state.gmail || state.running) return;
  const p = plan();
  if (!p.drafts) return;
  const tokenP = state.gmail.get(); // straight from the click (Google's window)
  const go = $('[data-many-go]');
  const stopBtn = $('[data-many-stop]');
  const bar = $('[data-many-progress]');
  const out = $('[data-many-result]');
  state.running = true; state.stop = false;
  go.disabled = true; stopBtn.hidden = false;
  out.innerHTML = '<p class="draft-note">Waiting for Google…</p>';
  (async () => {
    let token;
    try { token = await tokenP; } catch (e) { out.innerHTML = `<p class="draft-note bad">${esc(e.message)}</p>`; return; }
    const jobs = jobsFor(p);
    bar.hidden = false; bar.max = jobs.length; bar.value = 0;
    out.innerHTML = `<p class="draft-note">Creating ${n(jobs.length, 'draft', 'drafts')}… about ${Math.max(1, Math.ceil(jobs.length / 2))} second${jobs.length > 2 ? 's' : ''}. Keep this page open.</p>`;
    const r = await createDrafts({
      jobs, token, shouldStop: () => state.stop,
      onProgress: ({ done, total }) => { bar.value = done; out.firstElementChild.textContent = `Creating drafts… ${done} of ${total}`; },
    });
    const byKey = new Map(jobs.map((j) => [j.key, j]));
    const created = new Set(r.created.flatMap((c) => byKey.get(c.key).emails));
    dropCreated(created);
    const acct = await account(token);
    const problem = authProblem(r.stopped);
    const lines = [`<b>${n(r.created.length, 'draft', 'drafts')} created</b>${acct ? ` in ${esc(acct)}` : ''}${p.each ? '' : ` (${created.size} addresses in BCC)`}`];
    if (p.invalid.length) lines.push(`${n(p.invalid.length, 'entry', 'entries')} skipped (not a valid email)`);
    if (r.failed.length) lines.push(`${n(r.failed.length, 'draft', 'drafts')} failed: ${esc(r.failed[0].error)}${r.failed.length > 1 ? ' …' : ''}`);
    if (r.notAttempted.length) lines.push(`${n(r.notAttempted.length, 'draft', 'drafts')} not created yet${r.stopped === 'user' ? ' (stopped)' : ''}: click Create again to carry on`);
    if (p.later) lines.push(`${p.later} more waiting for the next run`);
    out.innerHTML = `${problem ? `<p class="draft-note bad">${esc(problem)}</p>` : ''}<p class="draft-note ${r.created.length && !r.failed.length ? 'ok' : ''}">${lines.join(' · ')}</p>
      ${r.created.length ? `<a class="btn btn-lichen" href="${esc(draftLink(acct, ''))}" target="_blank" rel="noopener">Open your Gmail drafts<span class="sr"> (opens in a new tab)</span></a>` : ''}`;
    if (r.created.length) toast(`${n(r.created.length, 'draft', 'drafts')} created in Gmail`);
  })().finally(() => {
    state.running = false;
    stopBtn.hidden = true; bar.hidden = true;
    manyList(); manySummary();
  });
}

function setupMany() {
  manyList(); manySummary();
  $('[data-many-filter]').addEventListener('input', manyList);
  $('[data-many-list]').addEventListener('change', (e) => {
    const id = Number(e.target.dataset.cid);
    if (!id) return;
    if (e.target.checked) state.selected.add(id); else state.selected.delete(id);
    manySummary();
  });
  $('[data-many-all]').onclick = () => {
    const q = $('[data-many-filter]').value.trim().toLowerCase();
    for (const c of state.clients) if (c.email && !state.done.has(c.email) && (!q || `${c.name} ${c.company} ${c.email}`.toLowerCase().includes(q))) state.selected.add(c.id);
    manyList(); manySummary();
  };
  $('[data-many-none]').onclick = () => { state.selected.clear(); manyList(); manySummary(); };
  $('[data-many-paste]').addEventListener('input', manySummary);
  $$('input[name="many-mode"]').forEach((r) => r.addEventListener('change', manySummary));
  $('[data-many-go]').onclick = createMany;
  $('[data-many-stop]').onclick = () => { state.stop = true; };
  if (!state.gmail) $('[data-many-result]').innerHTML = `<p class="draft-note">${esc(NOT_SET_UP)}</p>`;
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
  const count = me.data.count;
  $('[data-count]').innerHTML = count
    ? `You added <b>${esc(count)}</b> client${count === 1 ? '' : 's'}. Thank you!`
    : 'You didn’t add any clients this year, and that’s fine. You can still send the digital card below.';
  if (!count) $('[data-list-link]').parentElement.hidden = !me.data.isAdmin;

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
  $('[data-subject]').textContent = SUBJECT;

  state.name = nameFromEmail(me.data.email);
  $('[data-message]').value = defaultMessage();
  $('[data-signoff]').value = defaultSignoff(state.name);
  render();
  // Buttons work straight away; the client list and the directory lookup below must never hold them up.
  $('[data-form]').addEventListener('input', render);
  $('[data-form]').addEventListener('submit', (e) => e.preventDefault());
  $('[data-reset]').onclick = () => { $('[data-message]').value = defaultMessage(); $('[data-signoff]').value = defaultSignoff(state.name); render(); };
  $('[data-copy-card]').onclick = copyCard;
  $('[data-copy-link]').onclick = copyLink;
  $('[data-draft]').onclick = saveDraft;
  setupGmail();
  const named = directoryName(me.data.email);
  await loadClients().catch(() => { /* the list is optional: typing a name and email still works */ });
  clientPicker();
  setupMany();
  if (location.hash === '#many') $('[data-many]').focus();
  // Better name from the directory, unless they already changed the sign-off.
  const name = await named;
  if (name && name !== state.name) {
    const untouched = $('[data-signoff]').value === defaultSignoff(state.name);
    state.name = name;
    if (untouched) $('[data-signoff]').value = defaultSignoff(name);
    render();
  }
}
boot();
