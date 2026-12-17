// UI test for publishing, in jsdom (no real browser, no layout): the real page script, the real server, real Postgres, a fake Graph API.
// Needs: npm i jsdom react@18.3.1 react-dom@18.3.1 htm@3.1.1 in a folder, then
//   TEST_DATABASE_URL=postgres://user:pass@host:5432/orbit_test UI_DIR=<that folder> node tests/browser/publishing-ui.mjs
// jsdom 27 or newer is needed (it uses requestInterceptor). jsdom is not a browser: this checks that the new screens render and call the server correctly, not how they look.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import assert from 'node:assert/strict';
const URL_ = process.env.TEST_DATABASE_URL, UI = process.env.UI_DIR; if (!URL_ || !/test/.test(URL_) || !UI) { console.log('skip: set TEST_DATABASE_URL (name must contain "test") and UI_DIR'); process.exit(0); }
const { JSDOM, VirtualConsole, requestInterceptor } = createRequire(path.join(UI, 'x.js'))('jsdom');
process.env.AI_PROVIDER = 'mock';
const SECRET = 'browser-test-secret-0123456789abcdef', SB = 'https://stub.supabase.test';
const { default: pg } = await import('pg'); const c0 = new pg.Client({ connectionString: URL_ }); await c0.connect(); await c0.query('drop schema public cascade; create schema public; drop schema if exists auth cascade'); await c0.end();
const { migrate } = await import('../../server/migrate.mjs'); await migrate(URL_, { local: true });
const { signJwt } = await import('../../server/auth.mjs'); const { createApp } = await import('../../server.mjs');
const { createPublishing } = await import('../../server/publishing.mjs'); const { createBox } = await import('../../server/secretbox.mjs'); const { createFacebook } = await import('../../server/publishers/facebook.mjs'); const { fakeGraph } = await import('../fakegraph.mjs');
const g = await fakeGraph(); g.mode = 'ok';
const app = createApp({ log() {}, databaseUrl: URL_, jwtSecret: SECRET, publishing: createPublishing({ box: createBox(crypto.randomBytes(32).toString('base64')), adapters: { facebook: createFacebook({ base: g.base, timeoutMs: 1500 }) } }) });
await new Promise(r => app.server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${app.server.address().port}`;
const U = { owner: '11111111-1111-4111-8111-111111111111', editor: '22222222-2222-4222-8222-222222222222' }, EMAIL = { [U.owner]: 'owner@ayb.test', [U.editor]: 'editor@ayb.test' };
const token = id => signJwt({ sub: id, role: 'authenticated', email: EMAIL[id], exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET);
const api = (m, u, who, b) => fetch(base + u, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token(U[who]) }, body: b ? JSON.stringify(b) : undefined }).then(async r => ({ status: r.status, json: await r.json().catch(() => ({})) }));
const lib = { 'react.production.min.js': 'react/umd', 'react-dom.production.min.js': 'react-dom/umd', 'htm.umd.js': 'htm/dist' };
const loader = requestInterceptor(async request => { const f = Object.keys(lib).find(k => request.url.endsWith(k)); return new Response(f ? fs.readFileSync(path.join(UI, 'node_modules', lib[f], f)) : '', { status: 200, headers: { 'content-type': 'application/javascript' } }); });
let fails = 0; const t = async (name, fn) => { try { await fn(); console.log('ok   ' + name); } catch (e) { fails++; console.log('FAIL ' + name + '\n     ' + String(e.stack).split('\n').slice(0, 5).join('\n     ')); } };
const wait = ms => new Promise(r => setTimeout(r, ms));

async function open(who) {
  const errors = [], vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(String(e.message))); vc.on('error', m => errors.push(String(m)));
  const html = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../../public/index.html'), 'utf8').replace('supabaseUrl:"",anonKey:""', `supabaseUrl:"${SB}",anonKey:"anon"`);
  const dom = new JSDOM(html, { url: base + '/', runScripts: 'dangerously', resources: { interceptors: [loader] }, pretendToBeVisual: true, virtualConsole: vc, beforeParse(w) {
    w.fetch = (u, o = {}) => String(u).startsWith(SB) ? Promise.resolve(new Response(JSON.stringify({ access_token: token(U[who]), refresh_token: 'r', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } })) : fetch(String(u).startsWith('/') ? base + u : u, o);
    w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })); w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
  } });
  await wait(600); return { dom, w: dom.window, d: dom.window.document, errors };
}
const text = p => { const b = p.d.body.cloneNode(true); b.querySelectorAll('script,style').forEach(n => n.remove()); return b.textContent.replace(/\s+/g, ' '); };
const btn = (p, name, nth = 0) => { const m = [...p.d.querySelectorAll('button')].filter(b => b.textContent.trim() === name); if (!m[nth]) throw new Error(`no button "${name}". Page says: ${text(p).slice(0, 300)}`); return m[nth]; };
const click = async (p, name, nth = 0) => { btn(p, name, nth).click(); await wait(500); };
const fill = async (p, sel, v) => { const el = p.d.querySelector(sel); if (!el) throw new Error('no field ' + sel); const proto = el.tagName === 'SELECT' ? p.w.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? p.w.HTMLTextAreaElement.prototype : p.w.HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); el.dispatchEvent(new p.w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); await wait(150); };
const nav = async (p, label) => { const b = [...p.d.querySelectorAll('aside button.nav')].find(x => x.textContent.includes(label)); if (!b) throw new Error('no nav ' + label); b.click(); await wait(600); };
async function signIn(p) { await fill(p, '#ge', 'a@b.co'); await fill(p, '#gp', 'secret1'); await click(p, 'Sign in'); await wait(700); }

let wsId, p;
await t('owner signs in and creates a workspace', async () => { p = await open('owner'); await signIn(p); await fill(p, '#wn', 'Ayb Bakery'); await click(p, 'Create workspace'); await wait(500); wsId = (await api('GET', '/api/workspaces', 'owner')).json.workspaces[0].id; assert.ok(wsId); assert.match(text(p), /Ayb Bakery/); });
await t('Integrations shows Facebook publishing as not connected, with a form for the owner', async () => {
  await nav(p, 'Integrations'); const x = text(p); assert.match(x, /Facebook Page: publishing/); assert.match(x, /Not connected/); assert.ok(p.d.querySelector('#cpfacebook') && p.d.querySelector('#ctfacebook'));
  assert.equal(p.d.querySelector('#ctfacebook').type, 'password');
});
await t('a wrong token is refused and nothing is shown as connected', async () => {
  await fill(p, '#cpfacebook', '1234567890'); await fill(p, '#ctfacebook', 'bad-token-xxxxxxxxxxxxxxxxxx'); await click(p, 'Check and connect'); await wait(500);
  assert.match(text(p), /Not connected/); assert.equal((await api('GET', `/api/w/${wsId}/channels`, 'owner')).json.channels[0].connected, false);
});
await t('a good token connects: shown as Connected with the Page name; the token is gone from the page and the server never returns it', async () => {
  await fill(p, '#ctfacebook', 'good-token-1111111111'); await click(p, 'Check and connect'); await wait(600);
  const x = text(p); assert.match(x, /Acme Bakery/); assert.ok(!x.includes('good-token')); assert.equal(p.d.querySelector('#ctfacebook').value, '');
  assert.equal((await api('GET', `/api/w/${wsId}/channels`, 'owner')).json.channels[0].connected, true); assert.ok(![...p.d.querySelectorAll('input')].some(i => i.value.includes('good-token')));
});
let postId;
await t('Social: write, approve; Publish now asks for confirmation first and sends nothing until confirmed', async () => {
  await nav(p, 'Social'); await click(p, 'Studio'); await click(p, '+ New content'); await fill(p, '#sp', 'facebook'); await fill(p, '#scp', 'Fresh bread every morning in Yaba.');
  await click(p, 'Save draft'); await click(p, 'Send for approval'); await click(p, 'Approve'); await wait(500);
  const it = (await api('GET', `/api/w/${wsId}/content`, 'owner')).json.items; assert.equal(it.length, 1); postId = it[0].id; assert.equal(it[0].status, 'approved'); assert.equal(it[0].platform, 'facebook');
  await click(p, 'Publish now'); assert.match(text(p), /cannot take a live post back/); assert.equal(g.reqs.filter(r => r.edge === 'feed').length, 0);
  await click(p, 'Cancel'); assert.doesNotMatch(text(p), /cannot take a live post back/); assert.equal(g.reqs.filter(r => r.edge === 'feed').length, 0);
});
await t('confirming publishes: Facebook gets the text, the post is posted with its platform id, and the screen says so', async () => {
  await click(p, 'Publish now'); await click(p, 'Confirm: publish now'); await wait(900);
  const sent = g.reqs.filter(r => r.edge === 'feed'); assert.equal(sent.length, 1); assert.equal(sent[0].form.message, 'Fresh bread every morning in Yaba.');
  const it = (await api('GET', `/api/w/${wsId}/content/${postId}`, 'owner')).json; assert.equal(it.status, 'posted'); assert.match(it.platform_post_id, /^1234567890_\d+$/);
  const x = text(p); assert.match(x, /Posted by ORBIT/); assert.match(x, new RegExp(it.platform_post_id)); assert.doesNotMatch(x, /ORBIT has not verified/); assert.equal(btn_exists(p, 'Publish now'), false);
});
function btn_exists(p, n) { return [...p.d.querySelectorAll('button')].some(b => b.textContent.trim() === n); }
await t('after a reload the post is still shown as published by ORBIT (read from the server)', async () => {
  p.w.close(); p = await open('owner'); await signIn(p); await nav(p, 'Social'); await click(p, 'Studio'); const x = text(p); assert.match(x, /Fresh bread every morning/); assert.match(x, /Posted by ORBIT/);
});
await t('an unclear answer from Facebook holds the post as Publishing and offers Resolve, never a retry', async () => {
  await click(p, '+ New content'); await fill(p, '#sp', 'facebook'); await fill(p, '#scp', 'Second post for Yaba.'); await click(p, 'Save draft'); await click(p, 'Send for approval'); await click(p, 'Approve'); await wait(400);
  g.mode = 'error500'; const n0 = g.reqs.filter(r => r.edge === 'feed').length; await click(p, 'Publish now'); await click(p, 'Confirm: publish now'); await wait(900);
  const x = text(p); assert.match(x, /did not get a clear answer/); assert.ok(btn_exists(p, 'It is not on the Page')); assert.equal(btn_exists(p, 'Publish now'), false); assert.equal(g.reqs.filter(r => r.edge === 'feed').length, n0 + 1);
  await click(p, 'It is not on the Page'); await wait(400); const it = (await api('GET', `/api/w/${wsId}/content`, 'owner')).json.items.find(i => i.data.caption === 'Second post for Yaba.'); assert.equal(it.status, 'failed'); assert.equal(it.platform_post_id, null);
});
await t('no script errors on any screen touched', async () => { assert.deepEqual(p.errors.filter(e => !/Not implemented|navigation/i.test(e)), []); });
p.w.close(); await g.close(); app.server.close(); console.log(fails ? `\n${fails} FAILED` : '\nall passed'); process.exit(fails ? 1 : 0);
