// Layout check on the key pages at phone, tablet and desktop widths (e2e/layout.mjs): no horizontal scroll, no text on
// artwork or a preview inside a card or the hero, no clipped headings/labels, nothing important under the feedback tab,
// nothing sticking out of its card. Owner rule (overyondr-website-v1 handbook 13): previews and text never overlap;
// pages leave room for the feedback tab (`--tab-room` in public/app.css).
import { test, expect } from '@playwright/test';
import { BASE, P, pageAs, reset, setState } from './helpers.mjs';
import { expectCleanLayout, LAYOUT_DEFAULTS } from './layout.mjs';

const WIDTHS = [375, 768, 1280];
// This app's cards (and the hero, whose ornaments must never hang behind its text), and the staging ribbon.
const OPTS = {
  cards: `${LAYOUT_DEFAULTS.cards}, .hero-inner, .client, .sheet-cta, .deadline, .mode, .contact-list li, .person`,
  ignore: `${LAYOUT_DEFAULTS.ignore}, [role="note"][aria-label="Staging"]`,
};
// The public card has no feedback widget, so no tab strip there.
const CARD_OPTS = { ...OPTS, tabStrip: { wide: 0, narrow: 0 } };

test.beforeAll(async () => { await reset(); });
test.afterAll(async () => { await setState('open'); });

async function settle(page) {
  // Not 'networkidle': the app keeps talking to its API and the closed page streams the card's GIF.
  await page.waitForLoadState('load');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500); // the page renders from its API answers
}

/** The feedback tab is the live widget; answer its API here so nothing from staging reaches the live feedback tool. */
async function quietFeedback(page, email) {
  const cors = { 'access-control-allow-origin': BASE, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'content-type, x-yondr-feedback', 'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS', 'content-type': 'application/json' };
  await page.route('https://feedback.overyondrdev.com/api/**', (route) => route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: cors })
    : route.fulfill({ status: 200, headers: cors, body: JSON.stringify({ email, name: 'Test person', admin: false, items: [], enabled: false }) }));
}

/** Press a button with the keyboard (the staging ribbon sits over the card's bottom buttons on phones). */
async function press(page, sel) {
  await page.locator(sel).focus();
  await page.keyboard.press('Enter');
}

/** Run the check, collecting problems so one run lists them all. */
async function look(page, label, problems, opts = OPTS) {
  try { await expectCleanLayout(page, label, opts); } catch (e) { problems.push(e.message.split('\n\n')[0]); }
}

async function staffPages(browser, viewport, season, problems) {
  const w = viewport.width;
  const sam = await pageAs(browser, P.sam, { viewport });
  await quietFeedback(sam, P.sam);
  await sam.goto('/');
  await settle(sam);
  await look(sam, `${season}: staff home at ${w}px`, problems);
  if (season === 'closed') {
    await sam.locator('[data-client]').selectOption({ index: 1 });
    await look(sam, `closed: one client picked at ${w}px`, problems);
    await sam.getByRole('tab', { name: 'Many clients' }).click();
    await look(sam, `closed: many clients at ${w}px`, problems);
  }
  await sam.goto('/list');
  await settle(sam);
  await look(sam, `${season}: staff list at ${w}px`, problems);
  if (season === 'open') {
    await sam.locator('.hero-actions [data-add]').click();
    await expect(sam.locator('dialog[open]')).toBeVisible();
    await look(sam, `open: add a client at ${w}px`, problems);
    await sam.keyboard.press('Escape');
  }
  await sam.context().close();

  const admin = await pageAs(browser, P.owner, { viewport });
  await quietFeedback(admin, P.owner);
  await admin.goto('/admin');
  await settle(admin);
  await look(admin, `${season}: admin overview at ${w}px`, problems);
  await admin.getByRole('tab', { name: 'All clients' }).click();
  await expect(admin.locator('tr[data-id]').first()).toBeVisible();
  await look(admin, `${season}: admin clients at ${w}px`, problems);
  await admin.locator('[data-verify]').click();
  await look(admin, `${season}: needs verification at ${w}px`, problems);
  await admin.getByRole('tab', { name: 'Settings' }).click();
  await look(admin, `${season}: settings at ${w}px`, problems);
  await admin.context().close();
}

for (const width of WIDTHS) {
  test(`layout is clean at ${width}px`, async ({ browser }) => {
    test.setTimeout(240_000);
    const viewport = { width, height: width < 700 ? 800 : 900 };
    const problems = [];
    await setState('open');
    await staffPages(browser, viewport, 'open', problems);
    await setState('closed');
    await staffPages(browser, viewport, 'closed', problems);
    await setState('open');

    // The public card, signed out, at each stage: the pouch, the card, "Before you go", the countdown, the message.
    const ctx = await browser.newContext({ baseURL: BASE, viewport, ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {}) });
    const card = await ctx.newPage();
    await card.goto('/holiday?from=Sam%20Staff');
    await settle(card);
    await expect(card.locator('#stage')).toHaveClass(/on/);
    await look(card, `card: the pouch at ${width}px`, problems, CARD_OPTS);
    await card.locator('#rig').focus();
    await card.keyboard.press('Enter');
    await expect(card.locator('#cta')).toHaveClass(/on/, { timeout: 20_000 });
    await look(card, `card: the card at ${width}px`, problems, CARD_OPTS);
    await press(card, '#next');
    await expect(card.locator('#prompt')).toHaveClass(/on/);
    await card.waitForTimeout(1000); // the screen fades in
    await look(card, `card: before you go at ${width}px`, problems, CARD_OPTS);
    await press(card, '#start');
    await expect(card.locator('#away')).toHaveClass(/on/);
    await card.waitForTimeout(1000);
    await look(card, `card: the countdown at ${width}px`, problems, CARD_OPTS);
    await press(card, '#skipAway');
    await expect(card.locator('#reveal')).toHaveClass(/on/);
    await card.waitForTimeout(5500); // the message, sign-off and buttons fade in one after another
    await look(card, `card: the message at ${width}px`, problems, CARD_OPTS);
    await ctx.close();

    expect(problems, problems.join('\n')).toEqual([]);
  });
}
