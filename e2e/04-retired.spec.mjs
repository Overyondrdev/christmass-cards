// Retired after the holidays: the public card says it has ended; the admin page and the exports still work.
import { test, expect } from '@playwright/test';
import { P, pageAs, reset, setState, call, api } from './helpers.mjs';

test.beforeAll(async () => { await reset(); await setState('retired'); });
test.afterAll(async () => { await setState('open'); });

test('retired: /holiday has ended; admin and exports keep working', async ({ browser }) => {
  const anon = await api();
  const res = await anon.get('/holiday');
  expect(res.status()).toBe(410);
  expect(await res.text()).toContain('This holiday card has ended');
  await anon.dispose();

  const staff = await pageAs(browser, P.sam);
  await staff.goto('/');
  await expect(staff.getByRole('heading', { name: 'The card list is closed for this year' })).toBeVisible();
  await expect(staff.locator('[data-send]')).toBeHidden();
  await staff.context().close();

  const admin = await pageAs(browser, P.admin);
  await admin.goto('/admin');
  await expect(admin.locator('.kpi.dark b')).toHaveText('6');
  await admin.getByRole('tab', { name: 'All clients' }).click();
  await expect(admin.locator('[data-table] p[role="status"]')).toHaveText('6 clients');
  const csv = await (await call(admin, 'GET', '/api/admin/export.csv')).text();
  expect(csv).toContain('Avery Example');
  expect((await call(admin, 'GET', '/api/admin/export.csv?verify=1')).status()).toBe(200);
  await admin.getByRole('tab', { name: 'Settings' }).click();
  await expect(admin.locator('[data-season]')).toContainText('Retired');
  await admin.context().close();
});
