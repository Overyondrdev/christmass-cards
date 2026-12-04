// Roles from Yondr Ops (src/ops-roles.js) on staging: the requests Ops sends (the person's own session, X-Yondr-Cards: 1,
// Origin https://ops.overyondrdev.com). Ops has no staging twin, so this plays Ops.
import { test, expect } from '@playwright/test';
import { P, api, pageAs } from './helpers.mjs';

const OPS = 'https://ops.overyondrdev.com';
const ops = (page, method, data) => page.context().request.fetch('/api/ops/roles', {
  method, headers: { origin: OPS, 'x-yondr-cards': '1', 'content-type': 'application/json' }, data: data === undefined ? undefined : JSON.stringify(data) });

test('signed out: 401', async () => {
  const ctx = await api();
  expect((await ctx.get('/api/ops/roles')).status()).toBe(401);
  await ctx.dispose();
});

test('an admin (not an owner) gets 403 through the Ops path', async ({ browser }) => {
  const casey = await pageAs(browser, P.admin);
  expect((await ops(casey, 'GET')).status()).toBe(403);
  expect((await ops(casey, 'PUT', { email: P.jo, role: 'admin' })).status()).toBe(403);
  await casey.context().close();
});

test('an owner grants and removes a role, logged via Ops; can’t change their own', async ({ browser }) => {
  const olivia = await pageAs(browser, P.owner);
  const list = await (await ops(olivia, 'GET')).json();
  expect(list.roles.map((r) => r.id)).toEqual(['admin', 'owner']);
  const set = await ops(olivia, 'PUT', { email: P.jo, role: 'admin' });
  expect(set.status()).toBe(200);
  expect((await set.json()).people.find((p) => p.email === P.jo).role).toBe('admin');
  const admins = await (await olivia.context().request.get('/api/admin/admins')).json();
  expect(admins.log.find((x) => x.target === P.jo && x.action === 'admin_added').via).toBe('ops');
  expect((await ops(olivia, 'PUT', { email: P.owner, role: 'admin' })).status()).toBe(403);
  const off = await ops(olivia, 'PUT', { email: P.jo, role: null });
  expect(off.status()).toBe(200);
  expect((await off.json()).people.some((p) => p.email === P.jo)).toBe(false);
  await olivia.context().close();
});
