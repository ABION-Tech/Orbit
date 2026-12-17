import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
process.env.AI_PROVIDER = 'mock';
const { createApp, createLimiter, clientKey, MAX_BODY } = await import('../server.mjs');

let app, base, port; const logs = [];
before(async () => { app = createApp({ log: m => logs.push(m) }); await new Promise(r => app.server.listen(0, '127.0.0.1', r)); port = app.server.address().port; base = `http://127.0.0.1:${port}`; });
after(() => app.server.close());
const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof b === 'string' ? b : JSON.stringify(b) });
const biz = { product: 'Handmade shea butter', platforms: ['instagram', 'linkedin'] };

test('serves dashboard and AI status', async () => {
  assert.equal((await fetch(base + '/')).status, 200);
  const s = await (await fetch(base + '/api/ai/status')).json(); assert.equal(s.ok, true); assert.equal(s.provider, 'mock');
});

test('every response carries a request id that appears in the log', async () => {
  const r = await post('/api/ai/week-plan', biz); const id = r.headers.get('x-request-id');
  assert.match(id, /^[0-9a-f]{8}$/); assert.ok(logs.some(l => l.includes(`[${id}]`)));
});

test('week plan returns posts', async () => {
  const j = await (await post('/api/ai/week-plan', biz)).json(); assert.equal(j.posts.length, 7);
});

test('validation errors: no platform, no product, bad JSON, unknown route', async () => {
  assert.equal((await post('/api/ai/week-plan', { product: 'x', platforms: [] })).status, 400);
  assert.equal((await post('/api/ai/week-plan', { platforms: ['instagram'] })).status, 400);
  assert.equal((await post('/api/ai/week-plan', '{nope')).status, 400);
  assert.equal((await post('/api/ai/nothing', {})).status, 404);
});

test('oversized body gets a real 413 reply (declared length)', async () => {
  const r = await post('/api/ai/week-plan', JSON.stringify({ product: 'x'.repeat(MAX_BODY + 10), platforms: ['instagram'] }));
  assert.equal(r.status, 413); assert.match((await r.json()).error, /too large/i);
});

test('oversized body gets a 413 reply even when streamed with no content-length', async () => {
  const status = await new Promise((ok, no) => {
    const req = http.request({ port, host: '127.0.0.1', method: 'POST', path: '/api/ai/week-plan', headers: { 'transfer-encoding': 'chunked', 'content-type': 'application/json' } }, res => { res.resume(); ok(res.statusCode); });
    req.on('error', no); req.write('{"product":"'); for (let i = 0; i < 5; i++) req.write('y'.repeat(50000)); req.end('"}');
  });
  assert.equal(status, 413);
});

test('QA: deterministic checks override the model, and mock QA can both approve and revise', async () => {
  const qa = await (await post('/api/ai/qa', { product: 'Soap', posts: [
    { platform: 'instagram', caption: 'Fresh handmade soap for sensitive skin, made in small batches.', cta: 'Message us to order.' },
    { platform: 'instagram', caption: 'Guaranteed to cure acne. Visit https://x.com [ADD: price]', cta: 'Buy' },
    { platform: 'facebook', caption: 'Hi', cta: '' }] })).json();
  const [a, b, c] = qa.results;
  assert.equal(a.verdict, 'approve');
  assert.equal(b.verdict, 'revise'); for (const w of ['claim', 'Placeholder', 'Instagram']) assert.ok(b.issues.some(i => i.includes(w)), w);
  assert.equal(c.verdict, 'revise');
});

test('rate limit returns 429 after 20 requests', async () => {
  const a2 = createApp({ log() {} }); await new Promise(r => a2.server.listen(0, '127.0.0.1', r)); const b2 = `http://127.0.0.1:${a2.server.address().port}`;
  let last; for (let i = 0; i < 21; i++) last = await fetch(b2 + '/api/ai/qa', { method: 'POST', body: '{}' });
  assert.equal(last.status, 429); assert.equal(last.headers.get('retry-after'), '60'); a2.server.close();
});

test('rate-limit table stays bounded over 10,000 distinct clients', () => {
  const l = createLimiter({ maxTracked: 500 });
  for (let i = 0; i < 10000; i++) l.limited('ip' + i, 1000 + i);
  assert.ok(l.size() <= 500, 'size ' + l.size());
});

test('prune removes expired entries', () => {
  const l = createLimiter({ windowMs: 1000 }); l.limited('a', 0); l.limited('b', 0); l.prune(5000); assert.equal(l.size(), 0);
});

test('X-Forwarded-For is ignored unless a proxy is trusted, and the Nth from the right is used when it is', () => {
  const req = { headers: { 'x-forwarded-for': '6.6.6.6, 9.9.9.9' }, socket: { remoteAddress: '10.0.0.1' } };
  assert.equal(clientKey(req, 0), '10.0.0.1');
  assert.equal(clientKey(req, 1), '9.9.9.9');
  assert.equal(clientKey({ headers: {}, socket: { remoteAddress: '10.0.0.1' } }, 1), '10.0.0.1');
});

test('integrations: no channel is ever reported connected without a verified adapter', async () => {
  const j = await (await fetch(base + '/api/integrations')).json();
  assert.ok(j.channels.length >= 11); assert.ok(j.channels.every(c => c.connected === false));
});

test('health: public, reports config without secrets, deep ping is skipped without a database', async () => {
  const j = await (await fetch(base + '/api/health?deep=1')).json();
  assert.equal(j.ok, true); assert.equal(j.db, 'not_configured'); assert.equal(j.auth, 'not_configured'); assert.match(j.version, /^\d+\.\d+\.\d+$/);
  assert.ok(!/postgres|secret|key/i.test(JSON.stringify(j)));
});

test('workspace API answers 503 when no database is configured', async () => {
  const r = await fetch(base + '/api/workspaces', { headers: { authorization: 'Bearer x.y.z' } }); assert.equal(r.status, 503);
});

test('Vercel entry point handles a request with the same server code', async () => {
  const { default: handler } = await import('../api/index.mjs');
  const s = http.createServer(handler); await new Promise(r => s.listen(0, '127.0.0.1', r));
  const r = await fetch(`http://127.0.0.1:${s.address().port}/api/integrations`); assert.equal(r.status, 200); s.close();
});
