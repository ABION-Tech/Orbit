// Unit tests that need no database: credential sealing and the Facebook adapter against a fake Graph API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createBox, parseKey } from '../server/secretbox.mjs';
import { createFacebook, PublishError } from '../server/publishers/facebook.mjs';
import { fakeGraph } from './fakegraph.mjs';

let g, fb; const conn = { accountId: '1234567890', secret: 'good-token-1' };
before(async () => { g = await fakeGraph(); fb = createFacebook({ base: g.base, timeoutMs: 1500 }); });
after(() => g.close());
const kind = p => p.then(() => 'none', e => e instanceof PublishError ? e.kind : 'other:' + e.message);

test('secret box: round trip, unreadable without the key, bound to its row, tamper-proof, key rules', () => {
  const key = crypto.randomBytes(32).toString('base64'), box = createBox(key), a = '11111111-1111-1111-1111-111111111111:facebook';
  const sealed = box.seal('EAAB-secret-token', a);
  assert.ok(!sealed.includes('EAAB')); assert.equal(box.open(sealed, a), 'EAAB-secret-token');
  assert.notEqual(box.seal('EAAB-secret-token', a), sealed);                                      // fresh nonce each time
  assert.throws(() => box.open(sealed, 'other-workspace:facebook'), /cannot be opened/);          // copied to another row
  assert.throws(() => createBox(crypto.randomBytes(32).toString('base64')).open(sealed, a), /cannot be opened/);   // different key
  const t = sealed.split('.'); t[3] = Buffer.from('xxxxxxxx').toString('base64url'); assert.throws(() => box.open(t.join('.'), a), /cannot be opened/);
  assert.equal(createBox('').configured, false); assert.throws(() => createBox('').seal('x', 'y'), /not set up/);
  assert.equal(parseKey('short'), null); assert.equal(parseKey(crypto.randomBytes(32).toString('hex')).length, 32);
});

test('facebook compose: text posts only, joins caption, call to action and tags', () => {
  assert.deepEqual(fb.compose({ fmt: 'Text post', caption: ' Fresh bread ', cta: 'Order today', tags: '#lagos' }), { message: 'Fresh bread\n\nOrder today\n\n#lagos' });
  assert.deepEqual(fb.compose({ caption: 'No format set' }), { message: 'No format set' });
  for (const fmt of ['Image post', 'Carousel', 'Short video', 'Story']) assert.throws(() => fb.compose({ fmt, caption: 'x' }), e => e.kind === 'unsupported' && /text posts to Facebook only/.test(e.message));
  assert.throws(() => fb.compose({ caption: '  ' }), e => e.kind === 'unsupported');
});

test('facebook verify: accepts a working Page token; refuses a bad token and a mismatched Page; never echoes the token', async () => {
  g.mode = 'ok'; assert.deepEqual(await fb.verify(conn), { id: '1234567890', name: 'Acme Bakery' });
  assert.equal(g.reqs.at(-1).auth, 'Bearer good-token-1'); assert.ok(!g.reqs.at(-1).url.includes('good-token'));   // header, never the URL
  assert.equal(await kind(fb.verify({ ...conn, secret: 'bad-token-xxxxxxxxxxxx' })), 'auth');
  g.mode = 'wrong-page'; assert.equal(await kind(fb.verify(conn)), 'rejected');
  g.mode = 'auth'; await assert.rejects(fb.verify(conn), e => e.kind === 'auth' && !e.message.includes('good-token'));
});

test('facebook publish: only an answer with a post id counts as posted', async () => {
  g.mode = 'ok'; const r = await fb.publish(conn, { message: 'Hello Lagos' });
  assert.match(r.postId, /^1234567890_\d+$/); const q = g.reqs.at(-1); assert.equal(q.method, 'POST'); assert.equal(q.edge, 'feed'); assert.equal(q.form.message, 'Hello Lagos'); assert.equal(q.auth, 'Bearer good-token-1');
  g.mode = 'refuse'; await assert.rejects(fb.publish(conn, { message: 'x' }), e => e.kind === 'rejected' && /pages_manage_posts/.test(e.message));
  g.mode = 'auth'; assert.equal(await kind(fb.publish(conn, { message: 'x' })), 'auth');
  g.mode = 'error500'; assert.equal(await kind(fb.publish(conn, { message: 'x' })), 'unknown');      // may be live: never treated as a plain failure
  g.mode = 'noid'; assert.equal(await kind(fb.publish(conn, { message: 'x' })), 'unknown');          // 200 without an id is NOT posted and NOT safely failed
  g.mode = 'ok'; g.delayMs = 2500; assert.equal(await kind(fb.publish(conn, { message: 'x' })), 'unknown'); g.delayMs = 0;   // timeout
  assert.equal(await kind(createFacebook({ base: 'http://127.0.0.1:1', timeoutMs: 500 }).publish(conn, { message: 'x' })), 'unknown');   // connection refused
});

test('facebook exists: true for a real post of this Page, false for a missing post or another Page', async () => {
  g.mode = 'ok'; const { postId } = await fb.publish(conn, { message: 'real' });
  assert.equal(await fb.exists(conn, postId), true);
  assert.equal(await fb.exists(conn, '1234567890_424242'), false);
  assert.equal(await fb.exists(conn, '555555_1'), false);                                          // other Page: refused without asking
  g.mode = 'error500'; assert.equal(await kind(fb.exists(conn, '1234567890_1')), 'unknown');
});
