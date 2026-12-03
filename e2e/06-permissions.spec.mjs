// Who can do what: signed out, staff, admin, owner; staging tools; and the live list refuses a test session.
import { test, expect } from '@playwright/test';
import { P, pageAs, reset, call, api, LIVE } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

test('signed out: sign-in page, 401, and the staging tools need a key', async () => {
  const anon = await api();
  const home = await anon.get('/', { maxRedirects: 0 });
  expect(home.status()).toBe(302);
  expect(home.headers().location).toMatch(/\/auth$/);
  expect((await anon.get('/api/me')).status()).toBe(401);
  expect((await anon.post('/__staging/reset')).status()).toBe(403);
  expect((await anon.post('/__staging/state', { data: { state: 'closed' } })).status()).toBe(403);
  expect((await anon.post('/__staging/test-login', { data: { as: P.owner } })).status()).toBe(403);
  await anon.dispose();
});

test('staff see only their own clients and no admin page', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  const all = (await (await call(page, 'GET', '/api/clients?scope=all&archived=include')).json()).items;
  expect(all.length).toBe(3);
  expect(new Set(all.map((c) => c.added_by))).toEqual(new Set([P.sam]));
  const admin = await pageAs(browser, P.admin);
  const jos = (await (await call(admin, 'GET', `/api/clients?scope=all&added_by=${encodeURIComponent(P.jo)}`)).json()).items;
  expect((await call(page, 'PUT', `/api/clients/${jos[0].id}`, { client: jos[0] })).status()).toBe(404);
  expect((await call(page, 'DELETE', `/api/clients/${jos[0].id}`)).status()).toBe(404);
  expect((await call(page, 'POST', `/api/clients/${jos[0].id}/restore`, {})).status()).toBe(404);
  for (const p of ['/api/admin/overview', '/api/admin/export.csv', '/api/admin/admins']) expect((await call(page, 'GET', p)).status(), p).toBe(403);
  expect((await call(page, 'PUT', '/api/admin/settings', { closed: true })).status()).toBe(403);
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Card team only' })).toBeVisible();
  await page.context().close();
  await admin.context().close();
});

test('admins see the admin list but only owners change it; at least one owner always remains', async ({ browser }) => {
  const admin = await pageAs(browser, P.admin);
  expect((await call(admin, 'POST', '/api/admin/admins', { email: P.jo })).status()).toBe(403);
  expect((await call(admin, 'POST', '/api/admin/owners', { email: P.admin })).status()).toBe(403);
  await admin.goto('/admin#access');
  await expect(admin.locator('[data-owners-only]')).toContainText('Only owners can add or remove admins');
  await expect(admin.locator('[data-add-admin]')).toHaveCount(0);
  await admin.context().close();

  const owner = await pageAs(browser, P.owner);
  await owner.goto('/admin#access');
  await owner.locator('#new-admin').fill(P.kai);
  await owner.getByRole('button', { name: 'Add admin' }).click();
  await expect(owner.getByText(`${P.kai} is now an admin`)).toBeVisible();
  await expect(owner.locator('[data-admin-list]')).toContainText(P.kai);
  await expect(owner.locator('.feed')).toContainText('made an admin');
  expect((await call(owner, 'DELETE', '/api/admin/owners', { email: P.owner })).status()).toBe(409);
  expect((await call(owner, 'DELETE', '/api/admin/admins', { email: P.kai })).status()).toBe(200);
  await owner.context().close();
});

test('the live list refuses a staging test session', async ({ browser }) => {
  const page = await pageAs(browser, P.owner);
  const cookie = (await page.context().cookies()).find((c) => c.name === 'yondr_test_session');
  expect(cookie).toBeTruthy();
  const live = await api({ baseURL: LIVE });
  const res = await live.get(LIVE + '/api/me', { headers: { cookie: `yondr_test_session=${cookie.value}; yondr_session=${cookie.value}` } });
  expect(res.status()).toBe(401);
  // The staging tools don't exist on the live list (404; before this change reached production, a redirect to /).
  const tools = await live.get(LIVE + '/__staging/', { maxRedirects: 0 });
  expect([404, 302]).toContain(tools.status());
  if (tools.status() === 302) expect(new URL(tools.headers().location, LIVE).pathname).toBe('/');
  await live.dispose();
  await page.context().close();
});
