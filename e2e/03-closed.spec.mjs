// Registration closed: staff get the closed page and the digital card (Copy card works), their list is read-only and
// the server refuses changes; admins keep full access.
import { test, expect } from '@playwright/test';
import { P, pageAs, reset, setState, call } from './helpers.mjs';

test.beforeAll(async () => { await reset(); await setState('closed'); });
test.afterAll(async () => { await setState('open'); });

test('closed: the closed page, Copy card, a read-only list, and the server refuses edits', async ({ browser }) => {
  const page = await pageAs(browser, P.sam, { permissions: ['clipboard-read', 'clipboard-write'] });
  await page.goto('/');
  await expect(page.locator('[data-count]')).toContainText('Registration is closed. Thank you — you added 3 clients.');
  await expect(page.getByRole('heading', { name: 'Send your clients the holiday card' })).toBeVisible();
  await page.locator('#panel-one').getByText('More options').click();
  await page.getByRole('button', { name: 'Copy card' }).click();
  await expect(page.getByText('Copied — paste it into a new email')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('Open your card: https://staging-cards.overyondrdev.com/holiday');

  // Their list, read-only.
  await page.goto('/list');
  await expect(page.getByText('The list is closed for this year. You can still see what you added.')).toBeVisible();
  await expect(page.locator('.client')).toHaveCount(3);
  await expect(page.locator('.hero-actions [data-add]')).toBeHidden();
  await expect(page.locator('.client [data-edit], .client [data-del]')).toHaveCount(0);

  // The server refuses changes, whatever the page shows.
  const mine = (await (await call(page, 'GET', '/api/clients')).json()).items;
  const id = mine[0].id;
  expect((await call(page, 'POST', '/api/clients', { client: { name: 'x', company: 'y', department: 'Commercial' } })).status()).toBe(403);
  expect((await call(page, 'PUT', `/api/clients/${id}`, { client: { ...mine[0] } })).status()).toBe(403);
  expect((await call(page, 'DELETE', `/api/clients/${id}`)).status()).toBe(403);
  await page.context().close();

  // Admins keep full access.
  const admin = await pageAs(browser, P.admin);
  await admin.goto('/list');
  await expect(admin.locator('.hero-actions [data-add]')).toBeVisible();
  await admin.goto('/admin');
  await expect(admin.locator('.kpi.dark b')).toHaveText('6');
  expect((await call(admin, 'POST', `/api/clients/${id}/review`, {})).status()).toBe(200);
  expect((await call(admin, 'GET', '/api/admin/export.csv')).status()).toBe(200);
  await admin.context().close();
});
