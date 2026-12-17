// Browser test: the dashboard must never show a channel as Connected without server evidence.
// Run: CDN_DIR=<dir with node_modules/react, react-dom, htm> node tests/browser/integrations.mjs
// (CDN_DIR lets the test run where public CDNs are blocked; omit it and the real CDN is used.)
import { createRequire } from 'node:module'; import { execSync } from 'node:child_process';
const req = createRequire(import.meta.url); let chromium;
try { ({ chromium } = req('playwright')); } catch { ({ chromium } = createRequire(execSync('npm root -g').toString().trim() + '/')('playwright')); }
import path from 'node:path'; import fs from 'node:fs'; import assert from 'node:assert/strict';
process.env.AI_PROVIDER = 'mock';
const { createApp } = await import('../../server.mjs');
const app = createApp({ log() {} }); await new Promise(r => app.server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.server.address().port}`;
const CDN = process.env.CDN_DIR;
const lib = { 'react.production.min.js': 'react/umd', 'react-dom.production.min.js': 'react-dom/umd', 'htm.umd.js': 'htm/dist' };
const ROUTES = ['overview','onboarding','plan','orchestrator','approvals','agents','outreach','inbox','social','integrations','leads','content','campaigns','reports','knowledge','resources','team','settings'];
const browser = await chromium.launch(); let fails = 0;
const t = async (name, fn) => { try { await fn(); console.log('ok   ' + name); } catch (e) { fails++; console.log('FAIL ' + name + '\n     ' + e.message.split('\n')[0]); } };
async function page({ seed, integrations } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); const p = await ctx.newPage(); p.errors = [];
  p.on('pageerror', e => p.errors.push(String(e))); p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) p.errors.push(m.text()); });
  if (CDN) await p.route(/cdn\.jsdelivr\.net/, r => { const f = Object.keys(lib).find(k => r.request().url().endsWith(k)); f ? r.fulfill({ path: path.join(CDN, 'node_modules', lib[f], f), contentType: 'application/javascript' }) : r.abort(); });
  if (integrations) await p.route('**/api/integrations', integrations);
  if (seed) await p.addInitScript(s => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, JSON.stringify(v)); }, seed);
  return p;
}
const go = async (p, r) => { await p.goto(`${base}/#${r}`); await p.reload(); await p.waitForSelector('#root *', { timeout: 10000 }); await p.waitForTimeout(400); };
const text = p => p.evaluate(() => document.body.innerText);
const pills = (p, label) => p.getByText(label, { exact: true }).count();   // status pills only, not prose

await t('Integrations: no channel is Connected and none can be connected by typing a handle', async () => {
  const p = await page(); await go(p, 'integrations'); const x = await text(p);
  assert.equal(await pills(p, 'Not connected'), 11); assert.equal(await pills(p, 'Connected'), 0, 'a Connected pill is showing');
  assert.equal(await p.locator('button:has-text("Connect")').count(), 0); assert.ok(!/\(demo\)/.test(x));
});
await t('Old demo "connected" flags saved in the browser are ignored and cleared', async () => {
  const p = await page({ seed: { 'orbit.int': { whatsapp: { on: 1, h: '+234 803' }, instagram: { on: 1, h: '@yourbrand' } } } }); await go(p, 'integrations');
  assert.equal(await pills(p, 'Connected'), 0); assert.equal(await p.evaluate(() => localStorage.getItem('orbit.int')), null);
});
await t('Server unreachable: status shows unknown, never connected', async () => {
  const p = await page({ integrations: r => r.abort() }); await go(p, 'integrations'); const x = await text(p);
  assert.equal(await pills(p, 'Status unknown'), 11); assert.equal(await pills(p, 'Connected'), 0);
});
await t('A channel the server reports as verified IS shown as Connected (status is server-driven)', async () => {
  const p = await page({ integrations: r => r.fulfill({ json: { channels: [{ id: 'linkedin', connected: true, account: 'Acme Ltd page', state: 'verified', note: '' }, { id: 'x', connected: false, state: 'not_available', note: 'No integration for this channel has been built yet.' }] } }) });
  await go(p, 'integrations'); const x = await text(p); assert.equal(await pills(p, 'Connected'), 1); assert.ok(/Acme Ltd page/.test(x));
});
await t('Inbox shows no sample threads as real messages', async () => {
  const p = await page(); await go(p, 'inbox'); const x = await text(p); assert.ok(/No channel is connected yet/.test(x)); assert.deepEqual(p.errors, []);
});
await t('All 18 routes render without console errors', async () => {
  const p = await page(); const bad = [];
  for (const r of ROUTES) { await go(p, r); const n = await p.locator('#root').innerText().then(s => s.length); if (n < 50) bad.push(r + ':empty'); }
  assert.deepEqual(bad, []); assert.deepEqual(p.errors, []);
});

await t('Sample data off (default): no invented figures or "Measured" claims on Overview', async () => {
  const p = await page(); await go(p, 'overview'); const x = await text(p);
  assert.equal(await pills(p, 'Measured'), 0); for (const bad of ['218', '₦1,850', '₦1.2M', 'Day 49 of 90', 'finished the competitor snapshot', 'Harmattan']) assert.ok(!x.includes(bad), 'found: ' + bad);
  assert.ok(/No data yet/.test(x)); assert.ok(/Nothing has run yet/.test(x)); assert.ok(!/Demo mode\./.test(x)); assert.deepEqual(p.errors, []);
});
await t('Simulated pages show "no data yet" instead of invented numbers', async () => {
  const p = await page();
  for (const r of ['reports', 'campaigns', 'content', 'outreach', 'orchestrator']) { await go(p, r); const x = await text(p); assert.ok(/no data yet/i.test(x), r); assert.ok(!/12\.4K|Summer Glow/.test(x), r); }
  assert.deepEqual(p.errors, []);
});
await t('Leads and Agents: no invented leads or consent records, no agent shown as Live', async () => {
  const p = await page(); await go(p, 'leads'); let x = await text(p); assert.ok(/No leads yet/.test(x)); for (const n of ['Tunde A.', 'Chioma O.']) assert.ok(!x.includes(n));
  await go(p, 'agents'); assert.equal(await pills(p, 'Live'), 0); assert.ok(await pills(p, 'Not running') > 0); assert.deepEqual(p.errors, []);
});
await t('Asking ORBIT for an objective does not claim anything was queued', async () => {
  const p = await page(); await go(p, 'overview'); await p.fill('input[aria-label="Growth objective"]', 'Get 500 new customers'); await p.keyboard.press('Enter'); await p.waitForTimeout(500);
  const x = await text(p); assert.ok(!/queued|on it/i.test(x)); assert.ok(/Business profile|Tell ORBIT about your business/i.test(x));
});
await t('Demo mode on (explicit opt-in): banner is shown and every route still renders', async () => {
  const p = await page({ seed: { 'orbit.sample': true } }); await go(p, 'overview'); let x = await text(p);
  assert.ok(/Demo mode\./.test(x)); assert.ok(await pills(p, 'Measured') > 0); const bad = [];
  for (const r of ROUTES) { await go(p, r); if ((await p.locator('#root').innerText()).length < 50) bad.push(r); }
  assert.deepEqual(bad, []); assert.deepEqual(p.errors, []);
});
await t('Settings > Mode switches between Live and Demo', async () => {
  const p = await page(); await go(p, 'settings'); await p.getByRole('button', { name: 'Mode', exact: true }).click(); await p.waitForTimeout(700); assert.ok(/AI provider/.test(await text(p))); await p.getByRole('button', { name: 'Demo', exact: true }).click(); await p.waitForTimeout(800);
  assert.equal(await p.evaluate(() => localStorage.getItem('orbit.sample')), 'true'); assert.ok(/Demo mode\./.test(await text(p)));
  await p.getByRole('button', { name: 'Switch to Live' }).click(); await p.waitForTimeout(800); assert.equal(await p.evaluate(() => localStorage.getItem('orbit.sample')), 'false'); assert.ok(!/Demo mode\./.test(await text(p)));
});
await browser.close(); app.server.close(); console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
