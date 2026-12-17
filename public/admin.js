// Card team admin: everyone's clients and who added them, contributors, uploads, export, access and settings.
import { emptyFilters, filtersFromQuery, filtersToQuery, applyFilters, needsVerification, uploaders, personName, verifyMessage, addressListText, ARCHIVED, isArchived } from './admin-filters.js';
import { makeDialog, providerText, api, tryAgainHtml, esc, $, $$, addressHtml, addressLines, statusPill, STATUS, ICONS, toast, confirmBox, clientSheet, relTime, longDate, shortDate, countryName, diffHtml } from './shared.js';
import { pacificToIso, isoToPacific, pacificLabel } from './closing.js';

const root = $('[data-root]');
// Filters live in the URL query (?added_by=…&verify=1#clients) so the card team can share a filtered view.
const state = { me: null, tab: 'overview', ov: null, items: [], names: {}, filters: filtersFromQuery(location.search) };

async function boot() {
  const me = await api('me');
  if (!me.ok) { root.innerHTML = `<div class="gate"><div>${tryAgainHtml('We couldn’t load the page', me.data.error).replace(/h3>/g, 'h1>')}</div></div>`; return; }
  state.me = me.data;
  $('[data-who]').textContent = me.data.email;
  if (!me.data.isAdmin) {
    root.innerHTML = `<div class="gate"><div><h1>Card team only</h1><p>This page is for the people sending the cards. Ask an admin to add you if you need access.</p>
      <a class="btn btn-primary" href="/">Go to my list</a></div></div>`;
    return;
  }
  if (me.data.via !== 'dev') {
    const b = $('[data-signout]'); b.hidden = false;
    b.onclick = () => { location.href = 'https://auth.overyondrdev.com/logout?return=' + encodeURIComponent(location.origin + '/admin'); };
  }
  const fromHash = location.hash.slice(1);
  if (['overview', 'clients', 'people', 'access', 'settings'].includes(fromHash)) state.tab = fromHash;
  shell();
  await refresh();
}

function shell() {
  root.innerHTML = `
    <div class="admin-head">
      <div><h1>Christmas card list</h1><p data-head-sub>Everything your colleagues have added, in one place.</p></div>
      <div class="tools"><a class="btn" href="/admin/send" data-send-list>Send the card to a list</a><a class="btn btn-primary" href="/api/admin/export.csv" data-export download>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 4v12m0 0-5-5m5 5 5-5M4 20h16" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
        Export all (CSV)</a></div>
    </div>
    <div class="tabs" role="tablist">
      ${[['overview', 'Overview'], ['clients', 'All clients'], ['people', 'Who added what'], ['access', 'Admins'], ['settings', 'Settings']]
        .map(([k, l]) => `<button role="tab" type="button" data-tab="${k}" aria-selected="${state.tab === k}">${l}</button>`).join('')}
    </div>
    <section data-view></section>`;
}

async function refresh() {
  const [ov, list] = await Promise.all([api('admin/overview'), api('clients?scope=all&archived=include')]);
  if (!ov.ok || !list.ok) {
    // Already retried. Data on screen stays; with nothing yet, say so with Try again (not an empty list).
    const msg = (!ov.ok ? ov : list).data.error;
    if (state.ov) { toast(msg || 'We couldn’t refresh. Please try again.'); return; }
    root.innerHTML = `<div class="gate"><div>${tryAgainHtml('We couldn’t load the card list', msg).replace(/h3>/g, 'h1>')}</div></div>`;
    return;
  }
  state.ov = ov.data;
  state.items = list.data.items || [];
  await loadNames([...new Set(state.items.map((c) => c.added_by))]);
  const t = state.ov.totals || {};
  $('[data-head-sub]').textContent = t.total ? `${t.total} clients from ${t.contributors} colleague${t.contributors === 1 ? '' : 's'}${t.needs_review ? ` · ${t.needs_review} need a look` : ''}` : 'Nothing added yet. Share cards.overyondrdev.com with the team.';
  view();
}

// Names for the people who added clients, from the Yondr directory (auth.overyondrdev.com, same source as the
// people picker). Best effort: if it's slow or unavailable, emails are shown instead.
async function loadNames(emails) {
  const want = emails.filter((e) => !(e in state.names));
  if (!want.length) return;
  const get = async (batch) => {
    const r = await fetch('https://auth.overyondrdev.com/api/people/lookup?emails=' + encodeURIComponent(batch.join(',')), { credentials: 'include', headers: { accept: 'application/json' } });
    if (!r.ok) return;
    for (const p of (await r.json()).people || []) if (p.email && p.name) state.names[p.email.toLowerCase()] = p.name;
  };
  const batches = [];
  for (let i = 0; i < want.length; i += 100) batches.push(get(want.slice(i, i + 100)).catch(() => {}));
  await Promise.race([Promise.all(batches), new Promise((r) => setTimeout(r, 2000))]);
  for (const e of want) if (!(e in state.names)) state.names[e] = '';
}
const nameOf = (email) => personName(email, state.names);
const syncUrl = () => history.replaceState(null, '', location.pathname + (state.tab === 'clients' ? filtersToQuery(state.filters) : '') + '#' + state.tab);

function view() {
  $$('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === state.tab)));
  syncUrl();
  const v = $('[data-view]');
  ({ overview, clients, people, access, settings })[state.tab](v);
}

// ------------------------------------------------------------------ overview
function overview(v) {
  const t = state.ov.totals || {};
  const total = t.total || 0;
  const ok = (t.verified || 0) + (t.reviewed || 0);
  const max = Math.max(1, ...state.ov.contributors.map((c) => c.total));
  const verb = { added: 'added', imported: 'uploaded', edited: 'edited', deleted: 'deleted', archived: 'removed (archived)', restored: 'restored', reviewed: 'marked as checked' };
  v.innerHTML = `
    <div class="kpis">
      <div class="kpi dark"><small>Cards to send</small><b>${total}</b><span>${t.countries || 0} countr${t.countries === 1 ? 'y' : 'ies'}${t.archived ? ` · ${t.archived} archived` : ''}</span></div>
      <div class="kpi"><small>Ready to send</small><b>${total ? Math.round(((total - (t.needs_review || 0)) / total) * 100) : 0}%</b><span>${ok} verified · ${t.unverified || 0} basic check</span></div>
      <div class="kpi"><small>Need a look</small><b>${t.needs_review || 0}</b><span>${t.needs_review ? '<button class="btn btn-text btn-sm" type="button" data-goto-review style="padding:0">Review them →</button>' : 'All clear'}</span></div>
      <div class="kpi"><small>Colleagues</small><b>${t.contributors || 0}</b><span>have added clients</span></div>
    </div>
    <div class="split split-3">
      <div class="panel"><h3>Who has added clients</h3>
        ${state.ov.contributors.length ? `<div class="bars">${state.ov.contributors.map((c) => `
          <div class="bar"><button type="button" data-person="${esc(c.added_by)}" title="${esc(c.added_by)}">${esc(nameOf(c.added_by))}</button>
            <span class="track"><i style="width:${(c.total / max) * 100}%"></i></span><b>${c.total}</b></div>`).join('')}</div>` : '<p class="sub">No one yet.</p>'}
      </div>
      <div class="panel"><h3>By department</h3>
        ${(state.ov.departments || []).length ? `<div class="bars">${state.ov.departments.map((x) => `
          <div class="bar"><button type="button" data-dept="${esc(x.department)}">${esc(x.department)}</button>
            <span class="track"><i style="width:${(x.total / Math.max(1, ...state.ov.departments.map((y) => y.total))) * 100}%"></i></span><b>${x.total}</b></div>`).join('')}</div>` : '<p class="sub">No clients yet.</p>'}
      </div>
      <div class="panel"><h3>Recent activity</h3>
        ${state.ov.activity.length ? `<ul class="feed">${state.ov.activity.slice(0, 8).map((a) => `
          <li><span><b>${esc(a.actor.split('@')[0])}</b> ${verb[a.action] || esc(a.action)} ${a.action === 'imported'
            ? `${a.detail.count} client${a.detail.count === 1 ? '' : 's'}${a.detail.filename ? ` from ${esc(a.detail.filename)}` : ''}`
            : esc(a.detail.name || '')}</span><time datetime="${esc(a.created_at)}" title="${esc(longDate(a.created_at))}">${esc(relTime(a.created_at))}</time></li>`).join('')}</ul>` : '<p class="sub">Nothing yet.</p>'}
      </div>
    </div>`;
}

// ------------------------------------------------------------------ all clients
// Filter bar: same structure as the Ad Campaigns portal's toolbar (search pill + chip row, then a row of selects with
// a custom arrow inside the box), in this app's colours. Logic lives in admin-filters.js.
const filtered = () => applyFilters(state.items, state.filters);
function exportHref() {
  return '/api/admin/export.csv' + filtersToQuery(state.filters);
}
// The closed page's "Send to many" with exactly these clients (it applies the same filters to the full list).
function sendHref() {
  const q = filtersToQuery(state.filters);
  return '/closed-preview?scope=all' + (q ? '&' + q.slice(1) : '') + '#many';
}
// "Send the card to a list" (/admin/send) with exactly these clients, from a Yondr mailbox.
function sendListHref() {
  const q = filtersToQuery(state.filters);
  return '/admin/send?from=clients' + (q ? '&' + q.slice(1) : '');
}
const opt = (value, label, current) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`;
function clients(v) {
  const f = state.filters;
  const countries = [...new Set(state.items.map((c) => c.country))].sort();
  const depts = [...new Set(state.items.map((c) => c.department || 'Not set'))].sort();
  const uploads = state.ov.uploads || [];
  // Counts in the "Added by" list follow the Archived filter (hidden by default).
  const people = uploaders(applyFilters(state.items, { ...emptyFilters(), archived: f.archived }), state.names);
  // A link to someone who no longer has clients still shows them as an option, so the select never lies.
  if (f.added_by && !people.some((p) => p.email === f.added_by)) people.push({ email: f.added_by, name: nameOf(f.added_by), total: 0, needs: 0 });
  v.innerHTML = `
    <div class="filters" role="search" aria-label="Filter clients">
      <div class="f-row">
        <label class="f-search"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="2"/><path d="m20 20-3.5-3.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          <span class="sr">Search</span><input type="search" placeholder="Search everything" value="${esc(f.q)}" data-f="q" /></label>
        <button type="button" class="chip f-verify" data-verify aria-pressed="${f.verify === '1'}" title="Addresses the check flagged that nobody has confirmed yet">${ICONS.warn}<span>Needs verification</span><i data-verify-count></i></button>
        <span class="grow"></span>
        <a class="btn btn-sm" href="${esc(exportHref())}" download data-export-filtered>Export these</a>
        ${state.me.settings.cardRetired ? '' : `<a class="btn btn-sm" href="${esc(sendHref())}" data-send-filtered title="Gmail drafts of the digital card for the clients shown here that have an email">Send the card to these</a>
          <a class="btn btn-sm" href="${esc(sendListHref())}" data-send-list-filtered title="Send the card to the clients shown here from a Yondr mailbox">Send from a mailbox</a>`}
      </div>
      <div class="f-row">
        <select data-f="added_by" aria-label="Added by">${opt('', 'Added by anyone', f.added_by)}${people.map((p) => opt(p.email, `${p.name} (${p.total})`, f.added_by)).join('')}</select>
        <select data-f="status" aria-label="Address status">${opt('', 'Any status', f.status)}${Object.entries(STATUS).map(([k, s]) => opt(k, s.label, f.status)).join('')}</select>
        <select data-f="department" aria-label="Department">${opt('', 'All departments', f.department)}${depts.map((x) => opt(x, x, f.department)).join('')}</select>
        <select data-f="country" aria-label="Country">${opt('', 'All countries', f.country)}${countries.map((c) => opt(c, countryName(c), f.country)).join('')}</select>
        <select data-f="archived" aria-label="Archived clients">${Object.entries(ARCHIVED).map(([k, l]) => opt(k, l, f.archived)).join('')}</select>
        ${uploads.length ? `<select data-f="upload" aria-label="Upload">${opt('', 'Any upload', f.upload)}${uploads.map((u) => opt(String(u.id), `${u.filename || 'Upload'} · ${nameOf(u.added_by)} · ${shortDate(u.created_at)}`, f.upload)).join('')}</select>` : ''}
        <button type="button" class="linkbtn" data-clear hidden>Clear filters</button>
      </div>
    </div>
    <div data-contact></div>
    <div data-table></div>`;
  $$('[data-f]', v).forEach((el) => el.addEventListener(el.tagName === 'INPUT' ? 'input' : 'change', () => { state.filters[el.dataset.f] = el.value; update(); }));
  update();
}
// Everything that depends on the filters, without rebuilding the bar (keeps focus and typing in place).
function update() {
  const f = state.filters;
  const v = $('[data-view]');
  syncUrl();
  $('[data-export-filtered]', v).href = exportHref();
  const send = $('[data-send-filtered]', v);
  if (send) send.href = sendHref();
  $('[data-verify]', v).setAttribute('aria-pressed', String(f.verify === '1'));
  $('[data-verify-count]', v).textContent = applyFilters(state.items, f, 'verify').filter(needsVerification).length;
  $('[data-clear]', v).hidden = !Object.values(f).some(Boolean);
  $('[data-f="archived"]', v).value = f.archived;
  contact();
  table();
}
// The selected uploader, with an email link; or, for "Needs verification" across everyone, who has addresses to confirm.
function contact() {
  const f = state.filters;
  const box = $('[data-contact]');
  if (f.added_by) {
    const mine = state.items.filter((c) => c.added_by === f.added_by && !isArchived(c));
    const flagged = mine.filter(needsVerification);
    const name = nameOf(f.added_by);
    const first = name === f.added_by ? f.added_by.split('@')[0] : name.split(/\s+/)[0];
    box.innerHTML = `<div class="contact">
      <div class="contact-who"><b>${esc(name)}</b><span>${name === f.added_by ? '' : esc(f.added_by) + ' · '}${mine.length} client${mine.length === 1 ? '' : 's'} · ${flagged.length ? `<strong>${flagged.length} need${flagged.length === 1 ? 's' : ''} verification</strong>` : 'nothing to verify'}</span></div>
      <div class="contact-actions">
        ${flagged.length ? `<button type="button" class="btn btn-sm btn-primary" data-message="${esc(f.added_by)}" aria-haspopup="dialog">Email ${esc(first)}</button>` : ''}
        ${flagged.length && f.verify !== '1' ? `<button type="button" class="btn btn-sm" data-verify-on>Show the ${flagged.length} to verify</button>` : ''}
        <button type="button" class="btn btn-sm" data-copy>Copy this list</button>
      </div></div>`;
    return;
  }
  if (f.verify === '1') {
    const who = uploaders(applyFilters(state.items, f, 'added_by'), state.names).filter((p) => p.needs);
    box.innerHTML = who.length ? `<div class="contact contact-list"><h3>Who needs to confirm addresses</h3>
      <ul>${who.map((p) => `<li><span class="contact-who"><b>${esc(p.name)}</b>${p.name === p.email ? '' : `<span>${esc(p.email)}</span>`}</span>
        <span class="count">${p.needs} to verify</span>
        <span class="contact-actions"><button type="button" class="btn btn-sm" data-pick="${esc(p.email)}" aria-label="Show ${esc(p.name)}’s addresses to verify">Show</button>
        <button type="button" class="btn btn-sm" data-message="${esc(p.email)}" aria-haspopup="dialog" aria-label="Email ${esc(p.name)}">Email</button></span></li>`).join('')}</ul>
      <button type="button" class="btn btn-text btn-sm" data-copy>Copy all ${filtered().length} as text</button></div>` : '';
    return;
  }
  box.innerHTML = '';
}
async function copyText(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); return true; }
  catch { toast('Couldn’t copy. Select the text and copy it instead.', { bad: true }); return false; }
}
function copyList() {
  const list = filtered();
  copyText(addressListText(list, addressLines), `Copied ${list.length} address${list.length === 1 ? '' : 'es'}`);
}
// A ready-to-send message to the colleague about their flagged addresses. Nothing is sent from here (no mailto):
// the admin copies it and sends it by email, Slack or Teams. Native modal <dialog>: Esc closes, the rest of the page
// is inert while it's open, and focus goes back to the button that opened it.
function openMessage(email, opener) {
  const flagged = state.items.filter((c) => c.added_by === email && needsVerification(c));
  const name = nameOf(email);
  const m = verifyMessage({ person: { email, name }, flagged, lines: addressLines, settings: state.me.settings });
  const d = makeDialog('modal msg', `
    <div class="d-head"><div><h2 id="msg-title">Message to ${esc(name === email ? email.split('@')[0] : name)}</h2>
      <p>Ready to send by email, Slack or Teams. Nothing is sent from here.</p></div>
      <button class="icon-btn" type="button" data-msg-close aria-label="Close">${ICONS.close}</button></div>
    <div class="d-body">
      <dl class="msg-meta">
        <div><dt>Send to</dt><dd><span class="msg-email">${esc(email)}</span><button class="btn btn-sm" type="button" data-msg-copy="email" aria-label="Copy email address ${esc(email)}">Copy</button></dd></div>
        <div><dt>Subject</dt><dd>${esc(m.subject)}</dd></div>
      </dl>
      <div class="msg-text" tabindex="0" role="region" aria-label="Message">${esc(m.body)}</div>
    </div>
    <div class="d-foot"><span class="grow">${flagged.length} address${flagged.length === 1 ? '' : 'es'} to confirm</span>
      <button class="btn" type="button" data-msg-copy="list">Copy as list only</button>
      <button class="btn btn-primary" type="button" data-msg-copy="message">Copy message</button></div>`);
  d.setAttribute('aria-labelledby', 'msg-title');
  d.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.matches('[data-msg-close]')) d.close();
    else if (b.dataset.msgCopy === 'email') copyText(email, 'Email address copied');
    else if (b.dataset.msgCopy === 'list') copyText(m.list, 'List copied');
    else if (b.dataset.msgCopy === 'message') copyText(m.text, 'Message copied, with its subject line');
  });
  d.addEventListener('close', () => {
    const back = opener && opener.isConnected ? opener : $('[data-f="added_by"]');
    if (back) back.focus();
  });
  d.showModal();
  $('[data-msg-copy="message"]', d).focus();
}
function table() {
  const list = filtered();
  const box = $('[data-table]');
  if (!list.length) { box.innerHTML = `<div class="empty"><h3>${state.items.length ? (state.filters.verify === '1' ? 'Nothing to verify' : 'No matches') : 'No clients yet'}</h3><p>${state.items.length ? (state.filters.verify === '1' ? 'Every address matching these filters has passed the check or been confirmed.' : 'Try clearing a filter.') : 'Once colleagues add clients, they’ll appear here.'}</p></div>`; return; }
  box.innerHTML = `<p class="sub" style="margin:0 0 10px" role="status">${list.length} client${list.length === 1 ? '' : 's'}</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Recipient</th><th>Address</th><th>Status</th><th>Department</th><th>Added by</th><th>Added</th></tr></thead>
      <tbody>${list.map((c) => `<tr data-id="${c.id}" tabindex="0">
        <td><b>${esc(c.name)}</b>${c.company || c.title ? `<div class="muted">${esc([c.title, c.company].filter(Boolean).join(', '))}</div>` : ''}${c.notes ? `<div class="muted" title="${esc(c.notes)}">📝 ${esc(c.notes.slice(0, 60))}${c.notes.length > 60 ? '…' : ''}</div>` : ''}</td>
        <td class="addr">${esc(addressLines(c).join(', '))}${needsVerification(c) && (c.verification?.issues || []).length ? `<div class="muted">${esc(c.verification.issues[0].message)}</div>` : ''}</td>
        <td>${isArchived(c) ? '<span class="status s-archived">Archived</span>' : statusPill(c.status)}${c.kept_as_entered && !isArchived(c) ? '<div class="muted" style="margin-top:4px">Kept as entered</div>' : ''}</td>
        <td>${c.department ? esc(c.department) : '<span class="muted">Not set</span>'}</td>
        <td>${esc(nameOf(c.added_by))}${nameOf(c.added_by) !== c.added_by ? `<div class="muted">${esc(c.added_by)}</div>` : ''}${c.source === 'bulk' ? '<div class="muted">From an upload</div>' : ''}</td>
        <td><span title="${esc(longDate(c.created_at))}">${esc(shortDate(c.created_at))}</span></td>
      </tr>`).join('')}</tbody></table></div>`;
}

function openClient(id) {
  const c = state.items.find((x) => x.id === id);
  if (!c) return;
  const v = c.verification || {};
  const s = clientSheet({
    title: c.name, subtitle: `Added by ${c.added_by} · ${longDate(c.created_at)}${c.updated_by && c.updated_at !== c.created_at ? ` · edited by ${c.updated_by}` : ''}`,
    client: c, saveLabel: 'Save changes', focusIssue: c.status === 'needs_review', departments: state.me.settings.departments,
    submit: (body) => api('clients/' + id, { method: 'PUT', body }),
    async onDone(data) { Object.assign(c, data.client); toast('Saved'); await refresh(); },
  });
  // Admin extras at the top of the form: status, suggestion, mark as checked, delete.
  const extras = document.createElement('div');
  extras.className = 'note-box';
  extras.style.cssText = 'display:grid;gap:10px;margin-bottom:18px;background:#fff;border:1px solid var(--line)';
  extras.innerHTML = `
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">${statusPill(c.status)}<span class="provider">${esc(providerText(v.provider, c.country))}${v.checkedAt ? ' · ' + esc(shortDate(v.checkedAt)) : ''}${c.reviewed_by ? ' · checked by ' + esc(c.reviewed_by) : ''}</span></div>
    ${(v.issues || []).length ? `<ul class="issues">${v.issues.map((i) => `<li>${ICONS.info}<span>${esc(i.message)}</span></li>`).join('')}</ul>` : ''}
    ${v.suggestion && c.status === 'needs_review' ? `<div class="addr-card"><h4>Suggested address</h4><address>${diffHtml(c, v.suggestion, v.changed || [])}</address>
      <button class="btn btn-sm btn-primary" type="button" data-apply style="margin-top:10px">Use this address</button></div>` : ''}
    ${isArchived(c) ? `<p class="archived-note" role="status"><b>Archived</b> by ${esc(nameOf(c.archived_by || ''))} · ${esc(longDate(c.archived_at))}. Not in the list or the exports until it’s restored.</p>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      ${!isArchived(c) && (c.status === 'needs_review' || c.status === 'unverified') ? '<button class="btn btn-sm" type="button" data-reviewed>Mark address as checked</button>' : ''}
      ${isArchived(c) ? '<button class="btn btn-sm btn-primary" type="button" data-restore>Restore client</button>' : '<button class="btn btn-sm btn-danger" type="button" data-remove>Remove client</button>'}
    </div>`;
  $('[data-form]', s.dialog).prepend(extras);
  extras.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.matches('[data-apply]')) {
      s.fill({ ...c, ...v.suggestion });
      $('[data-save]', s.dialog).click();
    } else if (t.matches('[data-reviewed]')) {
      const r = await api(`clients/${id}/review`, { method: 'POST', body: {} });
      if (!r.ok) return toast(r.data.error || 'Couldn’t update.', { bad: true });
      s.dialog.close(); toast('Marked as checked'); await refresh();
    } else if (t.matches('[data-remove]')) {
      const ok = await confirmBox({ title: `Remove ${c.name}?`, body: `Added by ${esc(c.added_by)}. They won’t get a card. Nothing is deleted: you can restore them from <b>Archived only</b>.`, ok: 'Remove' });
      if (!ok) return;
      const r = await api('clients/' + id, { method: 'DELETE' });
      if (!r.ok) return toast(r.data.error || 'Couldn’t remove.', { bad: true });
      s.dialog.close(); toast(`${c.name} removed (archived)`); await refresh();
    } else if (t.matches('[data-restore]')) {
      const r = await api(`clients/${id}/restore`, { method: 'POST', body: {} });
      if (!r.ok) return toast(r.data.error || 'Couldn’t restore.', { bad: true });
      s.dialog.close(); toast(`${c.name} restored`); await refresh();
    }
  });
}

// ------------------------------------------------------------------ people
function people(v) {
  const list = state.ov.contributors;
  const uploads = state.ov.uploads || [];
  v.innerHTML = `
    <div class="split">
      <div class="panel"><h3>Colleagues</h3>
        ${list.length ? `<div class="table-wrap" style="box-shadow:none"><table><thead><tr><th>Who</th><th>Clients</th><th>Need a look</th><th>Last added</th></tr></thead>
          <tbody>${list.map((p) => `<tr data-person-row="${esc(p.added_by)}" tabindex="0"><td><b>${esc(nameOf(p.added_by))}</b>${nameOf(p.added_by) !== p.added_by ? `<div class="muted">${esc(p.added_by)}</div>` : ''}${p.bulk ? `<div class="muted">${p.bulk} from uploads</div>` : ''}</td>
          <td>${p.total}</td><td>${p.needs_review ? `<span class="status s-needs_review">${p.needs_review}</span>` : '–'}</td><td>${esc(relTime(p.last_at))}</td></tr>`).join('')}</tbody></table></div>` : '<p class="sub">No one has added clients yet.</p>'}
      </div>
      <div class="panel"><h3>Uploads</h3>
        ${uploads.length ? `<ul class="feed">${uploads.map((u) => `<li><span><b>${esc(u.filename || 'Upload')}</b> · ${u.row_count} client${u.row_count === 1 ? '' : 's'}</span>
          <time>${esc(u.added_by)} · ${esc(longDate(u.created_at))}</time>
          <span><button class="btn btn-text btn-sm" type="button" data-upload-view="${u.id}" style="padding-left:0">View these clients →</button></span></li>`).join('')}</ul>` : '<p class="sub">No uploads yet.</p>'}
      </div>
    </div>`;
}

// ------------------------------------------------------------------ access
// Every admin sees who has access and the change log. Only owners can add or remove admins and make or unmake
// owners; the server enforces it (src/api.js manageAccess) and always keeps at least one owner.
const ACCESS_VERB = { admin_added: 'made an admin', admin_removed: 'removed as admin', owner_added: 'made an owner', owner_removed: 'no longer an owner' };
async function access(v) {
  v.innerHTML = '<div class="spinner"></div>';
  const r = await api('admin/admins');
  const list = r.data.admins || [];
  const can = !!r.data.canManage;
  const owners = list.filter((a) => a.role === 'owner');
  const row = (a) => {
    const self = a.email === state.me.email;
    const acts = !can ? '' : a.role === 'owner'
      ? (owners.length > 1 ? `<button class="btn btn-sm" type="button" data-unowner="${esc(a.email)}">Make admin</button>` : '')
      : `<button class="btn btn-sm" type="button" data-owner="${esc(a.email)}">Make owner</button>${self ? '' : `<button class="icon-btn" type="button" data-rm-admin="${esc(a.email)}" aria-label="Remove ${esc(a.email)}">${ICONS.trash}</button>`}`;
    return `<div class="person"><div><b>${esc(a.email)}</b><div class="muted" style="font-size:13px;color:var(--moss)">${a.added_by ? 'Added by ' + esc(a.added_by) : 'Set up with the app'}</div></div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="role">${esc(a.role)}</span>${acts}</div></div>`;
  };
  const log = r.data.log || [];
  v.innerHTML = `<div class="panel" style="max-width:680px"><h3>Who can open this admin page</h3>
    <p class="sub" style="margin:-6px 0 14px">Everyone with an @overyondr.com email can add clients. Admins can also see everyone’s clients, edit them and export the list.
      <b>Owners</b> also decide who is an admin or an owner; there is always at least one owner.</p>
    <div class="people" data-admin-list>${list.map(row).join('')}</div>
    ${can ? `<form class="inline-form" data-add-admin><label class="sr" for="new-admin">Colleague to make an admin</label><input id="new-admin" type="email" data-people placeholder="Start typing a name" autocomplete="off" required /><button class="btn btn-primary" type="submit">Add admin</button></form>`
      : `<p class="sub" data-owners-only>Only owners can add or remove admins. Ask ${owners.length ? esc(owners.map((o) => o.email).join(' or ')) : 'an owner'}.</p>`}
    ${log.length ? `<h3 style="margin-top:22px">Changes</h3><ul class="feed">${log.slice(0, 20).map((x) => `<li><span><b>${esc(x.target)}</b> ${esc(ACCESS_VERB[x.action] || x.action)} by ${esc(x.actor)}${x.via === 'ops' ? ' (via Ops)' : ''}</span><time datetime="${esc(x.created_at)}">${esc(longDate(x.created_at))}</time></li>`).join('')}</ul>` : ''}
  </div>`;
  const form = $('[data-add-admin]', v);
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#new-admin', v).value.trim();
    const res = await api('admin/admins', { method: 'POST', body: { email } });
    if (!res.ok) return toast(res.data.error || 'Couldn’t add.', { bad: true });
    toast(`${email} is now an admin`); access(v);
  });
}
async function changeOwner(email, make) {
  const ok = await confirmBox(make
    ? { title: 'Make owner?', body: `${esc(email)} will be able to add and remove admins and owners.`, ok: 'Make owner', danger: false }
    : { title: 'Make admin instead of owner?', body: `${esc(email)} stays an admin but can no longer change who has access.`, ok: 'Make admin', danger: false });
  if (!ok) return;
  const r = await api('admin/owners', { method: make ? 'POST' : 'DELETE', body: { email } });
  if (!r.ok) return toast(r.data.error || 'Couldn’t change.', { bad: true });
  toast(make ? `${email} is now an owner` : `${email} is now an admin`);
  access($('[data-view]'));
}

// ------------------------------------------------------------------ settings
function closesNote(s) {
  if (!s.closesAt) return 'No automatic close is set.';
  return (s.closedByTime ? 'Closed since ' : 'Closes ') + esc(pacificLabel(s.closesAt)) + '.';
}
// Both dates side by side, so the display-only deadline can't be mistaken for the closing time.
function seasonText(s) {
  const now = s.cardRetired ? 'Retired: the digital card has ended; the list is closed.' : s.registrationClosed ? 'Closed: staff can see but not change their lists.' : 'Open: staff can add and change clients.';
  return `<b>Right now:</b> ${esc(now)}<br><b>Deadline shown to staff:</b> ${s.deadline ? esc(s.deadline) + ' (display only)' : 'none'}<br><b>Registration closes at:</b> ${s.closesAt ? esc(pacificLabel(s.closesAt)) : 'not set'}${s.closed ? ' · closed now by “Close the list now”' : ''}`;
}
function settings(v) {
  const s = state.me.settings;
  const cl = isoToPacific(s.closesAt);
  v.innerHTML = `<div class="panel settings">
    <h3>Settings</h3>
    <div class="note-box season" data-season role="status">${seasonText(s)}</div>
    <label class="field"><span>Deadline shown to staff (doesn’t close the list) <small>(a date on the staff page only; to close the list, use “Registration closes at” or “Close the list now” below)</small></span><input type="date" data-s="deadline" value="${esc(s.deadline)}" /></label>
    <label class="field"><span>Message under the headline <small>(optional, replaces the default)</small></span>
      <textarea data-s="message" rows="3" placeholder="Add the clients and partners you’d like us to send a card to…">${esc(s.message)}</textarea></label>
 <label class="field"><span>Departments <small>(one per line, shown in the dropdown)</small></span>
      <textarea data-s="departments" rows="8">${esc(s.departments.join('\n'))}</textarea></label>
    <fieldset class="field closes">
      <legend>Registration closes at <small>(Pacific Time; leave the date empty for no automatic close)</small></legend>
      <div class="closes-row">
        <label><span class="sr">Closing date</span><input type="date" data-s="closes_date" value="${esc(cl.date)}" /></label>
        <label><span class="sr">Closing time (Pacific)</span><input type="time" data-s="closes_time" value="${esc(cl.time)}" step="60" /></label>
        <span class="closes-tz" aria-hidden="true">PT</span>
      </div>
      <p class="sub closes-note" data-closes-note role="status">${closesNote(s)}</p>
      <p class="sub">At that moment the staff page switches to “Registration is closed” with the digital card to send
        (<a href="/closed-preview">preview it</a>). Staff can still see, but not change, what they added; admins keep full access here.</p>
    </fieldset>
    <label class="switch"><input type="checkbox" data-s="closed" ${s.closed ? 'checked' : ''} /> Close the list now (same as the time passing)</label>
    <label class="switch"><input type="checkbox" data-s="card_retired" ${s.cardRetired ? 'checked' : ''} /> Retire the digital card (after the holidays)</label>
    <p class="sub retire-note">The public card then shows “This holiday card has ended” and the staff page just says the list is closed. Nothing is deleted: this admin page, the exports and every client stay available. Untick to bring the card back.</p>
    <p class="sub gmail-setup" data-gmail-setup>${state.me.gmailClientId
      ? 'Gmail drafts: on. Staff can create Gmail drafts of the card from the send page.'
      : 'Gmail drafts: not set up yet. Staff see “Open in Gmail” instead. To turn drafts on, set <code>GOOGLE_GMAIL_CLIENT_ID</code> (README, “Send the digital card”).'}
      <a href="/admin/send">Send the card to a list</a> from a Yondr mailbox${state.me.gmailClientId ? '.' : ` needs the same setting: <a href="https://github.com/Overyondrdev/christmass-cards/blob/main/docs/GMAIL-SETUP.md" target="_blank" rel="noopener">setup steps</a>.`}</p>
    <div><button class="btn btn-primary" type="button" data-save-settings>Save settings</button></div>
  </div>`;
  $('[data-save-settings]', v).onclick = async () => {
    const body = { deadline: $('[data-s="deadline"]', v).value, message: $('[data-s="message"]', v).value.trim(), closed: $('[data-s="closed"]', v).checked, card_retired: $('[data-s="card_retired"]', v).checked,
      closes_at: pacificToIso($('[data-s="closes_date"]', v).value, $('[data-s="closes_time"]', v).value || '17:00'),
      departments: $('[data-s="departments"]', v).value.split('\n').map((x) => x.trim()).filter(Boolean) };
    const r = await api('admin/settings', { method: 'PUT', body });
    if (!r.ok) return toast(r.data.error || 'Couldn’t save.', { bad: true });
    state.me.settings = r.data.settings;
    $('[data-closes-note]', v).innerHTML = closesNote(r.data.settings);
    $('[data-season]', v).innerHTML = seasonText(r.data.settings);
    toast('Settings saved');
  };
}

// ------------------------------------------------------------------ events
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button, tr[data-id], tr[data-person-row]');
  if (!t) return;
  if (t.dataset.tab) { state.tab = t.dataset.tab; view(); }
  else if (t.dataset.id) openClient(+t.dataset.id);
  else if (t.dataset.person || t.dataset.personRow) { state.filters = { ...state.filters, added_by: t.dataset.person || t.dataset.personRow, status: '', upload: '' }; state.tab = 'clients'; view(); }
  else if (t.dataset.dept) { state.filters = { ...emptyFilters(), department: t.dataset.dept }; state.tab = 'clients'; view(); }
  else if (t.dataset.uploadView) { state.filters = { ...emptyFilters(), upload: t.dataset.uploadView }; state.tab = 'clients'; view(); }
  else if (t.matches('[data-goto-review]')) { state.filters = { ...emptyFilters(), verify: '1' }; state.tab = 'clients'; view(); }
  else if (t.matches('[data-verify]')) { state.filters.verify = state.filters.verify === '1' ? '' : '1'; update(); }
  else if (t.matches('[data-verify-on]')) { state.filters.verify = '1'; update(); $('[data-verify]').focus(); }
  else if (t.dataset.pick) { state.filters.added_by = t.dataset.pick; $('[data-f="added_by"]').value = t.dataset.pick; update(); $('[data-f="added_by"]').focus(); }
  else if (t.matches('[data-clear]')) { state.filters = emptyFilters(); clients($('[data-view]')); $('[data-f="q"]').focus(); }
  else if (t.matches('[data-copy]')) copyList();
  else if (t.dataset.message) openMessage(t.dataset.message, t);
  else if (t.dataset.owner) changeOwner(t.dataset.owner, true);
  else if (t.dataset.unowner) changeOwner(t.dataset.unowner, false);
  else if (t.dataset.rmAdmin) {
    const ok = await confirmBox({ title: 'Remove admin?', body: `${esc(t.dataset.rmAdmin)} will no longer see the admin page.`, ok: 'Remove' });
    if (!ok) return;
    const r = await api('admin/admins', { method: 'DELETE', body: { email: t.dataset.rmAdmin } });
    if (!r.ok) return toast(r.data.error || 'Couldn’t remove.', { bad: true });
    access($('[data-view]'));
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('tr[data-id], tr[data-person-row]')) e.target.click();
});

boot();
