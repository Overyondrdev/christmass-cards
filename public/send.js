// "Send the card to a list" (/admin/send): for the card team (admins), one screen in four steps:
//   1 List     upload a CSV/Excel file, paste cells or addresses, or use the card list → counts (ready / not valid /
//              duplicates / already sent / do-not-email), columns matched automatically (send-list.js); for a
//              spreadsheet, "Which column is which?" lets the person correct the email, name and school-or-company columns
//   2 Email    subject, message and sign-off, with the real email (buildEmail) previewed per person ("Dear <first name>,")
//   3 Test     "Send me a test" from the chosen mailbox: required before the first real send, again after an edit
//   4 Send     one personal email each. With the server sender (me.sender, owner 17 Dec 2026) the server sends each one
//              through Resend from the signed-in address (Kaley signs in with the general mailbox): no Google window.
//              Otherwise from a Gmail mailbox (Google's account chooser: "Use another account" for the
//              general Yondr mailbox), about one a second, Stop, retries, summary; or Gmail drafts instead
// The Google token stays in this page's memory and goes only to Gmail (send-run.js, gmail-auth.js). The server records
// email + time + list name for each message sent, so a stopped or repeated run skips people who already have the card
// (src/send.js). Staging never calls Google: messages go to the Outbox (/__staging/outbox).
import { api, esc, $, $$, toast, confirmBox, tryAgainHtml } from './shared.js';
import { buildEmail, personalUrl, SUBJECT, MAX, OPT_OUT_LINE } from './holiday-email.js';
import { merge, usesOrg, insertAt, listMessage, INSERTS } from './merge.js';
import { buildMime, gmailAccount, draftLink } from './gmail.js';
import { loadGoogle, gmailToken } from './gmail-auth.js';
import { readFile } from './sheet.js';
import { parseList, rowsToRecipients, clientsToRecipients, prepareList, listEmails, listNameFrom, withoutOrg, columnChoices, COLUMN_LABELS } from './send-list.js';
import { LIST_SCOPES, SEND_GAP_MS, planRun, eta, contentKey, runSends, gmailTransport } from './send-run.js';
import { applyFilters, filtersFromQuery, filtersToQuery } from './admin-filters.js';

export const SETUP_DOC = 'https://github.com/Overyondrdev/christmass-cards/blob/main/docs/GMAIL-SETUP.md';
/** The mailbox the staging simulator pretends to send from (fictional; staging sends nothing). */
const SIM_ACCOUNT = 'card-sender.staging@overyondr.com';
const DEFAULT_SIGNOFF = 'Warm wishes,\nEveryone at Yondr';
/** The card says "For <first name> · From the team at Yondr" (card/card.js reads ?to= and ?from=). */
const CARD_FROM = 'the team';

const root = $('[data-root]');
const state = {
  me: null, sim: false, gmail: null, account: '', parsed: null, sheet: null, listName: '', columns: [], prep: null,
  check: { sent: new Set(), blocked: new Set(), sentToday: 0, runCap: 500, dailyCap: 1500 },
  test: { key: '', to: '' }, mode: 'send', running: false, stop: false, previewAt: 0, open: '', sentHere: new Set(), dne: [],
};
const n = (k, one, many) => `${Number(k).toLocaleString('en-US')} ${k === 1 ? one : many}`;
const fields = () => ({ subject: $('[data-subject]').value.trim() || SUBJECT, message: $('[data-message]').value, signoff: $('[data-signoff]').value });
// The server sends from the signed-in address (src/send.js senderFor): no Google window, no account to choose.
const server = () => !!(state.me && state.me.sender);
const canSend = () => server() || state.sim || !!state.gmail;

// One person's email: the merge fields filled in from their row (merge.js), "Dear <first name>," or "Hello,", and the
// card link with "For <first name>". Every value is escaped by buildEmail.
const subjectFor = (r) => merge(fields().subject, r || {}).slice(0, MAX.subject) || SUBJECT;
function email(r) {
  const f = fields();
  const p = r || {};
  return buildEmail({ greeting: p.first || '', hello: 'Hello', message: merge(f.message, p), signoff: merge(f.signoff, p),
    cardUrl: personalUrl(state.me.card.url, CARD_FROM, p.first || ''), gifUrl: state.me.card.gif, footer: OPT_OUT_LINE });
}
function mime(r, to = r) {
  const e = email(r);
  return buildMime({ to: [{ email: to.email, name: to.name || '' }], subject: subjectFor(r), text: e.text, html: e.html });
}

// ------------------------------------------------------------------ shell
const STEP = (num, id, title, body) => `<section class="sl-step" data-step="${id}" aria-labelledby="${id}-t">
  <h2 id="${id}-t"><span class="sl-num" aria-hidden="true">${num}</span>${title}</h2>${body}</section>`;

function shell() {
  const s = state.me.settings;
  const setup = !server() && !state.sim && !state.gmail;
  root.innerHTML = `
    <div class="sl-head">
      <h1>Send the card to a list</h1>
      <p>One personal email to each person, from a Yondr Gmail mailbox.</p>
    </div>
    ${state.sim ? '<p class="sl-banner">Staging: nothing is really sent. Messages go to the <a href="/__staging/outbox">Outbox</a>.</p>' : ''}
    ${setup ? `<p class="sl-banner warn" data-setup-note>Gmail sending isn’t switched on yet, so IT needs to turn it on. <a href="${SETUP_DOC}" target="_blank" rel="noopener">Setup steps<span class="sr"> (opens in a new tab)</span></a></p>` : ''}
    ${s.cardRetired ? '<p class="sl-banner warn">The digital card is retired, so sending is off. Bring it back in Admin → Settings.</p>' : ''}

    ${STEP(1, 'list', 'Add your list', `
      <div class="sl-drop" data-drop>
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <label class="btn btn-primary" for="sl-file">Choose a file</label>
        <input id="sl-file" class="sr" type="file" accept=".csv,.tsv,.txt,.xlsx,.xlsm" data-file />
        <span class="sl-drop-hint">or drop a CSV or Excel file here</span>
      </div>
      <div class="sl-alt">
        <button class="linkbtn" type="button" data-paste-toggle aria-expanded="false" aria-controls="sl-paste">Paste instead</button>
        <span aria-hidden="true">·</span>
        <button class="linkbtn" type="button" data-use-clients>Use the card list</button>
      </div>
      <label class="field" id="sl-paste" data-paste-box hidden><span>Paste cells or addresses</span>
        <textarea data-paste rows="5" spellcheck="false" placeholder="Copy the columns from your spreadsheet, or paste addresses: one per line"></textarea></label>
      <div data-list-result hidden>
        <div class="sl-listname">
          <label class="field"><span>List name</span><input type="text" data-list-name maxlength="80" /></label>
          <p class="hint" data-columns></p>
        </div>
        <fieldset class="sl-map" data-map hidden>
          <legend>Which column is which?</legend>
          <p class="hint">We matched these from your list. If one is wrong, pick the right column. The name and the school or company fill in the message.</p>
          <div class="sl-map-grid" data-map-grid></div>
        </fieldset>
        <ul class="sl-counts" data-counts aria-label="Your list"></ul>
        <p class="hint" data-org-note></p>
        <div class="sl-detail" data-detail hidden></div>
      </div>`)}

    ${STEP(2, 'email', 'Check the email', `
      <div class="sl-email">
        <div class="sl-fields">
          <div class="sl-inserts" role="group" aria-label="Add a detail from the list">
            <span>Add from the list:</span>
            ${INSERTS.map(([label, token]) => `<button type="button" class="chip" data-insert="${esc(token)}"><span aria-hidden="true">+</span> ${esc(label)}</button>`).join('')}
          </div>
          <label class="field"><span>Subject</span><input type="text" data-subject maxlength="${MAX.subject}" /></label>
          <label class="field"><span>Message</span><textarea data-message rows="8" maxlength="${MAX.message}"></textarea></label>
          <label class="field"><span>Sign-off</span><textarea data-signoff rows="2" maxlength="${MAX.signoff}"></textarea></label>
          <p class="reset-row"><button class="linkbtn" type="button" data-reset>Reset message</button></p>
        </div>
        <div class="panel sl-preview">
          <p class="sl-from" data-from></p>
          <p class="sl-subject"><span>Subject</span> <b data-subject-preview></b></p>
          <div class="sl-for" data-for></div>
          <div class="mail" data-preview role="region" aria-label="Email preview"></div>
        </div>
      </div>`)}

    ${STEP(3, 'test', 'Send a test to yourself', `
      <div class="send-actions">
        <button class="btn btn-lg" type="button" data-test disabled>Send me a test</button>
      </div>
      <p class="sl-status" data-test-status role="status" aria-live="polite"></p>`)}

    ${STEP(4, 'send', 'Send', `
      <fieldset class="sl-mode">
        <legend class="sr">How to send</legend>
        <label><input type="radio" name="sl-mode" value="send" checked /> Send now</label>
        ${server() ? '' : '<label><input type="radio" name="sl-mode" value="draft" /> Create Gmail drafts instead</label>'}
      </fieldset>
      <div class="send-actions">
        <button class="btn btn-primary btn-lg" type="button" data-go disabled>Send</button>
        <button class="btn btn-lg" type="button" data-stop hidden>Stop</button>
      </div>
      <p class="sl-status" data-go-hint></p>
      <div class="sl-progress" data-progress hidden>
        <progress data-bar max="1" value="0" aria-label="Sending progress"></progress>
        <p data-progress-text role="status" aria-live="polite"></p>
      </div>
      <div class="sl-summary" data-summary role="status" aria-live="polite"></div>`)}

    <details class="sl-dne" data-dne-box>
      <summary>Do-not-email list <span data-dne-count></span></summary>
      <p class="hint">These people never get the card from this page, whichever list they are on.</p>
      <div class="sl-dne-add">
        <label class="field"><span>Add addresses</span><textarea data-dne-add rows="2" spellcheck="false" placeholder="name@example.com"></textarea></label>
        <button class="btn" type="button" data-dne-save>Add</button>
      </div>
      <ul class="sl-dne-list" data-dne-list></ul>
    </details>`;
}

// ------------------------------------------------------------------ 1 list
async function loadParsed(parsed, name, keepName = false) {
  state.parsed = parsed;
  state.columns = parsed.columns || [];
  state.sheet = parsed.sheet || null;
  if (!keepName) {
    state.listName = listNameFrom(name);
    $('[data-list-name]').value = state.listName;
  }
  state.open = '';
  state.previewAt = 0;
  await refreshCheck();
}

async function refreshCheck() {
  if (!state.parsed) return renderAll();
  const r = await api('admin/send/check', { method: 'POST', body: { emails: listEmails(state.parsed), account: state.account } });
  if (!r.ok) { toast(r.data.error || 'We couldn’t check the list. Please try again.', { bad: true }); return renderAll(); }
  state.check = { sent: new Set([...r.data.sent, ...state.sentHere]), blocked: new Set(r.data.blocked), sentToday: r.data.sentToday, runCap: r.data.runCap, dailyCap: r.data.dailyCap };
  renderAll();
}

function renderList() {
  const box = $('[data-list-result]');
  if (!state.parsed) { box.hidden = true; return; }
  state.prep = prepareList(state.parsed, state.check);
  const p = state.prep;
  box.hidden = false;
  $('[data-columns]').textContent = state.columns.length ? `Matched: ${state.columns.join(' · ')}` : '';
  renderMap();
  const chips = [
    ['ready', 'ok', p.ready.length, 'ready'],
    ['invalid', 'bad', p.invalid.length, 'not valid'],
    ['duplicates', '', p.duplicates, p.duplicates === 1 ? 'duplicate' : 'duplicates'],
    ['sent', '', p.alreadySent.length, 'already sent'],
    ['dne', '', p.doNotEmail.length, 'do not email'],
  ].filter(([k, , v]) => k === 'ready' || v);
  $('[data-counts]').innerHTML = chips.map(([k, tone, v, label]) => k === 'duplicates'
    ? `<li><span class="sl-count ${tone}"><b>${v.toLocaleString('en-US')}</b> ${label}</span></li>`
    : `<li><button type="button" class="sl-count ${tone}" data-count="${k}" aria-expanded="${state.open === k}" aria-controls="sl-detail"><b>${v.toLocaleString('en-US')}</b> ${label}</button></li>`).join('');
  const d = $('[data-detail]');
  d.id = 'sl-detail';
  const list = { ready: p.ready, invalid: p.invalid, sent: p.alreadySent, dne: p.doNotEmail }[state.open];
  d.hidden = !list;
  if (list) {
    const shown = list.slice(0, 100).map((r) => typeof r === 'string' ? `<li>${esc(r)}</li>` : `<li><b>${esc(r.name || r.email)}</b>${r.name ? ` <span class="muted">${esc(r.email)}</span>` : ''}</li>`).join('');
    d.innerHTML = `<ul>${shown}</ul>${list.length > 100 ? `<p class="hint">and ${n(list.length - 100, 'more', 'more')}</p>` : ''}`;
  }
}

// "Which column is which?": one choice per field, from the spreadsheet's own columns (with an example value), or
// "Not in my list". Changing one re-reads the rows with the person's choices (rowsToRecipients with a map).
const MAP_FIELDS = ['email', 'first', 'last', 'name', 'company'];
const MAP_LABELS = { ...COLUMN_LABELS, name: 'Full name' };
function renderMap() {
  const box = $('[data-map]');
  const cols = columnChoices(state.sheet);
  box.hidden = !cols.length;
  if (!cols.length) return;
  const map = state.sheet.map || {};
  $('[data-map-grid]').innerHTML = MAP_FIELDS.map((k) => {
    const opts = cols.map((c) => `<option value="${c.index}"${map[k] === c.index ? ' selected' : ''}>${esc(c.label)}${c.example ? ` · e.g. ${esc(c.example)}` : ''}</option>`).join('');
    return `<label class="field"><span>${esc(MAP_LABELS[k])}${k === 'email' ? '' : ' <i class="muted">optional</i>'}</span>
      <select data-map-field="${k}"><option value=""${map[k] === undefined ? ' selected' : ''}>${k === 'email' ? 'Choose the email column' : 'Not in my list'}</option>${opts}</select></label>`;
  }).join('');
}
async function chooseColumn(field, value) {
  if (!state.sheet) return;
  const map = { ...state.sheet.map };
  if (value === '') delete map[field];
  else {
    const i = Number(value);
    for (const k of MAP_FIELDS) if (map[k] === i) delete map[k]; // one column fills one field
    map[field] = i;
  }
  await loadParsed(rowsToRecipients(state.sheet.rows, map), '', true);
  const again = $(`[data-map-field="${field}"]`);
  if (again) again.focus();
}

async function useFile(file) {
  if (!file) return;
  try {
    const xlsx = /\.xls[xm]$/i.test(file.name);
    const parsed = xlsx ? rowsToRecipients(await readFile(file)) : parseList(await file.text());
    await loadParsed(parsed, file.name);
    if (!parsed.recipients.length) toast('We found no email addresses in that file.', { bad: true });
  } catch (e) { toast(e.message || 'We couldn’t read that file.', { bad: true }); }
}

async function useClients() {
  const r = await api('clients?scope=all');
  if (!r.ok) return toast(r.data.error || 'We couldn’t load the card list.', { bad: true });
  const filters = filtersFromQuery(location.search);
  const items = applyFilters(r.data.items || [], filters);
  const filtered = !!filtersToQuery(filters);
  await loadParsed({ recipients: clientsToRecipients(items), invalid: [], columns: [] }, filtered ? 'Card list (filtered)' : 'Card list');
}

// ------------------------------------------------------------------ 2 email
function previewPerson() {
  const list = state.prep && state.prep.ready.length ? state.prep.ready : null;
  if (!list) return null;
  state.previewAt = (state.previewAt + list.length) % list.length;
  return { r: list[state.previewAt], i: state.previewAt, total: list.length };
}
const SHOW_MAX = 1000; // people in the "Show" list (the arrows reach everyone)
const personLabel = (r) => `${r.name || r.email}${r.company ? ' · ' + r.company : ' · no school or company'}`;
function renderEmail() {
  const pp = previewPerson();
  const sample = pp ? pp.r : { email: 'maria@example.com', name: 'Maria Example', first: 'Maria', company: 'Example School District' };
  $('[data-preview]').innerHTML = email(sample).html; // escaped values only (holiday-email.js)
  $('[data-subject-preview]').textContent = subjectFor(sample);
  const box = $('[data-for]');
  if (!pp) { box.innerHTML = '<span class="muted">Example. Add a list to see each person’s email.</span>'; box.dataset.list = ''; }
  else {
    const list = state.prep.ready;
    const sig = list.length + '|' + list[0].email + '|' + list[list.length - 1].email;
    if (box.dataset.list !== sig) {
      // The person list is rebuilt only when the list changes, so focus stays on the select while flipping.
      box.dataset.list = sig;
      box.innerHTML = `<div class="sl-show"><label for="sl-show">Show</label><select id="sl-show" data-show>${list.slice(0, SHOW_MAX).map((r, i) => `<option value="${i}">${esc(personLabel(r))}</option>`).join('')}</select></div>
        <span class="sl-pager"><button type="button" class="icon-btn" data-prev aria-label="Previous person">‹</button><span data-pos></span><button type="button" class="icon-btn" data-next aria-label="Next person">›</button></span>
        <p class="sl-to" data-to-line></p>`;
    }
    const sel = $('[data-show]', box);
    if (pp.i < SHOW_MAX) sel.value = String(pp.i);
    $('[data-pos]', box).textContent = `${pp.i + 1} of ${pp.total.toLocaleString('en-US')}`;
    $('[data-to-line]', box).innerHTML = `To <b>${esc(pp.r.name || pp.r.email)}</b>${pp.r.name ? ` <span class="muted">${esc(pp.r.email)}</span>` : ''}${pp.r.company ? ` · ${esc(pp.r.company)}` : ' · <i>no school or company</i>'}`;
  }
  renderOrgNote();
  const from = $('[data-from]');
  if (server()) from.innerHTML = `<span>From <b data-account>${esc(state.account)}</b></span><small>The address you signed in with. Replies come back to it.</small>`;
  else if (state.account) from.innerHTML = `<span>From <b data-account>${esc(state.account)}</b></span> <button class="linkbtn" type="button" data-choose ${state.running ? 'disabled' : ''}>Change</button>`;
  else if (canSend()) from.innerHTML = `<button class="btn btn-lichen" type="button" data-choose>Choose the sending account</button><small>Pick the Yondr mailbox. Not listed? Choose “Use another account”.</small>`;
  else from.innerHTML = '<span class="muted">From: Gmail sending isn’t switched on yet.</span>';
}

// "12 have no school or company: they'll get the version without it." (only when the email uses that field)
function renderOrgNote() {
  const note = $('[data-org-note]');
  if (!note) return;
  const f = fields();
  const k = state.prep && usesOrg(f.subject, f.message, f.signoff) ? withoutOrg(state.prep.ready) : 0;
  note.textContent = k ? `${n(k, 'person has', 'people have')} no school or company: they’ll get the version without it.` : '';
}

// Insert a merge field where the cursor was in the last field used (the message when none was used yet).
let lastField = null;
function insertField(token) {
  const el = lastField || $('[data-message]');
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? el.value.length;
  const { value, caret } = insertAt(el.value, start, end, token);
  if (el.maxLength > 0 && value.length > el.maxLength) return toast('That field is full.', { bad: true });
  el.value = value;
  el.focus();
  el.setSelectionRange(caret, caret);
  renderEmail(); renderSend();
}

// ------------------------------------------------------------------ Google account (production) / simulator (staging)
function setupGoogle() {
  if (state.sim) return;
  const id = String(state.me.gmailClientId || '');
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) return;
  state.gmail = gmailToken(id, '', { scopes: LIST_SCOPES, prompt: 'select_account' });
  loadGoogle().catch(() => { /* retried on click */ });
}

// Straight from the click: Google opens its account chooser only on a click.
function chooseAccount() {
  if (state.running) return;
  if (state.sim) { state.account = SIM_ACCOUNT; refreshCheck(); return; }
  if (!state.gmail) return;
  const tokenP = state.gmail.get({ prompt: 'select_account' });
  (async () => {
    let token;
    try { token = await tokenP; } catch (e) { return toast(e.message, { bad: true }); }
    const acct = await gmailAccount(token);
    if (!acct) return toast('Gmail didn’t say which account that is. Please try again.', { bad: true });
    if (acct !== state.account) state.test = { key: '', to: '' };
    state.account = acct;
    await refreshCheck();
  })();
}

/** The `send(job)` for this page: Gmail with a fresh token, or the staging Outbox. */
async function transport(kind) {
  if (server()) {
    const f = fields();
    const listName = ($('[data-list-name]').value.trim() || state.listName);
    return (job) => fetch('/api/admin/send/email', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ to: job.to, name: job.person.name || '', first: job.person.first || '', company: job.person.company || '',
        subject: f.subject, message: f.message, signoff: f.signoff, list: listName, test: job.key === 'test' }),
    });
  }
  if (state.sim) {
    return (job) => fetch('/api/admin/send/outbox', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: job.to, subject: (kind === 'draft' ? 'Draft: ' : '') + subjectFor(job.person), firstLine: email(job.person).text.split('\n\n').slice(0, 2).join(' ').slice(0, 200), account: state.account }),
    });
  }
  const token = await state.gmail.get();
  return gmailTransport(token, kind);
}

function authProblem(stopped) {
  if (stopped === 'auth' && server()) return 'Your sign-in expired. Reload the page, sign in again and press Send: nobody gets the card twice.';
  if (stopped === 'permission' && server()) return 'Sending was refused (the email service setup). Tell Chad; nothing more was sent.';
  if (stopped === 'quota' && server()) return 'This address has reached today’s sending limit. Send the rest tomorrow.';
  if (stopped === 'auth') { if (state.gmail) state.gmail.forget(); return 'The Google sign-in expired. Press Send again to carry on with the rest.'; }
  if (stopped === 'permission') { if (state.gmail) state.gmail.forget(); return 'Gmail said no. Choose the account again and allow Gmail in the Google window.'; }
  if (stopped === 'quota') return 'Gmail’s daily sending limit for this mailbox is reached. Send the rest tomorrow.';
  return '';
}

// ------------------------------------------------------------------ 3 test
function sendTest() {
  if (state.running || !state.account) return;
  const me = state.me.email;
  const status = $('[data-test-status]');
  const btn = $('[data-test]');
  const tP = transport('send'); // starts Google's token request inside the click
  btn.disabled = true;
  status.dataset.busy = '1';
  status.textContent = 'Sending…';
  status.className = 'sl-status';
  (async () => {
    let send;
    try { send = await tP; } catch (e) { status.textContent = e.message; status.className = 'sl-status bad'; return; }
    const pp = previewPerson();
    const r = pp ? pp.r : { email: me, name: '', first: '' };
    const key = contentKey(fields());
    const res = await runSends({ jobs: [{ key: 'test', to: me, person: r, raw: () => mime(r, { email: me, name: '' }) }], send, gapMs: 0 });
    const problem = authProblem(res.stopped);
    if (problem || res.failed.length) { status.textContent = problem || `Gmail couldn’t send it: ${res.failed[0].error}`; status.className = 'sl-status bad'; return; }
    state.test = { key, to: me, html: `Test sent to <b>${esc(me)}</b>. Check it looks right, then send.` };
    status.innerHTML = state.test.html;
    status.className = 'sl-status ok';
    renderSend();
  })().finally(() => { status.dataset.busy = ''; btn.disabled = false; renderSend(); });
}

// ------------------------------------------------------------------ 4 send
const mode = () => ($('input[name="sl-mode"]:checked') || {}).value || 'send';
function currentPlan() {
  const ready = (state.prep ? state.prep.ready : []).filter((r) => !state.sentHere.has(r.email));
  return planRun(ready, { runCap: state.check.runCap, dailyCap: state.check.dailyCap, sentToday: mode() === 'draft' ? 0 : state.check.sentToday });
}
function renderSend() {
  const go = $('[data-go]');
  const hint = $('[data-go-hint]');
  const testBtn = $('[data-test]');
  const off = state.me.settings.cardRetired || !canSend();
  testBtn.disabled = off || state.running || !state.account;
  const fresh = state.test.key && state.test.key === contentKey(fields());
  const ts = $('[data-test-status]');
  const busy = ts.dataset.busy === '1';
  if (!busy && state.test.key && !fresh) { ts.textContent = 'You changed the email since the test. Send yourself another one.'; ts.className = 'sl-status warn'; }
  else if (!busy && fresh && !ts.classList.contains('ok')) { ts.innerHTML = state.test.html; ts.className = 'sl-status ok'; }
  else if (!busy && !state.test.key && !ts.classList.contains('bad')) { ts.textContent = state.account || off ? '' : 'Choose the sending account first (step 2).'; ts.className = 'sl-status'; }
  const plan = currentPlan();
  const draft = mode() === 'draft';
  const k = plan.now.length;
  go.textContent = k ? `${draft ? 'Create' : 'Send to'} ${n(k, draft ? 'draft' : 'person', draft ? 'drafts' : 'people')}` : draft ? 'Create drafts' : 'Send';
  let why = '';
  if (off) why = '';
  else if (!state.prep || !state.prep.ready.length) why = state.prep ? 'Nobody on this list is ready to send to.' : 'Add a list first.';
  else if (!state.account) why = 'Choose the sending account (step 2).';
  else if (!fresh) why = 'Send yourself a test first (step 3).';
  else if (!k) why = plan.reason === 'daily' ? 'This mailbox has reached today’s limit. Send the rest tomorrow.' : '';
  else {
    why = `${draft ? 'Drafts go into' : 'From'} ${state.account}. ${eta(k, SEND_GAP_MS)[0].toUpperCase() + eta(k, SEND_GAP_MS).slice(1)}; keep this page open.`;
    if (plan.later.length) why += ` ${plan.later.length.toLocaleString('en-US')} more ${plan.reason === 'daily' ? 'tomorrow (daily limit)' : 'in the next run'}.`;
  }
  hint.textContent = why;
  go.disabled = off || state.running || !k || !state.account || !fresh;
}

async function sendAll() {
  if (state.running) return;
  const draft = mode() === 'draft';
  const tP = transport(draft ? 'draft' : 'send'); // inside the click, in case Google needs its window
  tP.catch(() => {});
  const plan0 = currentPlan();
  const ok = await confirmBox({
    title: draft ? `Create ${n(plan0.now.length, 'draft', 'drafts')}?` : `Send the card to ${n(plan0.now.length, 'person', 'people')}?`,
    body: esc(draft ? `Drafts go into ${state.account}. Nothing is sent.` : `From ${state.account}, one email each. You can stop at any time.`),
    ok: draft ? 'Create drafts' : 'Send now', danger: false,
  });
  if (!ok) return;
  let send;
  try { send = await tP; } catch (e) { return toast(e.message, { bad: true }); }
  state.running = true; state.stop = false;
  renderAll();
  await refreshCheck(); // someone else may have sent to some of them meanwhile
  const plan = currentPlan();
  const p = state.prep;
  const listName = $('[data-list-name]').value.trim() || state.listName;
  const jobs = plan.now.map((r) => ({ key: r.email, to: r.email, person: r, raw: () => mime(r) }));
  const go = $('[data-go]'); const stopBtn = $('[data-stop]'); const bar = $('[data-bar]'); const text = $('[data-progress-text]');
  go.disabled = true; stopBtn.hidden = false;
  $('[data-progress]').hidden = false; bar.max = jobs.length || 1; bar.value = 0;
  $('[data-summary]').innerHTML = '';
  const verb = draft ? 'Created' : 'Sent';
  text.textContent = `${verb} 0 of ${jobs.length.toLocaleString('en-US')} · ${eta(jobs.length)} left`;
  const res = await runSends({
    jobs, send, shouldStop: () => state.stop,
    record: draft ? async () => {} : server() ? async (job) => { state.sentHere.add(job.key); } : async (job) => {
      state.sentHere.add(job.key);
      for (let i = 0; i < 3; i++) {
        const r = await api('admin/send/record', { method: 'POST', body: { email: job.key, list: listName, account: state.account, via: state.sim ? 'outbox' : 'gmail' } });
        if (r.ok) return;
        await new Promise((ok2) => setTimeout(ok2, 800 * (i + 1)));
      }
      throw new Error('not recorded');
    },
    onProgress: ({ done, total, failed }) => {
      bar.value = done;
      text.textContent = `${verb} ${(done - failed).toLocaleString('en-US')} of ${total.toLocaleString('en-US')}${failed ? ` · ${failed} failed` : ''} · ${eta(total - done)} left`;
    },
  });
  if (draft) for (const s of res.sent) state.sentHere.add(s.key);
  state.running = false;
  stopBtn.hidden = true; $('[data-progress]').hidden = true;
  summary(res, plan, p, draft);
  await refreshCheck();
}

function summary(res, plan, p, draft) {
  const skipped = p.invalid.length + p.duplicates + p.alreadySent.length + p.doNotEmail.length;
  const left = res.notAttempted.length + plan.later.length;
  const problem = authProblem(res.stopped);
  const tile = (num, label, tone = '') => `<div class="sl-tile ${tone}"><b>${num.toLocaleString('en-US')}</b><span>${label}</span></div>`;
  const parts = [];
  if (res.failed.length) parts.push(`<details><summary>Failed (${res.failed.length})</summary><ul>${res.failed.slice(0, 100).map((f) => `<li>${esc(f.key)}: ${esc(f.error)}</li>`).join('')}</ul></details>`);
  if (res.unrecorded.length) parts.push(`<p class="sl-status warn">${n(res.unrecorded.length, 'message was', 'messages were')} sent but not saved as sent. Don’t send this list again from another computer today.</p>`);
  $('[data-summary]').innerHTML = `
    ${problem ? `<p class="sl-status bad">${esc(problem)}</p>` : res.stopped === 'user' ? '<p class="sl-status warn">Stopped. Nobody gets the card twice: press Send to carry on with the rest.</p>' : ''}
    <div class="sl-tiles">
      ${tile(res.sent.length, draft ? 'drafts created' : 'sent', 'ok')}
      ${tile(res.failed.length, 'failed', res.failed.length ? 'bad' : '')}
      ${tile(skipped, 'skipped')}
      ${left ? tile(left, 'not sent yet', 'warn') : ''}
    </div>
    <p class="hint">Skipped: ${[[p.alreadySent.length, 'already sent'], [p.doNotEmail.length, 'do not email'], [p.invalid.length, 'not valid'], [p.duplicates, p.duplicates === 1 ? 'duplicate' : 'duplicates']].filter(([v]) => v).map(([v, l]) => `${v.toLocaleString('en-US')} ${l}`).join(', ') || 'nobody'}.</p>
    ${draft && res.sent.length ? `<a class="btn btn-lichen" href="${esc(draftLink(state.account, ''))}" target="_blank" rel="noopener">Open Gmail drafts<span class="sr"> (opens in a new tab)</span></a>` : ''}
    ${parts.join('')}`;
  toast(draft ? `${n(res.sent.length, 'draft', 'drafts')} created` : `Card sent to ${n(res.sent.length, 'person', 'people')}`);
}

// ------------------------------------------------------------------ do-not-email
async function loadDne() {
  const r = await api('admin/do-not-email');
  if (!r.ok) return;
  state.dne = r.data.items || [];
  renderDne();
}
function renderDne() {
  $('[data-dne-count]').textContent = `(${state.dne.length.toLocaleString('en-US')})`;
  $('[data-dne-list]').innerHTML = state.dne.slice(0, 500).map((d) => `<li><span>${esc(d.email)}</span><button type="button" class="linkbtn" data-dne-remove="${esc(d.email)}">Remove</button></li>`).join('')
    || '<li class="muted">Nobody yet.</li>';
}
async function addDne() {
  const box = $('[data-dne-add]');
  const r = await api('admin/do-not-email', { method: 'POST', body: { emails: box.value } });
  if (!r.ok) return toast(r.data.error || 'Couldn’t add them.', { bad: true });
  box.value = r.data.invalid.join('\n');
  toast(r.data.invalid.length ? `Added ${r.data.added}. ${r.data.invalid.length} not valid.` : `Added ${n(r.data.added, 'address', 'addresses')}`, { bad: !!r.data.invalid.length });
  await loadDne();
  await refreshCheck();
}

// ------------------------------------------------------------------ wiring
function renderAll() { renderList(); renderEmail(); renderSend(); }

function wire() {
  $('[data-subject]').value = SUBJECT;
  $('[data-message]').value = listMessage();
  $('[data-signoff]').value = DEFAULT_SIGNOFF;
  const fileInput = $('[data-file]');
  fileInput.onchange = () => { useFile(fileInput.files[0]); fileInput.value = ''; };
  const drop = $('[data-drop]');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); useFile(e.dataTransfer.files[0]); });
  $('[data-paste-toggle]').onclick = (e) => {
    const open = $('[data-paste-box]').hidden;
    $('[data-paste-box]').hidden = !open;
    e.currentTarget.setAttribute('aria-expanded', String(open));
    if (open) $('[data-paste]').focus();
  };
  let t = 0;
  $('[data-paste]').addEventListener('input', (e) => {
    clearTimeout(t);
    const v = e.target.value;
    t = setTimeout(() => (v.trim() ? loadParsed(parseList(v), '') : (state.parsed = null, renderAll())), 350);
  });
  $('[data-use-clients]').onclick = useClients;
  $('[data-list-name]').addEventListener('input', (e) => { state.listName = e.target.value; });
  for (const sel of ['[data-subject]', '[data-message]', '[data-signoff]']) {
    $(sel).addEventListener('input', () => { renderEmail(); renderSend(); });
    $(sel).addEventListener('focus', (e) => { lastField = e.target; });
  }
  root.addEventListener('change', (e) => { if (e.target.matches('[data-map-field]')) chooseColumn(e.target.dataset.mapField, e.target.value); });
  root.addEventListener('change', (e) => { if (e.target.matches('[data-show]')) { state.previewAt = Number(e.target.value) || 0; renderEmail(); } });
  $('[data-reset]').onclick = () => { $('[data-subject]').value = SUBJECT; $('[data-message]').value = listMessage(); $('[data-signoff]').value = DEFAULT_SIGNOFF; renderEmail(); renderSend(); };
  $$('input[name="sl-mode"]').forEach((r) => r.addEventListener('change', renderSend));
  $('[data-test]').onclick = sendTest;
  $('[data-go]').onclick = sendAll;
  $('[data-stop]').onclick = () => { state.stop = true; $('[data-stop]').disabled = true; setTimeout(() => { $('[data-stop]').disabled = false; }, 1500); };
  $('[data-dne-save]').onclick = addDne;
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.insert) insertField(b.dataset.insert);
    else if (b.matches('[data-choose]')) chooseAccount();
    else if (b.matches('[data-prev]')) { state.previewAt -= 1; renderEmail(); }
    else if (b.matches('[data-next]')) { state.previewAt += 1; renderEmail(); }
    else if (b.dataset.count) { state.open = state.open === b.dataset.count ? '' : b.dataset.count; renderList(); }
    else if (b.dataset.dneRemove) {
      const r = await api('admin/do-not-email', { method: 'DELETE', body: { email: b.dataset.dneRemove } });
      if (!r.ok) return toast(r.data.error || 'Couldn’t remove it.', { bad: true });
      await loadDne(); await refreshCheck();
    }
  });
  window.addEventListener('beforeunload', (e) => { if (state.running) { e.preventDefault(); e.returnValue = ''; } });
}

async function boot() {
  const me = await api('me');
  if (!me.ok) { root.innerHTML = `<div class="gate"><div>${tryAgainHtml('We couldn’t load the page', me.data.error).replace(/h3>/g, 'h1>')}</div></div>`; return; }
  state.me = me.data;
  $('[data-who]').textContent = me.data.email;
  if (me.data.via !== 'dev') {
    const b = $('[data-signout]'); b.hidden = false;
    b.onclick = () => { location.href = 'https://auth.overyondrdev.com/logout?return=' + encodeURIComponent(location.origin + '/admin/send'); };
  }
  if (!me.data.isAdmin) {
    root.innerHTML = `<div class="gate"><div><h1>Card team only</h1><p>This page is for the people sending the cards. Ask an admin to add you if you need access.</p>
      <a class="btn btn-primary" href="/">Go to my list</a></div></div>`;
    return;
  }
  state.sim = !!me.data.staging;
  if (me.data.sender) state.account = me.data.sender.from; // the server sends from the signed-in address
  else setupGoogle();
  shell();
  wire();
  renderAll();
  loadDne();
  if (new URLSearchParams(location.search).get('from') === 'clients') useClients();
}
boot();
