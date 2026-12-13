// The staff page's tour (the platform's yondr-tour.js, vendored; handbook 13 "Tours"), against staging with fresh test
// people (each reset empties tour_progress): first visit shows it once; Skip counts as seen; "See how it works" replays
// it; the card team gets the Admin step; a new step after a version bump is a mini tour, once; the phone bottom card.
// TOUR_SHOTS=dir saves 2x screenshots.
import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { P, pageAs } from './helpers.mjs';

test.describe.configure({ mode: 'serial' });
const SHOTS = process.env.TOUR_SHOTS;
async function shot(page, name, el) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await (el || page).screenshot({ path: join(SHOTS, `${name}.png`) });
}
const card = (page) => page.locator('.yt-card');
const title = (page) => page.locator('.yt-title');
const BUMP = () => {
  let real;
  Object.defineProperty(window, 'YondrTour', {
    configurable: true,
    get() { return real; },
    set(v) {
      const create = v.create;
      real = { ...v, create: (cfg) => create({ ...cfg, version: cfg.version + 1,
        steps: [...cfg.steps, { id: 'e2e-new', target: '[data-actions]', title: 'Something new', body: 'A new feature, shown once to people who saw the tour.', since: cfg.version + 1, major: false }] }) };
    },
  });
};
const progress = async (page) => (await (await page.context().request.get('/api/tour?tour=cards')).json());

test('staff, first visit: add, your list; once; "See how it works" replays it', async ({ browser }) => {
  const page = await pageAs(browser, P.sam, { tour: true, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/');
  await expect(page.getByRole('dialog', { name: 'Add your clients' })).toBeVisible();
  await expect(page.locator('.yt-count')).toHaveText('1 of 2');
  await expect(page.locator('[data-yt-next]')).toBeFocused();
  const ring = await page.locator('.yt-ring').evaluate((e) => getComputedStyle(e).boxShadow);
  expect(ring).toContain('rgb(28, 48, 11)');
  await shot(page, 'cards-step1-1280');
  await shot(page, 'cards-highlight', page.locator('[data-actions]'));
  await page.locator('[data-yt-next]').click();
  await expect(title(page)).toHaveText('Your list');
  await shot(page, 'cards-step2-1280');
  await card(page).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(async () => (await progress(page)).completed_at, { timeout: 10_000 }).toBeTruthy();
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(card(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'See how it works' }).click();
  await expect(page.getByRole('dialog', { name: 'Add your clients' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card(page)).toHaveCount(0);
  await page.context().close();
});

test('card team: Skip counts as seen; the Admin step; a mini tour after a version bump, once', async ({ browser }) => {
  const page = await pageAs(browser, P.admin, { tour: true });
  await page.goto('/');
  await expect(card(page)).toBeVisible();
  await expect(page.locator('.yt-count')).toHaveText('1 of 3');
  await card(page).getByRole('button', { name: 'Skip', exact: true }).click();
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  await page.getByRole('button', { name: 'See how it works' }).click();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(title(page)).toHaveText('For the card team');
  await page.keyboard.press('Escape');
  await page.context().addInitScript(BUMP);
  await page.reload();
  await expect(page.getByRole('dialog', { name: 'Something new' })).toBeVisible();
  await expect(page.locator('.yt-count')).toHaveText('New · 1 of 1');
  await card(page).getByRole('button', { name: 'Got it', exact: true }).click();
  await expect.poll(async () => (await progress(page)).seen_version, { timeout: 10_000 }).toBe(2);
  await page.context().close();
});

test('phone: a bottom card, no sideways scroll', async ({ browser }) => {
  const page = await pageAs(browser, P.jo, { tour: true, viewport: { width: 375, height: 812 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  await page.goto('/');
  await expect(card(page)).toBeVisible();
  const box = await card(page).boundingBox();
  expect(box.y + box.height > 812 - 60 || box.y < 60).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await shot(page, 'cards-phone-375');
  await card(page).getByRole('button', { name: 'Skip', exact: true }).click();
  await page.context().close();
});
