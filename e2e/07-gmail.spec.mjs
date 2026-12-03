// Sending the digital card from Gmail (closed page, tabs One client | Many clients): pick a client, the live preview
// and Edit message, Create Gmail draft (or Open in Gmail when drafts aren't set up), many drafts (per person or BCC),
// the not-set-up fallback (Copy addresses + Copy card), and admins sending to a filtered admin list.
// Google is MOCKED: the Google sign-in script and the Gmail API are intercepted in the browser (page.route), so no
// real Google account or Gmail API is ever used. Set SCREENSHOT_DIR to save screenshots of the flows.
import { test, expect } from '@playwright/test';
import { P, pageAs, reset, setState } from './helpers.mjs';

const CLIENT_ID = 'e2e-test.apps.googleusercontent.com';
const SHOTS = process.env.SCREENSHOT_DIR || '';
const shot = async (page, name) => {
  if (!SHOTS) return;
  await page.addStyleTag({ content: '.top{position:static!important}.toasts{display:none!important}' }); // full-page shots: header once, no toasts
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

// A stand-in for Google Identity Services' token client: hands out a fake token straight away.
const FAKE_GIS = `window.google = { accounts: { oauth2: {
  initTokenClient: (cfg) => ({ requestAccessToken: () => { window.__gisRequests = (window.__gisRequests || 0) + 1;
    window.__gisConfig = { client_id: cfg.client_id, scope: cfg.scope, hint: cfg.hint };
    setTimeout(() => cfg.callback({ access_token: 'fake-token', expires_in: 3600, scope: cfg.scope }), 10); } }),
  hasGrantedAllScopes: () => true } } };`;

/** Mock Google for this page; returns the decoded drafts the page tried to create. */
async function mockGoogle(page, { configured = true, account = P.sam } = {}) {
  const drafts = [];
  if (configured) {
    await page.route('**/api/me', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), gmailClientId: CLIENT_ID } });
    });
  }
  await page.route('https://accounts.google.com/**', (route) =>
    route.request().url() === 'https://accounts.google.com/gsi/client'
      ? route.fulfill({ contentType: 'text/javascript', body: FAKE_GIS })
      : route.abort());
  await page.route('https://gmail.googleapis.com/**', async (route) => {
    const req = route.request();
    expect(req.headers().authorization).toBe('Bearer fake-token');
    if (req.url().endsWith('/users/me/profile')) return route.fulfill({ json: { emailAddress: account } });
    if (req.url().endsWith('/users/me/drafts') && req.method() === 'POST') {
      drafts.push(Buffer.from(req.postDataJSON().message.raw, 'base64url').toString('utf8'));
      const id = (0x18c000 + drafts.length).toString(16);
      return route.fulfill({ json: { id: 'r-' + drafts.length, message: { id, threadId: id } } });
    }
    return route.fulfill({ status: 404, json: { error: { message: 'not mocked' } } });
  });
  return drafts;
}
// The decoded text of one MIME part ("text/plain" or "text/html").
function part(mime, type) {
  const m = mime.split(/\r\n--[^\r\n]+/).find((p) => p.includes(`Content-Type: ${type}`));
  return Buffer.from(m.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
}
const header = (mime, name) => (mime.split('\r\n\r\n')[0].match(new RegExp(`^${name}: (.*)$`, 'm')) || [])[1];

test.beforeAll(async () => { await reset(); await setState('closed'); });
test.afterAll(async () => { await setState('open'); });

const AVERY = 'Avery Example · Northwind Learning';

test('not set up: one primary "Open in Gmail" (pre-filled), no setup message; Many = Copy addresses + Copy card', async ({ browser }) => {
  const page = await pageAs(browser, P.sam, { permissions: ['clipboard-read', 'clipboard-write'] });
  const drafts = await mockGoogle(page, { configured: false });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Create Gmail draft' })).toHaveCount(0);
  await expect(page.getByText(/set up/i)).toHaveCount(0);
  await page.locator('[data-client]').selectOption({ label: AVERY });
  const primary = page.locator('[data-gmail-primary]');
  await expect(primary).toBeVisible();
  await expect(primary).toHaveClass(/btn-primary/);
  const href = new URL(await primary.getAttribute('href'));
  expect(href.searchParams.get('to')).toBe('avery@northwind.example');
  expect(href.searchParams.get('body')).toMatch(/^Dear Avery,/);

  await page.getByRole('tab', { name: 'Many clients' }).click();
  await page.getByRole('button', { name: 'Select all' }).click();
  await expect(page.getByText('Paste the addresses into Bcc, then paste the card.')).toBeVisible();
  await page.getByRole('button', { name: 'Copy 2 addresses' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Avery Example <avery@northwind.example>, Blake Sample <blake@contoso.example>');
  await page.getByRole('button', { name: 'Copy card' }).click();
  await expect(page.getByText('Card copied — paste it into the email')).toBeVisible();
  expect(drafts).toHaveLength(0);
  await page.context().close();
});

test('one client: pick, live preview, Edit message, Create Gmail draft makes the full card', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  const drafts = await mockGoogle(page);
  await page.goto('/');
  await expect(page.locator('[data-count]')).toHaveText('You added 3 clients. Thank you!');
  // One / Many selector (tabs): keyboard arrows move between them.
  await page.getByRole('tab', { name: 'One client' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Many clients' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'One client' })).toHaveAttribute('aria-selected', 'true');

  const picker = page.locator('[data-client]');
  await expect(picker.locator('option')).toHaveCount(4); // their own 3 clients
  await expect(picker.locator('option', { hasText: 'Charlie Placeholder' })).toContainText('(no email)');
  await picker.selectOption({ label: AVERY });
  await expect(page.locator('[data-to]')).toHaveValue('avery@northwind.example');
  await expect(page.locator('[data-preview]')).toContainText('Dear Avery,');
  // One primary action; Open in Gmail (pre-filled) sits with the other ways to share, visible.
  await expect(page.locator('.send-actions .btn-primary:visible')).toHaveCount(1);
  await expect(page.locator('[data-gmail]')).toBeVisible();
  const href = new URL(await page.locator('[data-gmail]').getAttribute('href'));
  expect(href.searchParams.get('to')).toBe('avery@northwind.example');
  expect(href.searchParams.get('su')).toBe('Happy holidays from Yondr');
  expect(href.searchParams.get('body')).toContain('Open your card: https://staging-cards.overyondrdev.com/holiday?from=Sam%20Staff');

  // Edit message reveals the fields; changes show in the preview.
  await expect(page.getByLabel('Message', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'Edit message' }).click();
  await page.getByLabel('Message', { exact: true }).fill('Wishing you a wonderful holiday season.');
  await expect(page.locator('[data-preview]')).toContainText('Wishing you a wonderful holiday season.');

  // A typo in the email is caught before anything goes to Gmail.
  await page.locator('[data-to]').fill('avery@northwind');
  await expect(page.getByText('Check this email address.')).toBeVisible();
  await page.getByRole('button', { name: 'Create Gmail draft' }).click();
  expect(drafts).toHaveLength(0);
  await page.locator('[data-to]').fill('avery@northwind.example');

  await page.getByRole('button', { name: 'Create Gmail draft' }).click();
  await expect(page.locator('[data-draft-status]')).toContainText(`Draft saved for avery@northwind.example in ${P.sam}.`);
  await expect(page.getByRole('link', { name: /Open draft/ })).toHaveAttribute('href', /^https:\/\/mail\.google\.com\/mail\/u\/0\/\?authuser=sam\.staff%40overyondr\.com#drafts\?compose=18c001$/);
  expect(await page.evaluate(() => window.__gisConfig)).toEqual({ client_id: CLIENT_ID, scope: 'https://www.googleapis.com/auth/gmail.compose', hint: P.sam });
  expect(drafts).toHaveLength(1);
  const mime = drafts[0];
  expect(header(mime, 'To')).toBe('Avery Example <avery@northwind.example>');
  expect(header(mime, 'Subject')).toBe('Happy holidays from Yondr');
  expect(part(mime, 'text/plain')).toMatch(/^Dear Avery,\r\n\r\nWishing you a wonderful holiday season\./);
  const html = part(mime, 'text/html');
  expect(html).toContain('<img src="https://staging-cards.overyondrdev.com/holiday/yondr-holiday.gif"');
  expect(html).toContain('Open your card');

  // The token is reused: no second Google window for the next draft.
  await page.getByRole('button', { name: 'Create Gmail draft' }).click();
  await expect.poll(() => drafts.length).toBe(2);
  expect(await page.evaluate(() => window.__gisRequests)).toBe(1);
  await page.context().close();
});

test('many clients: tick + paste, validated, one personalised draft each; BCC under More options', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  const drafts = await mockGoogle(page);
  await page.goto('/#many');
  const many = page.getByRole('tabpanel', { name: 'Many clients' });
  await expect(many).toBeVisible();
  await expect(many.locator('[data-many-list] li')).toHaveCount(2); // only clients with an email
  await expect(many.getByText('1 client without an email isn’t listed.')).toBeVisible();
  await many.getByRole('button', { name: 'Select all' }).click();
  await expect(many.locator('[data-many-summary]')).toHaveText('2 recipients');
  await many.getByRole('button', { name: 'Paste addresses' }).click();
  await many.getByLabel('Addresses', { exact: true }).fill('Pat Example <pat@example.com>\nnot-an-email\nAVERY@northwind.example; "Lopez, Maria" <maria@example.com>');
  await expect(many.locator('[data-many-summary]')).toHaveText('4 recipients · 1 invalid address skipped · 1 duplicate removed');
  await expect(many.locator('[data-many-invalid]')).toContainText('not-an-email');

  await many.getByRole('button', { name: 'Create 4 drafts' }).click();
  await expect(many.locator('[data-many-result]')).toContainText(`4 drafts created in ${P.sam}`);
  await expect(many.getByRole('link', { name: /Open Gmail drafts/ })).toHaveAttribute('href', /authuser=sam\.staff%40overyondr\.com#drafts$/);
  expect(drafts.map((m) => header(m, 'To'))).toEqual(['Avery Example <avery@northwind.example>', 'Blake Sample <blake@contoso.example>',
    'Pat Example <pat@example.com>', '"Lopez, Maria" <maria@example.com>']);
  expect(drafts.map((m) => part(m, 'text/plain').split('\r\n')[0])).toEqual(['Dear Avery,', 'Dear Blake,', 'Dear Pat,', 'Dear Maria,']);
  // Created ones leave the selection, so running it again carries on with the rest (here: nothing left).
  await expect(many.getByLabel('Addresses', { exact: true })).toHaveValue('not-an-email');
  await expect(many.locator('li', { hasText: 'Avery Example' })).toContainText('Draft created');
  await expect(many.locator('[data-many-go]')).toBeDisabled();

  // One draft with everyone in BCC (More options).
  await many.getByLabel('Addresses', { exact: true }).fill('a1@example.com, a2@example.com\na3@example.com');
  await many.getByText('More options').click();
  await many.getByLabel('One draft, everyone in BCC').check();
  await many.getByRole('button', { name: 'Create 1 draft (3 in BCC)' }).click();
  await expect(many.locator('[data-many-result]')).toContainText('1 draft created');
  const bcc = drafts[4];
  expect(header(bcc, 'To')).toBe(P.sam);
  expect(header(bcc, 'Bcc')).toBe('a1@example.com, a2@example.com, a3@example.com');
  expect(part(bcc, 'text/plain')).not.toContain('Dear ');
  await page.context().close();
});

test('an expired Google sign-in stops the run and keeps the rest', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await mockGoogle(page);
  let k = 0;
  await page.route('https://gmail.googleapis.com/gmail/v1/users/me/drafts', (route) =>
    (++k === 1 ? route.fulfill({ json: { id: 'r', message: { id: 'abc123' } } }) : route.fulfill({ status: 401, json: { error: { message: 'Invalid Credentials' } } })));
  await page.goto('/#many');
  await page.getByRole('button', { name: 'Paste addresses' }).click();
  await page.getByLabel('Addresses', { exact: true }).fill('a@example.com\nb@example.com\nc@example.com');
  await page.getByRole('button', { name: 'Create 3 drafts' }).click();
  const out = page.locator('[data-many-result]');
  await expect(out).toContainText('Your Google sign-in expired');
  await expect(out).toContainText('1 draft created');
  await expect(out).toContainText('2 drafts still to do');
  await expect(page.getByLabel('Addresses', { exact: true })).toHaveValue('b@example.com\nc@example.com');
  await page.context().close();
});

test('admins send to a filtered admin list; staff only ever get their own clients', async ({ browser }) => {
  const admin = await pageAs(browser, P.admin);
  const drafts = await mockGoogle(admin, { account: P.admin });
  await admin.goto('/admin#settings');
  await expect(admin.locator('[data-gmail-setup]')).toContainText('Gmail drafts: on.');
  await admin.goto(`/admin?added_by=${encodeURIComponent(P.jo)}#clients`);
  const send = admin.getByRole('link', { name: 'Send the card to these' });
  await expect(send).toHaveAttribute('href', `/closed-preview?scope=all&added_by=${encodeURIComponent(P.jo)}#many`);
  await send.click();
  await expect(admin.locator('[data-scope-note]')).toContainText('Admin list: 2 clients');
  await expect(admin.getByRole('tab', { name: 'Many clients' })).toHaveAttribute('aria-selected', 'true');
  const items = admin.locator('[data-many-list] li');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Dana Fictional');
  await expect(items.nth(1)).toContainText('Emery Test');
  await admin.getByRole('button', { name: 'Select all' }).click();
  await admin.getByRole('button', { name: 'Create 2 drafts' }).click();
  await expect(admin.locator('[data-many-result]')).toContainText(`2 drafts created in ${P.admin}`);
  expect(drafts.map((m) => header(m, 'To'))).toEqual(['Dana Fictional <dana@tailspin.example>', 'Emery Test <emery@wingtip.example>']);
  await admin.context().close();

  // Without the client ID, admins see a small note in Settings (staff see nothing about it).
  const admin2 = await pageAs(browser, P.admin);
  await admin2.goto('/admin#settings');
  await expect(admin2.locator('[data-gmail-setup]')).toContainText('Gmail drafts: not set up yet.');
  await admin2.context().close();

  // Staff asking for the admin list still get only their own (the API decides, not the page).
  const staff = await pageAs(browser, P.sam);
  await mockGoogle(staff);
  await staff.goto(`/closed-preview?scope=all&added_by=${encodeURIComponent(P.jo)}#many`);
  await expect(staff.locator('[data-many-list] li')).toHaveCount(2);
  await expect(staff.locator('[data-many-list]')).not.toContainText('Dana');
  await expect(staff.locator('[data-scope-note]')).toBeHidden();
  await staff.context().close();
});

for (const width of [1280, 375]) {
  test(`screenshots and layout at ${width}px: both tabs, no sideways scrolling`, async ({ browser }) => {
    const page = await pageAs(browser, P.sam, { viewport: { width, height: 900 }, deviceScaleFactor: 2 });
    await mockGoogle(page);
    await page.goto('/');
    await page.locator('[data-client]').selectOption({ label: AVERY });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await shot(page, `after-${width}-one-client`);
    await page.getByRole('tab', { name: 'Many clients' }).click();
    await page.getByRole('button', { name: 'Select all' }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await shot(page, `after-${width}-many-clients`);
    await page.context().close();
  });
}
