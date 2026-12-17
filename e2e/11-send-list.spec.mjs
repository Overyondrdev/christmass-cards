// Send the card to a list (/admin/send) on STAGING, where sending is simulated: no Google sign-in, no Gmail, no email
// (messages go to the Outbox, src/send.js). Upload a list → counts → preview → test to myself (required) → send →
// summary → Stop and resume without sending anyone the card twice; the do-not-email list; admins only.
// Fictional people and .example addresses only. Set SCREENSHOT_DIR to save screenshots.
import { test, expect } from '@playwright/test';
import { P, pageAs, reset, call } from './helpers.mjs';

const SHOTS = process.env.SCREENSHOT_DIR || '';
const shot = async (page, name) => {
  if (!SHOTS) return;
  await page.addStyleTag({ content: '.top{position:static!important}.toasts{display:none!important}[aria-label="Staging"]{display:none!important}' });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

const PEOPLE = [['Avery', 'Example', 'Northwind', 'northwind'], ['Blake', 'Sample', 'Contoso', 'contoso'], ['Dana', 'Fictional', 'Tailspin', 'tailspin'],
  ['Emery', 'Test', 'Wingtip', 'wingtip'], ['Finley', 'Demo', 'Adventure Works', 'adventure-works'], ['Gray', 'Placeholder', '', 'proseware']]; // Gray: no school
const CSV = ['First Name,Last Name,School District,Email',
  ...PEOPLE.map(([f, l, c, d]) => `${f},${l},${c},${f.toLowerCase()}@${d}.example`),
  'Jordan,Typo,Example Co,jordan@example', // not valid
  'Avery,Example,Northwind,AVERY@northwind.example', // duplicate
  'Kim,Optout,Woodgrove,kim@woodgrove.example', // on the do-not-email list
].join('\n');

const outbox = async (page) => (await (await call(page, 'GET', '/api/admin/send/outbox')).json()).items;
const counts = (page) => page.locator('[data-counts]');

test.beforeAll(async () => { await reset(); });

test('staff can’t use it (page and API)', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.goto('/admin/send');
  await expect(page.getByRole('heading', { name: 'Card team only' })).toBeVisible();
  expect((await call(page, 'POST', '/api/admin/send/check', { emails: ['a@example.com'] })).status()).toBe(403);
  expect((await call(page, 'GET', '/api/admin/send/outbox')).status()).toBe(403);
  await page.context().close();
});

test('upload → counts → preview → test first → send → summary → stop and resume, nobody twice', async ({ browser }) => {
  const page = await pageAs(browser, P.admin);
  expect((await call(page, 'POST', '/api/admin/do-not-email', { emails: 'kim@woodgrove.example' })).status()).toBe(200);
  await page.goto('/admin');
  await page.getByRole('link', { name: 'Send the card to a list' }).first().click();
  await expect(page).toHaveURL(/\/admin\/send$/);
  await expect(page.getByText('Staging: nothing is really sent.')).toBeVisible();

  // 1 List
  await page.locator('[data-file]').setInputFiles({ name: 'Holiday partners 2026.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
  await expect(counts(page)).toContainText('6 ready');
  await expect(counts(page)).toContainText('1 not valid');
  await expect(counts(page)).toContainText('1 duplicate');
  await expect(counts(page)).toContainText('1 do not email');
  await expect(page.locator('[data-list-name]')).toHaveValue('Holiday partners 2026');
  await expect(page.locator('[data-columns]')).toHaveText('Matched: Email · First name · Last name · School or company');
  await expect(page.locator('[data-org-note]')).toHaveText('1 person has no school or company: they’ll get the version without it.');
  // Which column is which: matched from the headers, and changeable (here: no school column, then back)
  const school = page.locator('[data-map-field="company"]');
  await expect(page.getByRole('group', { name: 'Which column is which?' })).toBeVisible();
  await expect(page.locator('[data-map-field="email"]')).toHaveValue(/\d/);
  await school.selectOption({ label: 'Not in my list' });
  await expect(page.locator('[data-columns]')).toHaveText('Matched: Email · First name · Last name');
  await expect(page.locator('[data-org-note]')).toContainText('6 people have no school or company');
  await expect(page.locator('[data-list-name]')).toHaveValue('Holiday partners 2026');
  const orgCol = await school.locator('option', { hasText: /column/ }).evaluateAll((os) => os.find((o) => /School District/.test(o.textContent))?.value);
  await school.selectOption(orgCol);
  await expect(page.locator('[data-org-note]')).toHaveText('1 person has no school or company: they’ll get the version without it.');
  await page.getByRole('button', { name: /not valid/ }).click();
  await expect(page.locator('[data-detail]')).toContainText('jordan@example');
  await shot(page, 'send-1-upload');

  // 2 Email: the real email, personalised with the first name and the school or company from each row
  const preview = page.locator('[data-preview]');
  await expect(preview).toContainText('Dear Avery,');
  await expect(preview).toContainText('from all of us at Yondr to you and the team at Northwind.');
  await expect(preview).toContainText('Don’t want holiday cards from Yondr? Reply and let us know.');
  await expect(preview.locator('a', { hasText: 'Open your card' })).toHaveAttribute('href', /\?from=the%20team&to=Avery$/);
  await page.getByRole('button', { name: 'Next person' }).click();
  await expect(preview).toContainText('Dear Blake,');
  await expect(preview).toContainText('the team at Contoso.');
  // Show: flip to the person without a school: a natural sentence, never a gap or a "{…}"
  const show = page.getByLabel('Show', { exact: true });
  await show.selectOption({ label: 'Gray Placeholder · no school or company' });
  await expect(preview).toContainText('Dear Gray,');
  await expect(preview).toContainText('from all of us at Yondr to you and your team. Open it');
  await expect(preview).not.toContainText('{');
  await expect(page.locator('[data-to-line]')).toContainText('no school or company');
  await shot(page, 'send-2b-no-school');
  // Insert buttons: no braces to type
  const subject = page.getByLabel('Subject', { exact: true });
  await subject.fill('Season’s greetings, ');
  await subject.press('End');
  await page.getByRole('button', { name: 'First name', exact: true }).click();
  await expect(subject).toHaveValue('Season’s greetings, {first name}');
  await expect(page.locator('[data-subject-preview]')).toHaveText('Season’s greetings, Gray');
  await show.selectOption({ label: 'Avery Example · Northwind' });
  await expect(page.locator('[data-subject-preview]')).toHaveText('Season’s greetings, Avery');
  await shot(page, 'send-2a-school');

  // It sends from the address the person signed in with (the server sends: no Google window, no account to choose);
  // Send is locked until a test was sent
  const go = page.locator('[data-go]');
  await expect(page.locator('[data-account]')).toHaveText(P.admin);
  await expect(page.getByRole('button', { name: 'Choose the sending account' })).toHaveCount(0);
  await expect(page.getByText('Gmail sending isn’t switched on yet')).toHaveCount(0);
  await expect(page.getByLabel('Create Gmail drafts instead')).toHaveCount(0);
  await expect(go).toBeDisabled();
  await expect(page.locator('[data-go-hint]')).toHaveText('Send yourself a test first (step 3).');
  await shot(page, 'send-2-preview');

  // 3 Test to myself
  await page.getByRole('button', { name: 'Send me a test' }).click();
  await expect(page.locator('[data-test-status]')).toContainText(`Test sent to ${P.admin}`);
  let box = await outbox(page);
  expect(box.map((m) => [m.to_email, m.subject])).toEqual([[P.admin, 'Season’s greetings, Avery']]);
  // An edit after the test asks for another test
  await page.getByLabel('Message', { exact: true }).fill('Wishing everyone at {school or company} a restful holiday season.');
  await expect(go).toBeDisabled();
  await expect(page.locator('[data-test-status]')).toContainText('You changed the email since the test.');
  await page.getByRole('button', { name: 'Send me a test' }).click();
  await expect(page.locator('[data-test-status]')).toContainText('Test sent to');

  // 4 Send, then Stop part-way
  await expect(go).toHaveText('Send to 6 people');
  await go.click();
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(page.locator('[data-progress-text]')).toContainText(/Sent 2 of 6/, { timeout: 30_000 });
  await shot(page, 'send-3-sending');
  await page.getByRole('button', { name: 'Stop' }).click();
  const summary = page.locator('[data-summary]');
  await expect(summary).toContainText('Stopped. Nobody gets the card twice', { timeout: 30_000 });
  const sentFirst = Number(await summary.locator('.sl-tile.ok b').innerText());
  expect(sentFirst).toBeGreaterThanOrEqual(2);
  expect(sentFirst).toBeLessThan(6);
  await expect(counts(page)).toContainText(`${sentFirst} already sent`);
  await shot(page, 'send-4-stopped');

  // Resume: only the rest go
  await expect(go).toHaveText(`Send to ${6 - sentFirst} people`);
  await go.click();
  await page.getByRole('button', { name: 'Send now' }).click();
  await expect(summary).not.toContainText('Stopped', { timeout: 30_000 });
  await expect(summary.locator('.sl-tile.ok b')).toHaveText(String(6 - sentFirst), { timeout: 30_000 });
  await expect(summary).toContainText(`${sentFirst} already sent`);
  await expect(counts(page)).toContainText('6 already sent');
  await expect(go).toBeDisabled();
  await shot(page, 'send-5-summary');

  box = await outbox(page);
  const real = box.filter((m) => m.to_email !== P.admin).map((m) => m.to_email).sort();
  expect(real).toEqual(PEOPLE.map(([f, , , d]) => `${f.toLowerCase()}@${d}.example`).sort()); // each once; nobody on do-not-email
  const avery = box.find((m) => m.to_email === 'avery@northwind.example');
  expect(avery.subject).toBe('Season’s greetings, Avery');
  expect(avery.first_line).toBe('Dear Avery, Wishing everyone at Northwind a restful holiday season.');
  const gray = box.find((m) => m.to_email === 'gray@proseware.example');
  expect(gray.subject).toBe('Season’s greetings, Gray');
  expect(gray.first_line).toBe('Dear Gray, Wishing your team a restful holiday season.');

  // A new page (e.g. another day) also knows who already has the card
  await page.reload();
  await page.locator('[data-file]').setInputFiles({ name: 'again.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
  await expect(counts(page)).toContainText('0 ready');
  await expect(counts(page)).toContainText('6 already sent');
  await page.context().close();
});

test('the do-not-email list: add, see it block, remove', async ({ browser }) => {
  const page = await pageAs(browser, P.admin);
  await page.goto('/admin/send');
  await page.getByText(/Do-not-email list/).click();
  await page.getByLabel('Add addresses').fill('Lee <lee@fourthcoffee.example>\nnope');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('[data-dne-list]')).toContainText('lee@fourthcoffee.example');
  await expect(page.getByLabel('Add addresses')).toHaveValue('nope');
  await page.getByRole('button', { name: 'Paste instead' }).click();
  await page.getByLabel('Paste cells or addresses').fill('lee@fourthcoffee.example, new@fourthcoffee.example');
  await expect(counts(page)).toContainText('1 ready');
  await expect(counts(page)).toContainText('1 do not email');
  await page.locator('[data-dne-remove="lee@fourthcoffee.example"]').click();
  await expect(counts(page)).toContainText('2 ready');
  await page.context().close();
});

for (const width of [1280, 375]) {
  test(`layout at ${width}px: no sideways scrolling`, async ({ browser }) => {
    const page = await pageAs(browser, P.admin, { viewport: { width, height: 900 }, deviceScaleFactor: 2 });
    await page.goto('/admin/send');
    await page.locator('[data-file]').setInputFiles({ name: 'list.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) });
    await expect(counts(page)).toContainText('ready');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await shot(page, `send-layout-${width}`);
    await page.context().close();
  });
}
