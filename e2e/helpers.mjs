// Shared by the end-to-end tests. Test people come from src/test-people.js (fictional; staging only).
import { expect, request as pwRequest } from '@playwright/test';
import { TEST_PEOPLE } from '../src/test-people.js';

export const BASE = (process.env.STAGING_URL || 'https://staging-cards.overyondrdev.com').replace(/\/+$/, '');
// Never run against the live list: these tests empty the database they run against.
if (!/^https:\/\/staging-[\w-]+\.overyondrdev\.com$/.test(BASE)) throw new Error(`e2e: ${BASE} is not a staging host`);
export const KEY = process.env.STAGING_TEST_SESSION_KEY || '';
if (!KEY) throw new Error('e2e: set STAGING_TEST_SESSION_KEY (a staging CI key; README "Staging")');
export const LIVE = 'https://cards.overyondrdev.com';

export const P = Object.fromEntries(Object.entries(TEST_PEOPLE).map(([k, p]) => [k, p.email]));
const proxy = process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {};

/** An API client outside any browser (setup, reset, state). */
export const api = (opts = {}) => pwRequest.newContext({ baseURL: BASE, ...proxy, ...opts });

async function staging(path, data) {
  const ctx = await api();
  const res = await ctx.post(path, { headers: { 'x-staging-key': KEY }, data });
  const body = await res.text();
  await ctx.dispose();
  if (!res.ok()) throw new Error(`${path} failed: ${res.status()} ${body}`);
  return body;
}
/** Empty staging and recreate the test people and the sample clients (list open). */
export const reset = () => staging('/__staging/reset', { seed: true });
/** Switch the list: 'open' | 'closed' | 'retired'. */
export const setState = (state) => staging('/__staging/state', { state });

/** Sign a browser context in as a test person (sets the staging-only test session cookie). */
export async function signInAs(context, email) {
  await context.clearCookies();
  const res = await context.request.post('/__staging/test-login', { headers: { 'x-staging-key': KEY }, data: { as: email } });
  expect(res.status(), `test sign-in as ${email}`).toBe(200);
}

/**
 * A new page signed in as this person. Staging resets give test people a fresh start, so the first-visit tour
 * (yondr-tour.js) stays away unless `tour: true` (e2e/10-tour.spec.mjs).
 */
export async function pageAs(browser, email, { tour = false, ...options } = {}) {
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1280, height: 900 }, ...proxy, ...options });
  if (!tour) await context.addInitScript(() => { try { localStorage.setItem('yondr-tour.off', '1'); } catch { /* ignore */ } });
  await signInAs(context, email);
  return context.newPage();
}

/** A same-origin JSON call from a signed-in page's context (what the app itself sends). */
export const call = (page, method, path, data) =>
  page.context().request.fetch(path, { method, headers: { origin: BASE, 'content-type': 'application/json' }, data: data === undefined ? undefined : JSON.stringify(data) });
