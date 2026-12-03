// The card team's admin page: overview, filters, needs verification, the message dialog, CSV exports, Settings.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { P, pageAs, reset, call } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

test('admin: filters, needs verification, message, exports and settings', async ({ browser }) => {
  const page = await pageAs(browser, P.admin, { permissions: ['clipboard-read', 'clipboard-write'] });
  await page.goto('/admin');
  await expect(page.locator('.kpi.dark b')).toHaveText('6'); // the archived sample client isn't counted
  await expect(page.locator('.kpi.dark')).toContainText('1 archived');

  // All clients + filters.
  await page.getByRole('tab', { name: 'All clients' }).click();
  const count = page.locator('[data-table] p[role="status"]');
  await expect(count).toHaveText('6 clients');
  await page.locator('input[data-f="q"]').fill('Dana');
  await expect(count).toHaveText('1 client');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(count).toHaveText('6 clients');
  await page.locator('select[data-f="added_by"]').selectOption(P.jo);
  await expect(count).toHaveText('2 clients');
  await expect(page).toHaveURL(/added_by=jo\.sales%40overyondr\.com/);
  await page.locator('select[data-f="added_by"]').selectOption('');
  await page.locator('select[data-f="country"]').selectOption('GB');
  await expect(count).toHaveText('1 client');
  await page.getByRole('button', { name: 'Clear filters' }).click();

  // Needs verification: the two flagged sample addresses, and who to ask.
  await expect(page.locator('[data-verify-count]')).toHaveText('2');
  await page.locator('[data-verify]').click();
  await expect(count).toHaveText('2 clients');
  await expect(page.locator('.contact-list')).toContainText('Who needs to confirm addresses');

  // The ready-to-send message (nothing is sent from the app).
  await page.getByRole('button', { name: `Email ${P.jo}`, exact: true }).click();
  const d = page.locator('dialog[open]');
  await expect(d).toContainText('Dana Fictional');
  await expect(d).toContainText('Please confirm a Christmas card address');
  await d.getByRole('button', { name: 'Copy message' }).click();
  await expect(page.getByText('Message copied, with its subject line')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Subject: Please confirm');
  await d.getByRole('button', { name: 'Close' }).click();

  // Export what's shown (needs verification) and everything.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('[data-export-filtered]').click()]);
  const shown = readFileSync(await dl.path(), 'utf8');
  expect(shown).toContain('Blake Sample');
  expect(shown).toContain('Dana Fictional');
  expect(shown).not.toContain('Avery Example');
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.locator('[data-export]').click()]);
  const all = readFileSync(await dl2.path(), 'utf8');
  expect(all.trim().split('\r\n')).toHaveLength(7); // header + 6
  expect(all).not.toContain('Gray Archived');
  const withArchived = await (await call(page, 'GET', '/api/admin/export.csv?archived=include')).text();
  expect(withArchived).toContain('Gray Archived');

  // Archived filter.
  await page.locator('[data-verify]').click();
  await page.locator('select[data-f="archived"]').selectOption('only');
  await expect(count).toHaveText('1 client');
  await expect(page.locator('tr[data-id]')).toContainText('Gray Archived');

  // Settings: both dates are clearly different things; saving works.
  await page.getByRole('tab', { name: 'Settings' }).click();
  await expect(page.getByText('Deadline shown to staff (doesn’t close the list)')).toBeVisible();
  await expect(page.locator('[data-season]')).toContainText('Open: staff can add and change clients.');
  await expect(page.locator('[data-season]')).toContainText('Registration closes at: not set');
  await page.locator('[data-s="message"]').fill('Staging test message');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved')).toBeVisible();
  expect((await (await call(page, 'GET', '/api/me')).json()).settings.message).toBe('Staging test message');
  await page.context().close();
});
