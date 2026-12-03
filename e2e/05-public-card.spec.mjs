// The public digital card loads signed out, with no errors, and only from its own address.
import { test, expect } from '@playwright/test';
import { BASE, reset } from './helpers.mjs';

test.beforeAll(async () => { await reset(); });

test('the public card at /holiday loads signed out with no errors', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
  const res = await page.goto('/holiday?from=Sam%20Staff');
  expect(res.status()).toBe(200);
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveTitle(/Yondr/);
  const gif = await page.request.get('/holiday/yondr-holiday.gif');
  expect(gif.status()).toBe(200);
  expect(gif.headers()['content-type']).toBe('image/gif');
  expect(errors, errors.join('\n')).toEqual([]);
  expect(page.url().startsWith(BASE + '/holiday')).toBe(true);
});
