// Registration open: a staff member adds, edits and removes a client through the real page; removing archives it and
// an admin restores it from the Archived filter.
import { test, expect } from '@playwright/test';
import { P, pageAs, reset, call } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

const NAME = 'Riley Newclient';

test('staff add, edit and remove their own client while the list is open', async ({ browser }) => {
  const page = await pageAs(browser, P.sam);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Who should get a Yondr card/ })).toBeVisible();
  await expect(page.locator('.client')).toHaveCount(3);

  // Add one client (the address check runs for real).
  await page.locator('.hero-actions [data-add]').click();
  const d = page.locator('dialog[open]');
  await expect(d.getByRole('heading', { name: 'Add a client' })).toBeVisible();
  await d.locator('select[name="department"]').selectOption('Commercial');
  await d.locator('input[name="name"]').fill(NAME);
  await d.locator('input[name="company"]').fill('Northwind One');
  await d.locator('select[name="country"]').selectOption('US');
  await d.locator('input[name="line1"]').fill('1600 Pennsylvania Ave NW');
  await d.locator('input[name="city"]').fill('Washington');
  await d.locator('[name="region"]').selectOption('DC');
  await d.locator('input[name="postal_code"]').fill('20500');
  await d.getByRole('button', { name: 'Check address & save' }).click();
  // Verified straight away, or the check offers a choice: either way the client is saved.
  const choice = d.getByRole('button', { name: /^(Use suggested|Save anyway)$/ });
  await expect(page.locator('.client', { hasText: NAME }).or(choice)).toBeVisible({ timeout: 30_000 });
  if (await choice.isVisible()) await choice.click();
  await expect(page.locator('.client', { hasText: NAME })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.client')).toHaveCount(4);

  // Edit it (same address: no new check).
  await page.getByRole('button', { name: `Edit ${NAME}` }).click();
  await d.locator('input[name="company"]').fill('Northwind Two');
  await d.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.locator('.client', { hasText: NAME })).toContainText('Northwind Two');

  // Remove it: gone from the list, but archived, not deleted.
  await page.getByRole('button', { name: `Remove ${NAME}` }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.client', { hasText: NAME })).toHaveCount(0);
  await expect(page.locator('.client')).toHaveCount(3);
  await page.context().close();

  const admin = await pageAs(browser, P.admin);
  const archived = await (await call(admin, 'GET', '/api/clients?scope=all&archived=only')).json();
  expect(archived.items.map((c) => c.name)).toContain(NAME);

  // The admin restores it from the Archived filter.
  await admin.goto('/admin#clients');
  await admin.locator('select[data-f="archived"]').selectOption('only');
  await admin.locator('tr[data-id]', { hasText: NAME }).click();
  await expect(admin.locator('dialog[open]')).toContainText('Archived');
  await admin.locator('dialog[open]').getByRole('button', { name: 'Restore client' }).click();
  await expect(admin.getByText(`${NAME} restored`)).toBeVisible();
  await admin.context().close();

  const again = await pageAs(browser, P.sam);
  await again.goto('/');
  await expect(again.locator('.client', { hasText: NAME })).toBeVisible();
  await again.context().close();
});
