// Browser test, signed-in mode: real server + real Postgres, a stubbed Supabase Auth endpoint.
// Run: TEST_DATABASE_URL=postgres://user@host:5432/orbit_test CDN_DIR=<dir with node_modules/react, react-dom, htm> node tests/browser/signed-in.mjs
import { createRequire } from 'node:module'; import { execSync } from 'node:child_process'; import path from 'node:path'; import assert from 'node:assert/strict';
const req = createRequire(import.meta.url); let chromium;
try { ({ chromium } = req('playwright')); } catch { ({ chromium } = createRequire(execSync('npm root -g').toString().trim() + '/')('playwright')); }
const URL_ = process.env.TEST_DATABASE_URL; if (!URL_ || !/test/.test(URL_)) { console.log('skip: set TEST_DATABASE_URL (database name must contain "test"; it is wiped)'); process.exit(0); }
process.env.AI_PROVIDER = 'mock';
const SECRET = 'browser-test-secret-0123456789abcdef', SB = 'https://stub.supabase.test';
const { default: pg } = await import('pg'); const c0 = new pg.Client({ connectionString: URL_ }); await c0.connect(); await c0.query('drop schema public cascade; create schema public; drop schema if exists auth cascade'); await c0.end();
const { migrate } = await import('../../server/migrate.mjs'); await migrate(URL_, { local: true });
const { signJwt } = await import('../../server/auth.mjs'); const { createApp } = await import('../../server.mjs');
const mailbox = [], MAIL = { on: false }, mail = { get configured() { return MAIL.on; }, appUrl: 'https://orbit.example', send: async m => { mailbox.push(m); } };
const app = createApp({ log() {}, databaseUrl: URL_, jwtSecret: SECRET, mail }); await new Promise(r => app.server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${app.server.address().port}`;
const U = { owner: '11111111-1111-4111-8111-111111111111', editor: '22222222-2222-4222-8222-222222222222', guest: '33333333-3333-4333-8333-333333333333', other: '44444444-4444-4444-8444-444444444444' };
const EMAIL = { [U.owner]: 'owner@ayb.test', [U.editor]: 'editor@ayb.test', [U.guest]: 'guest@ayb.test', [U.other]: 'other@ayb.test' };
const token = id => signJwt({ sub: id, role: 'authenticated', email: EMAIL[id], exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET);
const CDN = process.env.CDN_DIR, lib = { 'react.production.min.js': 'react/umd', 'react-dom.production.min.js': 'react-dom/umd', 'htm.umd.js': 'htm/dist' };
const browser = await chromium.launch(); let fails = 0;
const t = async (name, fn) => { try { await fn(); console.log('ok   ' + name); } catch (e) { fails++; console.log('FAIL ' + name + '\n     ' + e.message.split('\n').slice(0, 5).join('\n     ') + '\n     at ' + (String(e.stack).match(/signed-in.mjs:\d+/) || [''])[0]); } };
async function open(who) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), p = await ctx.newPage(); p.errors = []; p.setDefaultTimeout(6000);
  p.on('pageerror', e => p.errors.push(String(e))); p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) p.errors.push(m.text()); });
  if (CDN) await p.route(/cdn\.jsdelivr\.net/, r => { const f = Object.keys(lib).find(k => r.request().url().endsWith(k)); f ? r.fulfill({ path: path.join(CDN, 'node_modules', lib[f], f), contentType: 'application/javascript' }) : r.abort(); });
  await p.route(SB + '/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ access_token: token(U[who]), refresh_token: 'r', expires_in: 3600 }) }));
  await p.route(base + '/', async r => { const res = await r.fetch(); await r.fulfill({ response: res, body: (await res.text()).replace('supabaseUrl:"",anonKey:""', `supabaseUrl:"${SB}",anonKey:"anon"`) }); });
  return p;
}
const settle = p => p.waitForTimeout(500), body = p => p.evaluate(() => document.body.innerText);
async function signIn(p, nav, hash = '') { await p.goto(base + '/' + hash); await p.fill('#ge', 'a@b.co'); await p.fill('#gp', 'secret1'); await p.getByRole('button', { name: 'Sign in', exact: true }).click(); await settle(p); if (nav) { await p.locator('aside button.nav', { hasText: nav }).first().click(); await settle(p); } }
const api = (m, u, who, b) => fetch(base + u, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token(U[who]) }, body: b ? JSON.stringify(b) : undefined }).then(async r => ({ status: r.status, json: await r.json().catch(() => ({})) }));
let wsId;

await t('Sign in, create a workspace, see the real role', async () => {
  const p = await open('owner'); await signIn(p); assert.match(await body(p), /Name your business/);
  await p.fill('#wn', 'Ayb Fashion'); await p.getByRole('button', { name: 'Create workspace' }).click(); await settle(p);
  const ws = (await api('GET', '/api/workspaces', 'owner')).json.workspaces; assert.equal(ws.length, 1); wsId = ws[0].id;
  const x = await body(p); assert.match(x, /Ayb Fashion/); assert.doesNotMatch(x, /Previewing as/); assert.deepEqual(p.errors, []);
});

await t('Knowledge: nothing is pre-filled as confirmed; a saved fact survives reload and is verified by the owner', async () => {
  const p = await open('owner'); await signIn(p, 'Knowledge'); const x = await body(p); 
  assert.doesNotMatch(x, /Online retail|43%|94 of 218/); assert.match(x, /Knowledge coverage: 13%/); assert.doesNotMatch(x, /Confirmed by you/);   // 13% = the two settings ORBIT derives itself, nothing entered yet
  await p.getByRole('button', { name: 'Add', exact: true }).first().click({ timeout: 4000 }); await p.locator('.row input').first().fill('Lagos mainland, Nigeria'); await p.getByRole('button', { name: 'Save', exact: true }).click(); await settle(p);
  const recs = (await api('GET', `/api/w/${wsId}/knowledge`, 'owner')).json.records; assert.equal(recs.length, 1); assert.equal(recs[0].body, 'Lagos mainland, Nigeria'); assert.equal(recs[0].verification, 'verified'); assert.match(recs[0].source, /^fact:f\d+$/);
  await p.reload(); await settle(p); assert.match(await body(p), /Lagos mainland, Nigeria/); assert.match(await body(p), /Confirmed by you/); assert.deepEqual(p.errors, []);
});

const posts = who => api('GET', `/api/w/${wsId}/content`, who || 'owner').then(r => { if (!r.json.items) throw new Error('content list failed: ' + r.status + ' ' + JSON.stringify(r.json)); return r.json.items; });
const cal = async p => { await p.getByRole('button', { name: 'Studio', exact: true }).first().click(); await settle(p); };
const btn = (p, name) => p.getByRole('button', { name, exact: true });
await t('Social: draft, send for approval and approve are saved on the server with a status trail', async () => {
  const p = await open('owner'); await signIn(p, 'Social'); await cal(p); await btn(p, '+ New content').click(); await p.fill('#scp', 'Hello Lagos! Our new range is here. Message us to order.'); await btn(p, 'Save draft').click(); await settle(p);
  let it = await posts(); assert.equal(it.length, 1); assert.equal(it[0].status, 'draft'); assert.equal(it[0].data.caption, 'Hello Lagos! Our new range is here. Message us to order.');
  await btn(p, 'Send for approval').click(); await settle(p); assert.equal((await posts())[0].status, 'pending_approval');
  await btn(p, 'Approve').click(); await settle(p); it = await posts(); assert.equal(it[0].status, 'approved');
  const h = (await api('GET', `/api/w/${wsId}/content/${it[0].id}`, 'owner')).json; assert.deepEqual(h.history.map(e => e.to_status), ['draft', 'pending_approval', 'approved']); assert.equal(h.platform_post_id, null);
  await p.reload(); await settle(p); await p.locator('aside button.nav', { hasText: 'Social' }).first().click(); await settle(p); await cal(p); assert.match(await body(p), /Hello Lagos/); assert.deepEqual(p.errors, []);   // survives reload: read from the server
});

await t('Editing an approved post sends it back to draft on the server', async () => {
  const p = await open('owner'); await signIn(p, 'Social'); await cal(p); await p.getByText('Hello Lagos', { exact: false }).first().click(); await settle(p);
  await btn(p, 'Edit').click(); await p.fill('#scp', 'Hello Lagos! New wording that nobody approved yet.'); await btn(p, 'Save draft').click(); await settle(p);
  const it = (await posts())[0]; assert.equal(it.status, 'draft'); assert.match(it.data.caption, /New wording/);
  const h = (await api('GET', `/api/w/${wsId}/content/${it.id}`, 'owner')).json; assert.deepEqual(h.history.map(e => e.to_status), ['draft', 'pending_approval', 'approved', 'draft']);
});

await t('An editor (real role from the server) can draft and send for approval but cannot approve', async () => {
  const c = new pg.Client({ connectionString: URL_ }); await c.connect(); await c.query("insert into members(workspace_id, user_id, role) values ($1,$2,'editor')", [wsId, U.editor]); await c.end();
  const p = await open('editor'); await signIn(p, 'Social'); await cal(p); assert.doesNotMatch(await body(p), /Previewing as/);
  await p.getByText('New wording', { exact: false }).first().click(); await settle(p); await btn(p, 'Send for approval').click(); await settle(p);
  assert.equal((await posts())[0].status, 'pending_approval');
  await btn(p, 'Approve').click(); await settle(p); assert.match(await body(p), /Your role can.t approve content/); assert.equal((await posts())[0].status, 'pending_approval');   // the screen refuses, and so does the server (next line)
  assert.equal((await api('POST', `/api/w/${wsId}/content/${(await posts())[0].id}/status`, 'editor', { to: 'approved' })).status, 403);   // and the server refuses it even if asked directly
});

await t('If the server refuses a change, the screen shows what the server holds', async () => {
  const p = await open('owner'); await signIn(p, 'Social'); await cal(p); const it = (await posts())[0];
  await p.getByText('New wording', { exact: false }).first().click(); await settle(p);               // page now believes: pending approval
  assert.equal((await api('POST', `/api/w/${wsId}/content/${it.id}/status`, 'owner', { to: 'approved' })).status, 200);
  assert.equal((await api('POST', `/api/w/${wsId}/content/${it.id}/status`, 'owner', { to: 'archived' })).status, 200);   // someone else archives it
  await btn(p, 'Approve').click(); await settle(p); await p.waitForTimeout(600);
  assert.equal((await posts())[0].status, 'archived'); const x = await body(p); assert.match(x, /Cannot move from archived to approved/); assert.match(x, /Archived/);
});
await t('AI plan runs as a recorded workspace task and its drafts are saved; the open AI route is closed', async () => {
  const before = (await posts()).length, p = await open('owner'); await signIn(p, 'Social'); await cal(p);
  await p.fill('#aiproduct', 'Handmade Ankara bags'); await btn(p, 'Plan my week').click();
  await p.waitForFunction(() => /drafts created[^\n]*Used \d+ verified facts? from Knowledge/.test(document.body.innerText), null, { timeout: 8000 });   // the toast says Knowledge was used (an earlier test saved and verified one)
  await p.waitForTimeout(1800);
  const u = (await api('GET', `/api/w/${wsId}/ai/usage`, 'owner')).json; assert.equal(u.recent[0].kind, 'week_plan'); assert.equal(u.recent[0].status, 'done'); assert.ok(u.used > 0);
  assert.equal((await posts()).length - before, 7);                                   // the 7 drafts reached the server
  assert.equal((await fetch(base + '/api/ai/week-plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ product: 'x', platforms: ['instagram'] }) })).status, 401);
  assert.deepEqual(p.errors, []);
});
await t('QA gate in the dashboard: owner turns the rule on; unchecked wording is refused; "Check all AI drafts" saves a result that lets it through', async () => {
  const p = await open('owner'); await signIn(p, 'Settings'); await p.getByRole('button', { name: 'Mode', exact: true }).first().click(); await settle(p);
  await p.getByLabel('Require a passing AI check').click(); await settle(p);
  assert.equal((await api('GET', `/api/w/${wsId}/me`, 'owner')).json.require_qa, true);
  await p.locator('aside button.nav', { hasText: 'Social' }).first().click(); await settle(p); await cal(p);
  await btn(p, '+ New content').click(); await p.fill('#scp', 'Fresh Ankara bags are in stock this week. Message us to order yours today.'); await p.fill('#sct', 'Message us to order'); await btn(p, 'Save draft').click(); await settle(p);
  const id = (await posts()).find(x => /Fresh Ankara/.test(x.data.caption)).id;
  await btn(p, 'Send for approval').click(); await settle(p); await p.waitForTimeout(500);
  assert.equal((await posts()).find(x => x.id === id).status, 'draft'); assert.match(await body(p), /Run the AI check first/);      // refused, screen reverted
  await p.getByText('Fresh Ankara', { exact: false }).first().click().catch(() => {}); await settle(p);
  await btn(p, 'AI check').click(); await p.waitForTimeout(1500);
  const q = (await api('GET', `/api/w/${wsId}/content/${id}`, 'owner')).json; assert.ok(q.data.qa && !q.data.ai, 'result is shown on the manual post, which is not labelled AI-written');
  await p.getByText('Fresh Ankara', { exact: false }).first().click().catch(() => {}); await settle(p);
  await btn(p, 'Send for approval').click(); await settle(p); await p.waitForTimeout(500);
  assert.equal((await posts()).find(x => x.id === id).status, 'pending_approval'); assert.deepEqual(p.errors, []);
});

let inviteUrl;
await t('Team: the owner invites someone in the dashboard and gets a one-time link; the pending invite is listed', async () => {
  const p = await open('owner'); await signIn(p, 'Team'); let x = await body(p);
  assert.match(x, /owner@ayb\.test \(you\)/); assert.doesNotMatch(x, /Adaeze|tunde@yourbusiness/);        // real members only, no sample people
  await p.getByLabel('Invite email').fill('Guest@Ayb.test'); await p.getByLabel('Invite role').selectOption('viewer'); await btn(p, 'Create invite link').click(); await settle(p);
  inviteUrl = await p.getByLabel('Invite link').inputValue(); assert.match(inviteUrl, /\/#invite=[0-9a-f]{64}$/);
  x = await body(p); assert.match(x, /only time the link is shown/); assert.match(x, /guest@ayb\.test/);
  await btn(p, 'Done').click(); await settle(p); assert.equal(await p.getByLabel('Invite link').count(), 0);   // gone once dismissed
  await p.reload(); await settle(p); await p.locator('aside button.nav', { hasText: 'Team' }).first().click(); await settle(p);
  x = await body(p); assert.match(x, /Pending invites/); assert.match(x, /guest@ayb\.test/); assert.doesNotMatch(x, /#invite=/); assert.deepEqual(p.errors, []);
});
await t('Invite link: the invited person signs in, joins with the invited role, and the token leaves the address bar', async () => {
  const p = await open('guest'); await signIn(p, null, new URL(inviteUrl).hash);
  await p.waitForFunction(() => /Ayb Fashion/.test(document.body.innerText), null, { timeout: 6000 }); await settle(p);
  assert.equal((await api('GET', `/api/w/${wsId}/me`, 'guest')).json.role, 'viewer');
  assert.equal(await p.evaluate(() => location.hash), ''); assert.equal(await p.evaluate(() => localStorage.getItem('orbit.invite')), null);
  assert.doesNotMatch(await body(p), /Invite not accepted/); assert.deepEqual(p.errors, []);
  const again = await api('POST', '/api/invites/accept', 'guest', { token: new URL(inviteUrl).hash.slice(8) }); assert.equal(again.status, 400);   // single use
});
await t('Invite link opened by the wrong account is refused with a clear message and adds nobody', async () => {
  const inv = (await api('POST', `/api/w/${wsId}/invites`, 'owner', { email: 'someone.else@ayb.test', role: 'editor' })).json;
  const p = await open('other'); await signIn(p, null, '#invite=' + inv.token);
  await p.waitForFunction(() => /Invite not accepted: This invite is not valid/.test(document.body.innerText), null, { timeout: 6000 });
  assert.equal((await api('GET', `/api/w/${wsId}/me`, 'other')).status, 404);
  assert.equal(await p.evaluate(() => localStorage.getItem('orbit.invite')), null);
});
await t('Team: the owner changes a role and removes a member in the dashboard; the removed person loses access at once', async () => {
  const p = await open('owner'); await signIn(p, 'Team');
  await p.getByLabel('Role for guest@ayb.test').selectOption('editor'); await settle(p); assert.equal((await api('GET', `/api/w/${wsId}/me`, 'guest')).json.role, 'editor');
  const row = p.locator('.row', { hasText: 'guest@ayb.test' }); await row.getByRole('button', { name: 'Remove', exact: true }).click(); await row.getByRole('button', { name: 'Confirm', exact: true }).click(); await settle(p);
  assert.equal((await api('GET', `/api/w/${wsId}/me`, 'guest')).status, 404); assert.doesNotMatch(await body(p), /guest@ayb\.test \(/);
  assert.equal(await p.locator('.row', { hasText: 'owner@ayb.test' }).getByRole('button', { name: /Remove|Leave/ }).count(), 0);   // the owner has no remove button
  assert.deepEqual(p.errors, []);
});
await t('An editor has no Team page in the menu, and the server refuses invite actions even when asked directly', async () => {
  const p = await open('editor'); await signIn(p, 'Social'); assert.equal(await p.locator('aside button.nav', { hasText: 'Team' }).count(), 0);
  assert.equal((await api('GET', `/api/w/${wsId}/team`, 'editor')).status, 200);                                            // reading the team list is allowed for members
  assert.equal((await api('GET', `/api/w/${wsId}/invites`, 'editor')).status, 403);
  assert.equal((await api('POST', `/api/w/${wsId}/invites`, 'editor', { email: 'x@ayb.test', role: 'viewer' })).status, 403);
  assert.equal((await api('PATCH', `/api/w/${wsId}/team/${U.owner}`, 'editor', { role: 'viewer' })).status, 403); assert.deepEqual(p.errors, []);
});
await t('Automatic email: the invite is emailed, no link is shown on screen, and the emailed link works; Resend sends a fresh one', async () => {
  MAIL.on = true; const p = await open('owner'); await signIn(p, 'Team');
  await p.getByLabel('Invite email').fill('guest@ayb.test'); await p.getByLabel('Invite role').selectOption('viewer'); await btn(p, 'Create invite link').click(); await settle(p);
  assert.equal(mailbox.length, 1); assert.equal(mailbox[0].to, 'guest@ayb.test'); assert.equal(await p.getByLabel('Invite link').count(), 0); assert.match(await body(p), /Invite emailed to guest@ayb\.test/);
  assert.ok(!(await body(p)).includes('#invite='));
  await p.locator('.row', { hasText: 'guest@ayb.test' }).getByRole('button', { name: 'Resend', exact: true }).click(); await settle(p); assert.equal(mailbox.length, 2);
  const link = /https:\/\/orbit\.example(\/#invite=[0-9a-f]{64})/.exec(mailbox[1].text); assert.ok(link);
  const g = await open('guest'); await signIn(g, null, link[1].slice(1)); await g.waitForFunction(() => /Ayb Fashion/.test(document.body.innerText), null, { timeout: 6000 });
  assert.equal((await api('GET', `/api/w/${wsId}/me`, 'guest')).json.role, 'viewer'); assert.deepEqual(p.errors, []); MAIL.on = false;
});
await t('Business profile: filled in on the page, saved on the server, and still there after reload; nothing is kept only on the device', async () => {
  const p = await open('owner'); await signIn(p, 'Business profile');
  assert.match(await body(p), /Business name/); await p.fill('#oname', 'Ayb Fashion'); await p.fill('#olocation', 'Yaba, Lagos'); await btn(p, 'Next').click();
  await p.fill('#oproducts', 'Ankara bags and dresses'); await p.fill('#oprices', 'Bags from ₦25,000'); await btn(p, 'Next').click(); await btn(p, 'Next').click(); await btn(p, 'Save profile').click(); await settle(p);
  const pr = (await api('GET', `/api/w/${wsId}/profile`, 'owner')).json.profile; assert.equal(pr.version, 1); assert.equal(pr.data.name, 'Ayb Fashion'); assert.equal(pr.data.prices, 'Bags from ₦25,000');
  assert.equal(await p.evaluate(() => localStorage.getItem('orbit.bp')), null);                                       // not kept in the browser when signed in
  await p.reload(); await settle(p); await p.locator('aside button.nav', { hasText: 'Business profile' }).first().click(); await settle(p);
  const x = await body(p); assert.match(x, /Your business profile/); assert.match(x, /Ankara bags and dresses/); assert.deepEqual(p.errors, []);
  const q = await open('owner'); await signIn(q, 'Overview'); assert.doesNotMatch(await body(q), /Tell ORBIT about your business/);   // the "start" banner is gone for everyone once it exists
});
await t('Business profile: a save made from an out-of-date copy is refused and the screen reloads what the server holds', async () => {
  const p = await open('owner'); await signIn(p, 'Business profile'); await btn(p, 'Edit profile').click(); await p.fill('#oname', 'Owner rename');
  const cur = (await api('GET', `/api/w/${wsId}/profile`, 'editor')).json.profile; assert.equal((await api('PUT', `/api/w/${wsId}/profile`, 'editor', { data: { ...cur.data, name: 'Editor rename' }, version: cur.version })).status, 200);
  await btn(p, 'Next').click(); await btn(p, 'Next').click(); await btn(p, 'Next').click(); await btn(p, 'Save profile').click(); await settle(p);
  assert.match(await body(p), /changed by someone else/); assert.equal((await api('GET', `/api/w/${wsId}/profile`, 'owner')).json.profile.data.name, 'Editor rename');
});
await t('Business profile: a viewer can read it but has no Edit button, and the server refuses their save', async () => {
  const c = new pg.Client({ connectionString: URL_ }); await c.connect(); await c.query("insert into members(workspace_id, user_id, role, email) values ($1,$2,'viewer','other@ayb.test') on conflict do nothing", [wsId, U.other]); await c.end();
  const p = await open('other'); await signIn(p, 'Business profile'); const x = await body(p);
  assert.match(x, /Your business profile/); assert.match(x, /Editor rename/); assert.equal(await p.getByRole('button', { name: 'Edit profile', exact: true }).count(), 0);
  assert.equal((await api('PUT', `/api/w/${wsId}/profile`, 'other', { data: { name: 'No' }, version: 2 })).status, 403); assert.deepEqual(p.errors, []);
});
await t('Workspace data: saved on the server, back after a fresh sign-in, not kept on the device, and a stale write is refused', async () => {
  const p = await open('owner'); await signIn(p);
  const ws = (await api('GET', '/api/workspaces', 'owner')).json.workspaces[0].id, url = `/api/w/${ws}/state`;
  const server = async () => (await api('GET', url, 'owner')).json.state.log;
  await p.waitForFunction(() => CLOUD.push); await p.evaluate(() => CLOUD.push('log', [['kept']])); await settle(p);
  assert.deepEqual((await server()).data, [['kept']]);
  assert.equal(await p.evaluate(() => localStorage.getItem('orbit.log')), null);
  const q = await open('owner'); await signIn(q); await q.waitForFunction(() => CLOUD.push);
  assert.deepEqual(await q.evaluate(() => CLOUD.d.log), [['kept']]);
  await api('PUT', url + '/log', 'owner', { data: [['other person']], version: (await server()).version });
  await q.evaluate(() => CLOUD.push('log', [['stale']])); await settle(q); await settle(q);
  assert.deepEqual((await server()).data, [['other person']]);
  assert.deepEqual(await q.evaluate(() => CLOUD.d.log), [['other person']]);
});
await browser.close(); app.server.close(); console.log(fails ? fails + ' failed' : 'all passed'); process.exit(fails ? 1 : 0);
