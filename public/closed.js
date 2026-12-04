// "Registration is closed" page: the dark-green hero (thank-you with the person's count), then sending the digital holiday card from the person's own
// Gmail. Served at /closed-preview, and at / once registration has closed (src/index.js). The card's public address
// comes from the API (CARD_PUBLIC_URL), never hard-coded here.
//   One client:   pick a client (or type an email) → live preview (Edit message reveals the fields) → one primary
//                 button: "Create Gmail draft" (gmail.js + gmail-auth.js; needs GOOGLE_GMAIL_CLIENT_ID), or
//                 "Open in Gmail" (a pre-filled compose link) when drafts aren't set up. Under it, always visible,
//                 "Or share it another way": Copy card, Copy link, downloads.
//   Many clients: tick clients with an email and/or paste addresses → "Create N drafts" (one personalised draft each,
//                 or one BCC draft under More options). Not set up: "Copy addresses" + "Copy card".
// Admins coming from /admin's "Send the card to these" get that filtered list. Client data goes nowhere except into
// the person's own Gmail drafts; the Google token stays in this page's memory.
import { api, esc, $, $$, toast } from './shared.js';
import { buildEmail, defaultMessage, defaultSignoff, nameFromEmail, personalUrl, SUBJECT } from './holiday-email.js';
import { isEmail, parseRecipients, mergeRecipients, firstName, composeUrl, buildMime, createDrafts, draftLink, gmailAccount, formatAddress, DRAFT_CAP, BCC_CHUNK } from './gmail.js';
import { loadGoogle, gmailToken } from './gmail-auth.js';
import { applyFilters, filtersFromQuery } from './admin-filters.js';

const state = { me: null, name: '', clients: [], picked: null, gmail: null, account: '', selected: new Set(), done: new Set(), running: false, stop: false };
const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;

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
  const href = composeUrl({ to: isEmail(to) ? to : '', subject: SUBJECT, intro: e.intro, outro: e.outro });
  $('[data-gmail]').href = href;
  $('[data-gmail-primary]').href = href;
  const bad = to && !isEmail(to);
  $('[data-email-field]').classList.toggle('bad', !!bad);
  $('[data-to-msg]').textContent = bad ? 'Check this email address.' : '';
}

async function copyRich(html, text, done) {
  try {
    if (!window.ClipboardItem || !navigator.clipboard || !navigator.clipboard.write) throw new Error('no rich clipboard');
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
  } catch {
    // Older browsers: copy the rendered preview as a selection (keeps the formatting), else plain text.
    if (!copySelection($('[data-preview]'))) {
      try { await navigator.clipboard.writeText(text); } catch { return toast('Couldn’t copy. Select the preview and copy it instead.', { bad: true }); }
    }
  }
  toast(done);
}
const copyCard = () => { const { html, text } = email(); return copyRich(html, text, 'Copied — paste it into a new email'); };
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
async function copyText(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { toast('Couldn’t copy. Please try again.', { bad: true }); }
}

function setupSignout(via) {
  const b = $('[data-signout]');
  if (via === 'dev') return;
  b.hidden = false;
  b.onclick = () => { location.href = 'https://auth.overyondrdev.com/logout?return=' + encodeURIComponent(location.origin + '/'); };
}

// ------------------------------------------------------------------ One / Many selector: tabs (keyboard: arrows, Home, End)
function setupTabs() {
  const tabs = $$('[role="tab"]');
  const select = (t, focus = true) => {
    for (const x of tabs) {
      const on = x === t;
      x.setAttribute('aria-selected', String(on));
      x.tabIndex = on ? 0 : -1;
      $('#' + x.getAttribute('aria-controls')).hidden = !on;
    }
    if (focus) t.focus();
  };
  tabs.forEach((t, i) => {
    t.onclick = () => select(t, false);
    t.onkeydown = (e) => {
      const k = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (k === undefined) return;
      e.preventDefault();
      select(tabs[(k + tabs.length) % tabs.length]);
    };
  });
  return (id) => select($('#' + id), false);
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
    note.innerHTML = `Admin list: <b>${n(items.length, 'client', 'clients')}</b> · <a href="/admin${esc(location.search.replace(/([?&])scope=all&?/, '$1').replace(/[?&]$/, ''))}#clients">Back to Admin</a>`;
  }
  state.clients = items.map((c) => ({ id: c.id, name: c.name || '', company: c.company || '', email: isEmail(c.email) ? c.email.toLowerCase() : '' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  return adminList;
}

function clientPicker() {
  const sel = $('[data-client]');
  if (!state.clients.length) return;
  $('[data-client-field]').hidden = false;
  sel.insertAdjacentHTML('beforeend', state.clients.map((c) =>
    `<option value="${c.id}">${esc(c.name)}${c.company ? ' · ' + esc(c.company) : ''}${c.email ? '' : ' (no email)'}</option>`).join(''));
  sel.onchange = () => {
    const c = state.clients.find((x) => String(x.id) === sel.value);
    state.picked = c || null;
    $('[data-greeting]').value = c ? firstName(c.name) : '';
    $('[data-to]').value = c ? c.email : '';
    $('[data-draft-status]').innerHTML = '';
    render();
    if (c && !c.email) $('[data-to]').focus();
  };
}

// ------------------------------------------------------------------ Gmail drafts
function setupGmail() {
  const id = String(state.me.gmailClientId || '');
  const on = /^[\w.-]+\.apps\.googleusercontent\.com$/.test(id);
  // One primary action: "Create Gmail draft" when drafts are set up, else "Open in Gmail" (no setup message for staff).
  $('[data-draft]').hidden = !on;
  $('[data-gmail-primary]').hidden = on;
  $('[data-gmail]').hidden = !on; // with drafts on, Open in Gmail joins the other ways to share
  $('[data-many-go]').hidden = !on;
  $('[data-copy-addresses]').hidden = on;
  $('[data-copy-card-many]').hidden = on;
  $('[data-fallback-note]').hidden = on;
  $('[data-many-more]').hidden = !on; // the BCC choice is about drafts
  if (!on) return;
  state.gmail = gmailToken(id, state.me.email);
  loadGoogle().catch(() => { /* retried on click */ });
}

function authProblem(stopped) {
  if (stopped === 'auth') { state.gmail.forget(); return 'Your Google sign-in expired. Click again to carry on.'; }
  if (stopped === 'permission') { state.gmail.forget(); return 'Gmail said no. Click again and allow Gmail in the Google window.'; }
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
  status.innerHTML = '<p class="draft-note">Saving…</p>';
  (async () => {
    let token;
    try { token = await tokenP; } catch (e) { status.innerHTML = `<p class="draft-note bad">${esc(e.message)}</p>`; return; }
    const e = email();
    const name = state.picked && state.picked.email === to.toLowerCase() ? state.picked.name : '';
    const r = await createDrafts({ jobs: [{ key: 'one', raw: buildMime({ to: to ? [{ email: to, name }] : [], subject: SUBJECT, text: e.text, html: e.html }) }], token, gapMs: 0 });
    const problem = authProblem(r.stopped);
    if (problem || r.failed.length) { status.innerHTML = `<p class="draft-note bad">${esc(problem || 'Gmail couldn’t save it: ' + r.failed[0].error)}</p>`; return; }
    const acct = await account(token);
    status.innerHTML = `<p class="draft-note ok">Draft saved${to ? ` for <b>${esc(to)}</b>` : ''}${acct ? ` in ${esc(acct)}` : ''}.</p>
      <a class="btn btn-lichen" href="${esc(draftLink(acct, r.created[0].messageId))}" target="_blank" rel="noopener" data-open-draft>Open draft<span class="sr"> in Gmail (opens in a new tab)</span></a>`;
  })().finally(() => { btn.disabled = false; });
}

// ------------------------------------------------------------------ many clients
const withEmail = () => state.clients.filter((c) => c.email);
function manyList() {
  const list = $('[data-many-list]');
  const q = $('[data-many-filter]').value.trim().toLowerCase();
  const all = withEmail();
  const shown = all.filter((c) => !q || `${c.name} ${c.company} ${c.email}`.toLowerCase().includes(q));
  list.hidden = !all.length;
  list.innerHTML = shown.map((c) => `<li><label>
      <input type="checkbox" data-cid="${c.id}" ${state.selected.has(c.id) ? 'checked' : ''} />
      <span><b>${esc(c.name)}</b>${c.company ? ` <span class="muted">· ${esc(c.company)}</span>` : ''}
      <small>${esc(c.email)}${state.done.has(c.email) ? ' · <b class="done">Draft created</b>' : ''}</small></span></label></li>`).join('')
    || '<li class="empty">No clients match.</li>';
  $('[data-many-filter-wrap]').hidden = all.length <= 8;
  $('[data-many-all]').hidden = !all.length;
  $('[data-many-none]').hidden = !all.length;
  const missing = state.clients.length - all.length;
  $('[data-many-noemail]').textContent = !state.clients.length ? 'No clients in your list. Paste addresses instead.'
    : missing ? `${n(missing, 'client', 'clients')} without an email ${missing === 1 ? 'isn’t' : 'aren’t'} listed.` : '';
  if (!all.length) showPaste(true);
}
function showPaste(open) {
  $('[data-paste-box]').hidden = !open;
  $('[data-paste-toggle]').setAttribute('aria-expanded', String(open));
}

function recipients() {
  const ticked = state.clients.filter((c) => state.selected.has(c.id) && c.email).map((c) => ({ email: c.email, name: c.name }));
  const pasted = $('[data-paste-box]').hidden ? { recipients: [], invalid: [], duplicates: 0 } : parseRecipients($('[data-many-paste]').value);
  const merged = mergeRecipients(ticked, pasted.recipients);
  return { list: merged.recipients, invalid: pasted.invalid, duplicates: pasted.duplicates + merged.duplicates };
}
const mode = () => ($('input[name="many-mode"]:checked') || {}).value || 'each';
function plan() {
  const r = recipients();
  const each = mode() === 'each' || !state.gmail;
  const use = each ? r.list.slice(0, DRAFT_CAP) : r.list.slice(0, DRAFT_CAP * BCC_CHUNK);
  const drafts = each ? use.length : Math.ceil(use.length / BCC_CHUNK);
  return { ...r, use, drafts, each, later: state.gmail ? r.list.length - use.length : 0 };
}
function manySummary() {
  const p = plan();
  const bits = [p.list.length ? `<b>${n(p.list.length, 'recipient', 'recipients')}</b>` : 'Nobody selected yet'];
  if (p.invalid.length) bits.push(`${n(p.invalid.length, 'invalid address', 'invalid addresses')} skipped`);
  if (p.duplicates) bits.push(`${n(p.duplicates, 'duplicate', 'duplicates')} removed`);
  if (p.later) bits.push(`first ${DRAFT_CAP} now, ${p.later} next run`);
  $('[data-many-summary]').innerHTML = bits.join(' · ');
  const inv = $('[data-many-invalid]');
  inv.hidden = !p.invalid.length;
  inv.innerHTML = p.invalid.length ? `<b>Skipped:</b> ${p.invalid.slice(0, 20).map(esc).join(', ')}${p.invalid.length > 20 ? ` and ${p.invalid.length - 20} more` : ''}` : '';
  const go = $('[data-many-go]');
  go.textContent = !p.drafts ? 'Create drafts' : p.each ? `Create ${n(p.drafts, 'draft', 'drafts')}` : `Create ${n(p.drafts, 'draft', 'drafts')} (${p.use.length} in BCC)`;
  if (state.gmail && !state.running) go.disabled = !p.drafts;
  $('[data-copy-addresses]').disabled = !p.list.length;
  $('[data-copy-addresses]').textContent = p.list.length ? `Copy ${n(p.list.length, 'address', 'addresses')}` : 'Copy addresses';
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
    out.innerHTML = `<p class="draft-note">Creating ${n(jobs.length, 'draft', 'drafts')}… keep this page open.</p>`;
    const r = await createDrafts({
      jobs, token, shouldStop: () => state.stop,
      onProgress: ({ done, total }) => { bar.value = done; out.firstElementChild.textContent = `Creating drafts… ${done} of ${total}`; },
    });
    const byKey = new Map(jobs.map((j) => [j.key, j]));
    const created = new Set(r.created.flatMap((c) => byKey.get(c.key).emails));
    dropCreated(created);
    const acct = await account(token);
    const problem = authProblem(r.stopped);
    const lines = [`<b>${n(r.created.length, 'draft', 'drafts')} created</b>${acct ? ` in ${esc(acct)}` : ''}${p.each ? '' : ` (${created.size} in BCC)`}`];
    if (p.invalid.length) lines.push(`${n(p.invalid.length, 'invalid address', 'invalid addresses')} skipped`);
    if (r.failed.length) lines.push(`${n(r.failed.length, 'failed', 'failed')}: ${esc(r.failed[0].error)}`);
    if (r.notAttempted.length) lines.push(`${n(r.notAttempted.length, 'draft', 'drafts')} still to do${r.stopped === 'user' ? ' (stopped)' : ''}`);
    out.innerHTML = `${problem ? `<p class="draft-note bad">${esc(problem)}</p>` : ''}<p class="draft-note ${r.created.length && !r.failed.length ? 'ok' : ''}">${lines.join(' · ')}</p>
      ${r.created.length ? `<a class="btn btn-lichen" href="${esc(draftLink(acct, ''))}" target="_blank" rel="noopener">Open Gmail drafts<span class="sr"> (opens in a new tab)</span></a>` : ''}`;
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
    for (const c of withEmail()) if (!state.done.has(c.email) && (!q || `${c.name} ${c.company} ${c.email}`.toLowerCase().includes(q))) state.selected.add(c.id);
    manyList(); manySummary();
  };
  $('[data-many-none]').onclick = () => { state.selected.clear(); manyList(); manySummary(); };
  $('[data-paste-toggle]').onclick = () => { const open = $('[data-paste-box]').hidden; showPaste(open); if (open) $('[data-many-paste]').focus(); manySummary(); };
  $('[data-many-paste]').addEventListener('input', manySummary);
  $$('input[name="many-mode"]').forEach((r) => r.addEventListener('change', manySummary));
  $('[data-many-go]').onclick = createMany;
  $('[data-many-stop]').onclick = () => { state.stop = true; };
  // Not set up: copy the addresses for Bcc, then the card.
  $('[data-copy-addresses]').onclick = () => copyText(plan().list.map((r) => formatAddress(r) || r.email).join(', '), 'Addresses copied — paste them into Bcc');
  $('[data-copy-card-many]').onclick = () => { const { html, text } = email({ greeting: '' }); return copyRich(html, text, 'Card copied — paste it into the email'); };
}

async function boot() {
  $('[data-year]').textContent = 'Christmas ' + new Date().getFullYear();
  const me = await api('me');
  if (!me.ok) { $('[data-count]').innerHTML = `${esc(me.data.error || 'We couldn’t load the page.')} <button type="button" class="btn btn-sm" data-try-again>Try again</button>`; return; }
  state.me = me.data;
  const s = me.data.settings;
  $('[data-who]').textContent = me.data.email;
  if (me.data.isAdmin) $('[data-admin]').hidden = false;
  if (location.pathname === '/closed-preview' && !s.registrationClosed) $('[data-preview-note]').hidden = false;
  setupSignout(me.data.via);
  const count = me.data.count;
  $('[data-count]').innerHTML = count ? `You added <b>${esc(count)}</b> ${count === 1 ? 'client' : 'clients'}. Thank you!` : 'Thank you!';
  $('[data-list-row]').hidden = !(count || me.data.isAdmin);

  if (s.cardRetired) {
    // After the holidays (Settings → "Retire the digital card"): a plain "closed" page; the data stays for admins.
    $('[data-send]').hidden = true;
    $('.send-title-row').hidden = true;
    $('.send-title-row').insertAdjacentHTML('afterend', '<h2 class="retired-title">The card list is closed for this year</h2>');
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
  $('[data-edit-toggle]').onclick = (e) => {
    const open = $('[data-edit]').hidden;
    $('[data-edit]').hidden = !open;
    e.currentTarget.setAttribute('aria-expanded', String(open));
    e.currentTarget.textContent = open ? 'Done editing' : 'Edit message';
    if (open) $('[data-message]').focus();
  };
  $('[data-reset]').onclick = () => { $('[data-message]').value = defaultMessage(); $('[data-signoff]').value = defaultSignoff(state.name); render(); };
  $('[data-copy-card]').onclick = copyCard;
  $('[data-copy-link]').onclick = () => copyText(state.me.card.url, 'Link copied');
  $('[data-draft]').onclick = saveDraft;
  const showTab = setupTabs();
  setupGmail();
  const named = directoryName(me.data.email);
  const adminList = await loadClients().catch(() => false); // the list is optional: typing an email still works
  clientPicker();
  setupMany();
  if (adminList || location.hash === '#many') showTab('tab-many');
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
