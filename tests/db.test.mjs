// Needs a throwaway Postgres: TEST_DATABASE_URL=postgres:///orbit_test?host=/var/run/postgresql npm test
// The database name must contain "test": the test wipes the public schema.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
const URL_ = process.env.TEST_DATABASE_URL, skip = !URL_ && 'TEST_DATABASE_URL not set';
const SECRET = 'test-secret-test-secret-test-secret', ids = { a: crypto.randomUUID(), b: crypto.randomUUID(), c: crypto.randomUUID() };
let app, base, ws = {}, mod;
const pools = new Set();
const openDb = async () => { const { createDb } = await import('../server/db.mjs'); const db = await createDb(URL_); pools.add(db); return db; };
const closeDb = async db => { pools.delete(db); await db.close(); };
const tok = (u, over = {}) => mod.signJwt({ sub: u, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600, ...over }, SECRET);
const call = (method, path, user, body, token) => fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(user || token ? { authorization: 'Bearer ' + (token || tok(user)) } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async r => ({ status: r.status, json: await r.json().catch(() => ({})) }));

before(async () => {
  if (skip) return;
  assert.match(new URL(URL_).pathname + URL_, /test/);
  const { default: pg } = await import('pg'); const c = new pg.Client({ connectionString: URL_ }); await c.connect(); await c.query('drop schema public cascade; create schema public; drop schema if exists auth cascade'); await c.end();
  const { migrate } = await import('../server/migrate.mjs'); const ran = await migrate(URL_, { local: true }); assert.deepEqual(ran, ['001_foundation.sql', '002_ai_tasks.sql', '003_qa_gate.sql', '004_team_invites.sql', '005_business_profile.sql', '006_profile_verify.sql', '007_growth_plan.sql', '008_workspace_state.sql', '009_publishing.sql', '010_workspace_ai_config.sql', '011_nexus_optional_linking.sql']);
  mod = await import('../server/auth.mjs'); const { createApp } = await import('../server.mjs');
  app = createApp({ log() {}, databaseUrl: URL_, verifyAccessToken: token => mod.verifyJwt(token, SECRET) }); await new Promise(r => app.server.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + app.server.address().port;
});
after(async () => { for (const db of pools) await db.close().catch(() => {}); if (app) { app.server.closeAllConnections?.(); await new Promise(resolve => app.server.close(resolve)); } });

test('migrations are idempotent', { skip }, async () => { const { migrate } = await import('../server/migrate.mjs'); assert.deepEqual(await migrate(URL_, { local: true }), []); });

test('sign-in: no token, bad token, expired, wrong role, alg none are all refused', { skip }, async () => {
  assert.equal((await call('GET', '/api/workspaces')).status, 401);
  assert.equal((await call('GET', '/api/workspaces', null, undefined, 'a.b.c')).status, 401);
  assert.equal((await call('GET', '/api/workspaces', null, undefined, tok(ids.a, { exp: 1 }))).status, 401);
  assert.equal((await call('GET', '/api/workspaces', null, undefined, tok(ids.a, { role: 'anon' }))).status, 401);
  assert.equal((await call('GET', '/api/workspaces', null, undefined, mod.signJwt({ sub: ids.a, role: 'authenticated', exp: 9999999999 }, 'wrong-secret'))).status, 401);
  const none = Buffer.from('{"alg":"none"}').toString('base64url') + '.' + Buffer.from(JSON.stringify({ sub: ids.a, role: 'authenticated', exp: 9999999999 })).toString('base64url') + '.';
  assert.equal((await call('GET', '/api/workspaces', null, undefined, none)).status, 401);
});

test('create workspaces: creator becomes owner and sees only their own', { skip }, async () => {
  const a = await call('POST', '/api/workspaces', ids.a, { name: 'Acme' }); assert.equal(a.status, 201); ws.a = a.json.id;
  const b = await call('POST', '/api/workspaces', ids.b, { name: 'Beta' }); ws.b = b.json.id;
  assert.deepEqual((await call('GET', '/api/workspaces', ids.a)).json.workspaces.map(w => w.name), ['Acme']);
  assert.deepEqual((await call('GET', '/api/workspaces', ids.b)).json.workspaces.map(w => w.name), ['Beta']);
  assert.equal((await call('POST', '/api/workspaces', ids.a, { name: '  ' })).status, 400);
});

test('Nexus identity links enforce one active Orbit identity per Nexus identity', { skip }, async () => {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: URL_ });
  await client.connect();
  const intent1 = crypto.randomUUID(), intent2 = crypto.randomUUID(), intent3 = crypto.randomUUID();
  const addIntent = (id, user) => client.query(
    "insert into nexus_link_intents(id, workspace_id, created_by, return_url, request_hash, expires_at) values ($1,$2,$3,'https://orbit.example/#settings','hash-' || $1::text,now() + interval '10 minutes')",
    [id, ws.a, user]
  );
  await addIntent(intent1, ids.a);
  await client.query(
    "insert into nexus_user_links(link_intent_id, orbit_user_id, nexus_user_ref, approval_id) values ($1,$2,'nexus-ref-a','approval-a')",
    [intent1, ids.a]
  );
  await addIntent(intent2, ids.a);
  await assert.rejects(
    client.query("insert into nexus_user_links(link_intent_id, orbit_user_id, nexus_user_ref, approval_id) values ($1,$2,'nexus-ref-b','approval-b')", [intent2, ids.a]),
    e => e.code === '23505'
  );
  await addIntent(intent3, ids.b);
  await assert.rejects(
    client.query("insert into nexus_user_links(link_intent_id, orbit_user_id, nexus_user_ref, approval_id) values ($1,$2,'nexus-ref-a','approval-c')", [intent3, ids.b]),
    e => e.code === '23505'
  );
  await client.end();
});

test('isolation: user B cannot read or write workspace A knowledge or content (404, not 403)', { skip }, async () => {
  assert.equal((await call('POST', `/api/w/${ws.a}/knowledge`, ids.a, { kind: 'business', body: 'We sell shea butter', source: 'client said' })).status, 201);
  assert.equal((await call('POST', `/api/w/${ws.a}/content`, ids.a, { platform: 'instagram', data: { caption: 'Hello' } })).status, 201);
  for (const [m, p, b] of [['GET', 'knowledge'], ['GET', 'content'], ['POST', 'knowledge', { kind: 'business', body: 'x' }], ['POST', 'content', { platform: 'instagram', data: { caption: 'x' } }]]) assert.equal((await call(m, `/api/w/${ws.a}/${p}`, ids.b, b)).status, 404, m + p);
  assert.equal((await call('GET', `/api/w/${ws.b}/knowledge`, ids.b)).json.records.length, 0);
});

test('roles: viewer reads only, editor cannot approve, admin can; people cannot self-verify knowledge', { skip }, async () => {
  const { default: pg } = await import('pg'); const c = new pg.Client({ connectionString: URL_ }); await c.connect();
  await c.query('insert into members values ($1,$2,$3),($1,$4,$5)', [ws.a, ids.c, 'viewer', crypto.randomUUID(), 'viewer']);
  const ed = crypto.randomUUID(), ad = crypto.randomUUID(); await c.query('insert into members values ($1,$2,$3),($1,$4,$5)', [ws.a, ed, 'editor', ad, 'admin']); await c.end();
  assert.equal((await call('GET', `/api/w/${ws.a}/content`, ids.c)).status, 200);
  assert.equal((await call('POST', `/api/w/${ws.a}/content`, ids.c, { platform: 'instagram', data: { caption: 'x' } })).status, 403);
  const k = await call('POST', `/api/w/${ws.a}/knowledge`, ed, { kind: 'claim', body: 'Voted best', verification: 'verified' }); assert.equal(k.status, 201);
  assert.equal((await call('GET', `/api/w/${ws.a}/knowledge`, ed)).json.records.find(r => r.id === k.json.id).verification, 'unverified');
  assert.equal((await call('PATCH', `/api/w/${ws.a}/knowledge/${k.json.id}`, ed, { verification: 'verified' })).status, 403);
  assert.equal((await call('PATCH', `/api/w/${ws.a}/knowledge/${k.json.id}`, ad, { verification: 'verified' })).status, 200);
  ws.ed = ed; ws.ad = ad;
});

test('content flow: draft > pending > approved needs owner/admin > scheduled; invalid moves and "posted" are refused', { skip }, async () => {
  const id = (await call('POST', `/api/w/${ws.a}/content`, ws.ed, { platform: 'linkedin', data: { caption: 'Launch day' } })).json.id, st = (u, to) => call('POST', `/api/w/${ws.a}/content/${id}/status`, u, { to, note: 'n' });
  assert.equal((await st(ws.ed, 'approved')).status, 409);              // cannot skip pending_approval
  assert.equal((await st(ws.ed, 'pending_approval')).status, 200);
  assert.equal((await st(ws.ed, 'approved')).status, 403);              // editor cannot approve (database rule)
  assert.equal((await st(ws.ad, 'approved')).status, 200);
  assert.equal((await st(ids.a, 'scheduled')).status, 200);
  assert.equal((await st(ids.a, 'posted')).status, 409);                // nobody can mark posted through the API
  assert.equal((await st(ids.a, 'publishing')).status, 409);
  const h = (await call('GET', `/api/w/${ws.a}/content/${id}`, ids.a)).json;
  assert.deepEqual(h.history.map(e => e.to_status), ['draft', 'pending_approval', 'approved', 'scheduled']); assert.equal(h.version, 4); assert.equal(h.platform_post_id, null);
});

test('database itself refuses posted without a platform id, and users cannot write platform_post_id', { skip }, async () => {
  const db = await openDb();
  const id = (await call('POST', `/api/w/${ws.a}/content`, ids.a, { platform: 'x', data: { caption: 'y' } })).json.id;
  await assert.rejects(db.asUser(ids.a, c => c.query("update content_items set status='posted' where id=$1", [id])), e => e.code === '23514' || e.code === '42501');
  await assert.rejects(db.asUser(ids.a, c => c.query("update content_items set platform_post_id='fake' where id=$1", [id])), e => e.code === '42501');
  await assert.rejects(db.asUser(ids.a, c => c.query("insert into content_items(workspace_id,platform,data,created_by,status) values ($1,'x','{}',$2,'posted')", [ws.a, ids.a])), e => e.code === '42501');
  await closeDb(db);
});

test('event trail is append-only and a user cannot move content to another workspace', { skip }, async () => {
  const db = await openDb();
  await assert.rejects(db.asUser(ids.a, c => c.query('delete from content_events')), e => e.code === '42501');
  await assert.rejects(db.asUser(ids.a, c => c.query("update content_events set note='x'")), e => e.code === '42501');
  const id = (await call('POST', `/api/w/${ws.a}/content`, ids.a, { platform: 'x', data: { caption: 'z' } })).json.id;
  await assert.rejects(db.asUser(ids.a, c => c.query('update content_items set workspace_id=$1 where id=$2', [ws.b, id])));
  await closeDb(db);
});

test('raw SQL as user B returns nothing from workspace A (row-level security, not just API checks)', { skip }, async () => {
  const db = await openDb();
  for (const t of ['workspaces', 'members', 'knowledge_records', 'content_items', 'content_events']) {
    const n = await db.asUser(ids.b, c => c.query(`select count(*)::int n from ${t} where ${t === 'workspaces' ? 'id' : 'workspace_id'} = $1`, [ws.a]).then(r => r.rows[0].n)); assert.equal(n, 0, t);
  }
  assert.equal(await db.asUser(ids.b, c => c.query("update content_items set data='{}' where workspace_id=$1", [ws.a]).then(r => r.rowCount)), 0);
  await closeDb(db);
});

test('database errors never leak SQL to the caller', { skip }, async () => {
  const r = await call('GET', '/api/w/not-a-uuid/knowledge', ids.a); assert.ok([400, 404].includes(r.status)); assert.ok(!/select|relation|syntax/i.test(JSON.stringify(r.json)));
});

test('me returns the real role; outsiders get 404', { skip }, async () => {
  assert.equal((await call('GET', `/api/w/${ws.a}/me`, ids.a)).json.role, 'owner');
  assert.equal((await call('GET', `/api/w/${ws.a}/me`, ws.ed)).json.role, 'editor');
  assert.equal((await call('GET', `/api/w/${ws.a}/me`, ids.b)).status, 404);
});

test('editing a post: wording only in draft; metrics allowed later; viewers, outsiders and posted refused', { skip }, async () => {
  const id = (await call('POST', `/api/w/${ws.a}/content`, ws.ed, { platform: 'instagram', data: { caption: 'v1', cta: 'Buy', tags: '#a' } })).json.id,
    patch = (u, data, platform) => call('PATCH', `/api/w/${ws.a}/content/${id}`, u, { data, platform }), st = (u, to) => call('POST', `/api/w/${ws.a}/content/${id}/status`, u, { to });
  assert.equal((await patch(ws.ed, { caption: 'v2', cta: 'Buy', tags: '#a' })).status, 200);       // draft: wording may change
  await st(ws.ed, 'pending_approval'); await st(ws.ad, 'approved');
  assert.equal((await patch(ws.ed, { caption: 'sneaky change', cta: 'Buy', tags: '#a' })).status, 409);   // approved wording is locked
  assert.equal((await patch(ws.ed, { caption: 'v2', cta: 'Buy', tags: '#a' }, 'linkedin')).status, 409);  // so is the platform
  assert.equal((await patch(ws.ed, { caption: 'v2', cta: 'Buy', tags: '#a', m: { likes: 3 }, manual: { by: 'x' } })).status, 200);   // metrics and notes are not wording
  assert.equal((await patch(ids.c, { caption: 'v2' })).status, 403);                                // viewer
  assert.equal((await patch(ids.b, { caption: 'v2' })).status, 404);                                // outsider
  assert.equal((await patch(ws.ed, { caption: '' })).status, 400);
  const g = (await call('GET', `/api/w/${ws.a}/content/${id}`, ids.a)).json; assert.equal(g.data.caption, 'v2'); assert.equal(g.data.m.likes, 3); assert.equal(g.status, 'approved');
  await st(ws.ad, 'archived'); assert.equal((await patch(ws.ed, { caption: 'v3' })).status, 409);
});

test('AI tasks: recorded start to finish, owner/editor only, capped per month, legacy open route closed', { skip }, async () => {
  process.env.AI_PROVIDER = 'mock'; const db = await openDb();
  const biz = { product: 'Ankara bags', platforms: ['instagram'], description: 'Handmade bags in Lagos' };
  const run = (u, name, b) => call('POST', `/api/w/${ws.a}/ai/${name}`, u, b);
  assert.equal((await call('POST', '/api/ai/week-plan', ids.a, biz)).status, 401);                 // the open route is closed when a database is configured
  const r = await run(ws.ed, 'week-plan', biz); assert.equal(r.status, 200); assert.equal(r.json.posts.length, 7); assert.equal(r.json.provider, 'mock'); assert.equal(r.json.tokens.estimated, true);
  assert.equal((await run(ids.c, 'week-plan', biz)).status, 403);                                  // viewer
  assert.equal((await run(ids.b, 'week-plan', biz)).status, 404);                                  // outsider
  assert.equal((await run(ws.ed, 'nothing', biz)).status, 404);
  assert.equal((await run(ws.ed, 'week-plan', { product: 'x', platforms: [] })).status, 400);       // fails validation: recorded as failed
  const q = await run(ids.a, 'qa', { posts: [{ platform: 'instagram', caption: 'A caption that is long enough to pass the mock check', cta: 'DM us' }] }); assert.equal(q.status, 200); assert.equal(q.json.results[0].verdict, 'approve');
  const u = (await call('GET', `/api/w/${ws.a}/ai/usage`, ids.a)).json;
  assert.equal(u.tasks_this_month, 3); assert.ok(u.used > 0); assert.equal(u.cap, 200000);
  assert.deepEqual(u.recent.map(t => t.status).sort(), ['done', 'done', 'failed']); assert.ok(u.recent.every(t => t.finished_at));
  assert.equal((await call('GET', `/api/w/${ws.a}/ai/usage`, ids.b)).status, 404);
  assert.equal((await call('POST', `/api/w/${ws.a}/ai/week-plan`, ws.ed, biz)).status, 200);
  // cap: set it to what has been used, the next task is refused and no row is created
  { const { default: pg } = await import('pg'); const x = new pg.Client({ connectionString: URL_ }); await x.connect(); await x.query('update workspaces set ai_monthly_token_cap = $1 where id = $2', [u.used, ws.a]); await x.end(); }
  assert.equal((await run(ws.ed, 'week-plan', biz)).status, 429);
  assert.equal((await call('GET', `/api/w/${ws.a}/ai/usage`, ids.a)).json.tasks_this_month, 4);
  // users cannot write task rows or forge results by SQL
  await assert.rejects(db.asUser(ws.ed, c => c.query("insert into ai_tasks(workspace_id, created_by, kind, status) values ($1, $2, 'qa', 'done')", [ws.a, ws.ed])), e => e.code === '42501');
  await assert.rejects(db.asUser(ws.ed, c => c.query('update ai_tasks set tokens_in = 0, tokens_out = 0')), e => e.code === '42501');
  await closeDb(db);
});

test('QA gate: when required, a post needs a passing check for its current wording before approval', { skip }, async () => {
  process.env.AI_PROVIDER = 'mock'; const db = await openDb();
  const W = (await call('POST', '/api/workspaces', ids.a, { name: 'Gate Co' })).json.id, mk = async data => (await call('POST', `/api/w/${W}/content`, ids.a, { platform: 'instagram', data })).json.id;
  const st = (id, to) => call('POST', `/api/w/${W}/content/${id}/status`, ids.a, { to }), qa = (cids) => call('POST', `/api/w/${W}/ai/qa`, ids.a, { product: 'bags', content_ids: cids });
  const good = await mk({ caption: 'Handmade Ankara bags from Lagos. Message us to order today.', cta: 'DM us' }), bad = await mk({ caption: 'Short', cta: '' });
  assert.equal((await st(good, 'pending_approval')).status, 200); await st(good, 'draft');          // gate is off by default
  assert.equal((await call('PATCH', `/api/w/${W}/settings`, ids.a, { require_qa: true })).json.require_qa, true); assert.equal((await call('GET', `/api/w/${W}/me`, ids.a)).json.require_qa, true);
  const r1 = await st(good, 'pending_approval'); assert.equal(r1.status, 409); assert.match(r1.json.error, /Run the AI check first/);   // never checked
  const q = await qa([good, bad]); assert.equal(q.status, 200); assert.equal(q.json.recorded, true); assert.deepEqual(q.json.results.map(r => r.verdict), ['approve', 'revise']);
  assert.equal((await st(bad, 'pending_approval')).status, 409);                                    // checked and failed
  assert.equal((await st(good, 'pending_approval')).status, 200);                                   // checked and passed
  await st(good, 'draft'); await call('PATCH', `/api/w/${W}/content/${good}`, ids.a, { data: { caption: 'Different wording that nobody checked, order now.', cta: 'DM us' } });
  assert.equal((await st(good, 'pending_approval')).status, 409);                                   // wording changed since the check
  await qa([good]); assert.equal((await st(good, 'pending_approval')).status, 200);
  assert.equal((await qa(['00000000-0000-4000-8000-000000000000'])).status, 404);                   // unknown post
  assert.equal((await qa([])).status, 400);
  // forging: members cannot write results or turn the rule off by SQL; editors cannot change the setting
  await assert.rejects(db.asUser(ids.a, c => c.query("insert into qa_results(workspace_id, content_id, task_id, content_hash, verdict, created_by) values ($1,$2,gen_random_uuid(),'x','approve',$3)", [W, bad, ids.a])), e => e.code === '42501');
  await assert.rejects(db.asUser(ids.a, c => c.query('update workspaces set ai_monthly_token_cap = 99999999 where id = $1', [W])), e => e.code === '42501');
  await assert.rejects(db.asUser(ids.a, c => c.query('select record_qa($1,$2,1,$3,9,$4)', [bad, '00000000-0000-4000-8000-000000000000', 'approve', '[]'])), e => e.code === 'ORB03');   // no such running task
  assert.equal((await call('PATCH', `/api/w/${ws.a}/settings`, ws.ed, { require_qa: false })).status, 403);
  assert.equal((await call('PATCH', `/api/w/${W}/settings`, ids.a, { require_qa: 'yes' })).status, 400);
  await closeDb(db);
});

test('Knowledge-aware drafting: only this workspace\'s verified facts reach the AI, and a figure outside them blocks the gate until an owner verifies it', { skip }, async () => {
  process.env.AI_PROVIDER = 'mock'; const { runAiTask } = await import('../server/ai-run.mjs'); const db = await openDb();
  const W = (await call('POST', '/api/workspaces', ids.a, { name: 'Facts Co' })).json.id, W2 = (await call('POST', '/api/workspaces', ids.b, { name: 'Other Co' })).json.id;
  const fact = async (w, who, body, verify) => { const rr = await call('POST', `/api/w/${w}/knowledge`, who, { kind: 'offer', body, source: 'test' }); assert.equal(rr.status, 201, 'fact saved: ' + body); const id = rr.json.id; if (verify) assert.equal((await call('PATCH', `/api/w/${w}/knowledge/${id}`, who, { verification: 'verified' })).status, 200); return id; };
  await fact(W, ids.a, 'Bags cost 15,000 naira', true); await fact(W, ids.a, 'We offer a 50% discount to everyone', false);
  await call('POST', `/api/w/${W}/knowledge`, ids.a, { kind: 'audience', body: 'Customers are mostly students', verification: 'assumption' });
  await fact(W2, ids.b, 'SECRET-OTHER-WORKSPACE-FACT', true);
  // 1) what the provider actually receives
  const seen = []; const spy = { name: 'spy', model: 's-1', async complete({ user }) { seen.push(user); return JSON.stringify(/TASK:QA/.test(user) ? { results: [{ index: 0, score: 9, verdict: 'approve', issues: [] }] } : { posts: [{ day: 1, platform: 'instagram', caption: 'Our bags are only ₦15,000 today, message us.', cta: 'DM us' }] }); } };
  const r = await runAiTask({ db, userId: ids.a, ws: W, name: 'week-plan', provider: spy, input: { product: 'Bags', platforms: ['instagram'], knowledge: [{ fact: 'FORGED-BY-THE-BROWSER', kind: 'other' }] } });
  assert.equal(r.knowledge_used, 1); assert.match(seen[0], /Bags cost 15,000 naira/);
  for (const leak of ['50% discount', 'mostly students', 'SECRET-OTHER-WORKSPACE-FACT', 'FORGED-BY-THE-BROWSER']) assert.ok(!seen[0].includes(leak), 'leaked: ' + leak);
  assert.deepEqual(r.posts[0].warnings, []);                                                   // ₦15,000 is in verified Knowledge
  // 2) an editor's own fact is saved but not verified, so it is not sent either
  const { default: pg } = await import('pg'); const pc = new pg.Client({ connectionString: URL_ }); await pc.connect(); const editor = crypto.randomUUID(); await pc.query('insert into members values ($1,$2,$3)', [W, editor, 'editor']); await pc.end();
  const eid = await fact(W, editor, 'Editor says delivery is free', false); assert.ok(eid, 'the editor could save a fact');
  assert.equal((await call('PATCH', `/api/w/${W}/knowledge/${eid}`, editor, { verification: 'verified' })).status, 403);   // an editor cannot verify, not even their own
  const recs = (await call('GET', `/api/w/${W}/knowledge`, ids.a)).json.records; assert.equal(recs.filter(x => x.verification === 'verified').length, 1); assert.ok(recs.some(x => x.body.includes('Editor says')));
  // 3) through the API with the mock provider: knowledge_used is reported; a saved post with a figure outside Knowledge is revised
  await call('PATCH', `/api/w/${W}/settings`, ids.a, { require_qa: true });
  const mk = async caption => (await call('POST', `/api/w/${W}/content`, ids.a, { platform: 'instagram', data: { caption, cta: 'DM us' } })).json.id;
  const st = (id, to) => call('POST', `/api/w/${W}/content/${id}/status`, ids.a, { to }), qa = id => call('POST', `/api/w/${W}/ai/qa`, ids.a, { product: 'bags', content_ids: [id] });
  const fine = await mk('Handmade bags at 15,000 naira, message us to order.'), risky = await mk('Handmade bags, now only ₦9,500. Message us to order.');
  const q1 = await qa(fine); assert.equal(q1.json.knowledge_used, 1); assert.equal(q1.json.results[0].verdict, 'approve'); assert.equal((await st(fine, 'pending_approval')).status, 200);
  const q2 = await qa(risky); assert.equal(q2.json.results[0].verdict, 'revise'); assert.deepEqual(q2.json.results[0].issues, ['Figure not in verified Knowledge: ₦9,500']);
  const blocked = await st(risky, 'pending_approval'); assert.equal(blocked.status, 409);       // the gate refuses it: the check failed
  // 4) the owner verifies the new price; the same wording now passes and can be sent
  await fact(W, ids.a, 'From this week a bag costs ₦9,500', true);
  const q3 = await qa(risky); assert.equal(q3.json.knowledge_used, 2); assert.equal(q3.json.results[0].verdict, 'approve');
  assert.equal((await st(risky, 'pending_approval')).status, 200);
  // 5) a plain-text QA (no saved post) also reads the server's Knowledge, never the browser's
  const plain = await call('POST', `/api/w/${W}/ai/qa`, ids.a, { product: 'bags', knowledge: [{ fact: 'Bags cost 777 naira' }], posts: [{ platform: 'instagram', caption: 'Bags for 777 naira, message us today.', cta: 'DM us' }] });
  assert.equal(plain.json.recorded, false); assert.equal(plain.json.results[0].verdict, 'revise');
  // 6) an outsider gets 404 before any Knowledge is read
  assert.equal((await call('POST', `/api/w/${W2}/ai/week-plan`, ids.a, { product: 'x', platforms: ['instagram'] })).status, 404);
  await closeDb(db);
});

// ---------- Team: invites and member management (migration 004)
const raw = async fn => { const { default: pg } = await import('pg'); const c = new pg.Client({ connectionString: URL_ }); await c.connect(); try { return await fn(c); } finally { await c.end(); } };
const as = (u, email) => tok(u, email ? { email } : {});
const T = {};
test('team: the creator is recorded with the email from their sign-in; any member can list the team, an outsider gets 404', { skip }, async () => {
  T.owner = crypto.randomUUID(); T.oEmail = 'owner@acme.test';
  const r = await call('POST', '/api/workspaces', null, { name: 'Team Co' }, as(T.owner, T.oEmail)); assert.equal(r.status, 201); T.ws = r.json.id;
  const l = await call('GET', `/api/w/${T.ws}/team`, null, undefined, as(T.owner, T.oEmail));
  assert.deepEqual(l.json.members.map(m => [m.role, m.email, m.you]), [['owner', T.oEmail, true]]);
  assert.equal((await call('GET', `/api/w/${T.ws}/team`, ids.b)).status, 404);
});

test('invite: token is shown once and stored only as a hash; the list never exposes it', { skip }, async () => {
  const r = await call('POST', `/api/w/${T.ws}/invites`, null, { email: ' New.Person@Acme.test ', role: 'editor' }, as(T.owner, T.oEmail));
  assert.equal(r.status, 201); assert.match(r.json.token, /^[0-9a-f]{64}$/); assert.equal(r.json.email, 'new.person@acme.test'); T.tok = r.json.token; T.inv = r.json.id;
  const l = await call('GET', `/api/w/${T.ws}/invites`, null, undefined, as(T.owner, T.oEmail));
  assert.equal(l.json.invites[0].state, 'pending'); assert.ok(!JSON.stringify(l.json).includes(T.tok)); assert.ok(!('token_hash' in l.json.invites[0]));
  const row = await raw(c => c.query('select token_hash from invites where id = $1', [T.inv]).then(x => x.rows[0]));
  assert.notEqual(row.token_hash, T.tok); assert.equal(row.token_hash, crypto.createHash('sha256').update(T.tok).digest('hex'));
  assert.equal((await call('POST', `/api/w/${T.ws}/invites`, null, { email: 'new.person@acme.test', role: 'viewer' }, as(T.owner, T.oEmail))).status, 409);      // already pending
  for (const bad of [{ email: 'nope', role: 'editor' }, { email: 'a@b.co', role: 'owner' }, { email: 'a@b.co', role: 'god' }]) assert.equal((await call('POST', `/api/w/${T.ws}/invites`, null, bad, as(T.owner, T.oEmail))).status, 400, JSON.stringify(bad));
});

test('accept: wrong account, no email, and a made-up token all fail the same way and add nobody', { skip }, async () => {
  const other = crypto.randomUUID(), N = 'This invite is not valid';
  for (const [u, e, t] of [[other, 'someone.else@acme.test', T.tok], [other, '', T.tok], [other, 'new.person@acme.test', 'f'.repeat(64)], [other, 'new.person@acme.test', '']]) {
    const r = await call('POST', '/api/invites/accept', null, { token: t }, as(u, e)); assert.ok(r.status === 400, `${e}/${t.slice(0, 4)} -> ${r.status}`); assert.match(r.json.error, new RegExp(N));
  }
  assert.equal((await call('POST', '/api/invites/accept', null, { token: T.tok })).status, 401);                    // not signed in
  assert.equal((await call('GET', `/api/w/${T.ws}/team`, null, undefined, as(T.owner, T.oEmail))).json.members.length, 1);
});

test('accept: the invited person joins with the invited role, the token works once, the invite shows accepted', { skip }, async () => {
  T.ed = crypto.randomUUID();
  const r = await call('POST', '/api/invites/accept', null, { token: T.tok }, as(T.ed, 'NEW.person@acme.test'));         // email case does not matter
  assert.equal(r.status, 200); assert.deepEqual(r.json, { workspace_id: T.ws, role: 'editor' });
  assert.equal((await call('GET', `/api/w/${T.ws}/me`, T.ed)).json.role, 'editor');
  assert.equal((await call('POST', `/api/w/${T.ws}/content`, T.ed, { platform: 'instagram', data: { caption: 'hi' } })).status, 201);
  assert.equal((await call('POST', '/api/invites/accept', null, { token: T.tok }, as(crypto.randomUUID(), 'new.person@acme.test'))).status, 400);   // used
  assert.equal((await call('GET', `/api/w/${T.ws}/invites`, null, undefined, as(T.owner, T.oEmail))).json.invites.find(i => i.id === T.inv).state, 'accepted');
  const t = await call('GET', `/api/w/${T.ws}/team`, T.ed); assert.deepEqual(t.json.members.map(m => m.role).sort(), ['editor', 'owner']);
  assert.equal((await call('POST', `/api/w/${T.ws}/invites`, null, { email: 'new.person@acme.test', role: 'viewer' }, as(T.owner, T.oEmail))).status, 409);   // already a member
});

test('invite rules: editors and viewers cannot invite or see invites; admins invite editors and viewers only; revoke works once', { skip }, async () => {
  assert.equal((await call('POST', `/api/w/${T.ws}/invites`, T.ed, { email: 'x@acme.test', role: 'viewer' })).status, 403);
  assert.equal((await call('GET', `/api/w/${T.ws}/invites`, T.ed)).status, 403);
  const a = await call('POST', `/api/w/${T.ws}/invites`, null, { email: 'adm@acme.test', role: 'admin' }, as(T.owner, T.oEmail)); assert.equal(a.status, 201);
  T.ad = crypto.randomUUID(); assert.equal((await call('POST', '/api/invites/accept', null, { token: a.json.token }, as(T.ad, 'adm@acme.test'))).status, 200);
  assert.equal((await call('POST', `/api/w/${T.ws}/invites`, T.ad, { email: 'a2@acme.test', role: 'admin' })).status, 403);   // only the owner invites admins
  const v = await call('POST', `/api/w/${T.ws}/invites`, T.ad, { email: 'view@acme.test', role: 'viewer' }); assert.equal(v.status, 201);
  const ao = await call('POST', `/api/w/${T.ws}/invites`, null, { email: 'adm2@acme.test', role: 'admin' }, as(T.owner, T.oEmail));
  assert.equal((await call('POST', `/api/w/${T.ws}/invites/${ao.json.id}/revoke`, T.ad)).status, 404);                       // an admin cannot revoke an admin invite
  assert.equal((await call('POST', `/api/w/${T.ws}/invites/${v.json.id}/revoke`, T.ad)).status, 200);
  assert.equal((await call('POST', `/api/w/${T.ws}/invites/${v.json.id}/revoke`, T.ad)).status, 404);                        // already revoked
  assert.equal((await call('POST', '/api/invites/accept', null, { token: v.json.token }, as(crypto.randomUUID(), 'view@acme.test'))).status, 400);   // a revoked token is dead
  assert.equal((await call('POST', `/api/w/${T.ws}/invites/${T.inv}/revoke`, null, undefined, as(T.owner, T.oEmail))).status, 404);   // accepted ones cannot be revoked
  assert.equal((await call('POST', `/api/w/${T.ws}/invites/${ao.json.id}/revoke`, null, undefined, as(T.owner, T.oEmail))).status, 200);
});

test('an expired invite cannot be accepted, and a workspace holds at most 20 pending invites', { skip }, async () => {
  const e = await call('POST', `/api/w/${T.ws}/invites`, null, { email: 'late@acme.test', role: 'viewer' }, as(T.owner, T.oEmail));
  await raw(c => c.query("update invites set expires_at = now() - interval '1 minute' where id = $1", [e.json.id]));
  assert.equal((await call('POST', '/api/invites/accept', null, { token: e.json.token }, as(crypto.randomUUID(), 'late@acme.test'))).status, 400);
  assert.equal((await call('GET', `/api/w/${T.ws}/invites`, null, undefined, as(T.owner, T.oEmail))).json.invites.find(i => i.id === e.json.id).state, 'expired');
  const pending = (await call('GET', `/api/w/${T.ws}/invites`, null, undefined, as(T.owner, T.oEmail))).json.invites.filter(i => i.state === 'pending').length;
  let last; for (let i = 0; i < 21 - pending; i++) last = await call('POST', `/api/w/${T.ws}/invites`, null, { email: `bulk${i}@acme.test`, role: 'viewer' }, as(T.owner, T.oEmail));
  assert.equal(last.status, 409); assert.match(last.json.error, /Too many pending/);
  await raw(c => c.query("update invites set revoked_at = now() where workspace_id = $1 and accepted_at is null", [T.ws]));
});

test('members: only the owner changes roles or removes people; the owner is fixed; anyone else may leave', { skip }, async () => {
  const P = (u, role, e) => call('PATCH', `/api/w/${T.ws}/team/${u}`, e ? null : u === 'owner' ? T.owner : u, { role }, e);
  assert.equal((await call('PATCH', `/api/w/${T.ws}/team/${T.ed}`, T.ad, { role: 'viewer' })).status, 403);                     // an admin cannot change roles
  assert.equal((await call('PATCH', `/api/w/${T.ws}/team/${T.ed}`, T.ed, { role: 'admin' })).status, 403);                      // nobody promotes themselves
  const O = as(T.owner, T.oEmail);
  assert.equal((await call('PATCH', `/api/w/${T.ws}/team/${T.ed}`, null, { role: 'owner' }, O)).status, 400);                   // cannot hand out ownership
  assert.equal((await call('PATCH', `/api/w/${T.ws}/team/${T.owner}`, null, { role: 'admin' }, O)).status, 403);                // the owner cannot demote themselves
  assert.equal((await call('PATCH', `/api/w/${T.ws}/team/${T.ed}`, null, { role: 'viewer' }, O)).status, 200);
  assert.equal((await call('GET', `/api/w/${T.ws}/me`, T.ed)).json.role, 'viewer');
  assert.equal((await call('POST', `/api/w/${T.ws}/content`, T.ed, { platform: 'instagram', data: { caption: 'x' } })).status, 403);   // the new role applies at once
  assert.equal((await call('DELETE', `/api/w/${T.ws}/team/${T.owner}`, null, undefined, O)).status, 403);                       // the owner cannot be removed, not even by themselves
  assert.equal((await call('DELETE', `/api/w/${T.ws}/team/${T.ad}`, T.ed)).status, 403);                                         // a viewer cannot remove an admin
  assert.equal((await call('DELETE', `/api/w/${T.ws}/team/${T.ed}`, T.ed)).status, 200);                                         // leaving
  assert.equal((await call('GET', `/api/w/${T.ws}/me`, T.ed)).status, 404);
  assert.equal((await call('DELETE', `/api/w/${T.ws}/team/${T.ad}`, null, undefined, O)).status, 200);                           // the owner removes the admin
  assert.equal((await call('GET', `/api/w/${T.ws}/knowledge`, T.ad)).status, 404);
  assert.equal((await call('DELETE', `/api/w/${T.ws}/team/${crypto.randomUUID()}`, null, undefined, O)).status, 404);
  const again = await call('POST', `/api/w/${T.ws}/invites`, null, { email: 'new.person@acme.test', role: 'viewer' }, O); assert.equal(again.status, 201);   // a removed person can be invited again
});

test('database itself: no second owner, no token_hash for members, no self-promotion, no forged members', { skip }, async () => {
  const db = await openDb();
  await assert.rejects(db.asUser(T.owner, c => c.query("insert into members(workspace_id,user_id,role) values ($1,$2,'owner')", [T.ws, crypto.randomUUID()]), T.oEmail), e => e.code === 'ORB06');
  await assert.rejects(db.asUser(T.owner, c => c.query("update members set role='admin' where user_id=$1", [T.owner]), T.oEmail), e => e.code === 'ORB06');
  await assert.rejects(db.asUser(T.owner, c => c.query('select token_hash from invites'), T.oEmail), e => e.code === '42501');
  await assert.rejects(db.asUser(T.owner, c => c.query("insert into invites(workspace_id,email,role,token_hash,invited_by) values ($1,'a@b.co','viewer','x',$2)", [T.ws, T.owner]), T.oEmail), e => e.code === '42501');   // invites exist only through create_invite
  const sneaky = crypto.randomUUID();
  await assert.rejects(db.asUser(sneaky, c => c.query("insert into members(workspace_id,user_id,role) values ($1,$2,'viewer')", [T.ws, sneaky])), e => e.code === '42501');   // a stranger cannot add themselves
  assert.equal(await db.asUser(sneaky, c => c.query('select count(*)::int n from invites').then(r => r.rows[0].n)), 0);
  await closeDb(db);
});

// ---------- Automatic invite email (Resend). The mailer is injected: no test ever calls the real service.
test('invite email: sent automatically with a working link; the token is not returned; a failed send falls back to the link; resend replaces the old invite', { skip }, async () => {
  const { createApp } = await import('../server.mjs'); const sent = []; let fail = false;
  const mail = { configured: true, appUrl: 'https://orbit.example', send: async m => { if (fail) throw new Error('down'); sent.push(m); } };
  const app2 = createApp({ log() {}, databaseUrl: URL_, verifyAccessToken: token => mod.verifyJwt(token, SECRET), mail }); await new Promise(r => app2.server.listen(0, '127.0.0.1', r)); const b2 = 'http://127.0.0.1:' + app2.server.address().port;
  const c2 = (m, p, t, body) => fetch(b2 + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t }, body: body && JSON.stringify(body) }).then(async r => ({ status: r.status, json: await r.json().catch(() => ({})) }));
  const O = as(T.owner, T.oEmail);
  try {
    const r = await c2('POST', `/api/w/${T.ws}/invites`, O, { email: 'mail1@acme.test', role: 'editor' });
    assert.equal(r.status, 201); assert.equal(r.json.email_sent, true); assert.ok(!('token' in r.json)); assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'mail1@acme.test'); const m = /https:\/\/orbit\.example\/#invite=([0-9a-f]{64})/.exec(sent[0].text); assert.ok(m, 'link in the email'); assert.match(sent[0].html, /#invite=/); assert.match(sent[0].subject, /Team Co/);
    const joiner = crypto.randomUUID(); assert.equal((await c2('POST', '/api/invites/accept', as(joiner, 'mail1@acme.test'), { token: m[1] })).status, 200);   // the emailed link really works
    fail = true; const f = await c2('POST', `/api/w/${T.ws}/invites`, O, { email: 'mail2@acme.test', role: 'viewer' });
    assert.equal(f.status, 201); assert.equal(f.json.email_sent, false); assert.equal(f.json.mail, 'failed'); assert.match(f.json.token, /^[0-9a-f]{64}$/);      // the invite exists and the link is handed back
    fail = false; const before = sent.length, rs = await c2('POST', `/api/w/${T.ws}/invites/${f.json.id}/resend`, O);
    assert.equal(rs.json.email_sent, true); assert.equal(sent.length, before + 1); assert.notEqual(rs.json.id, f.json.id);
    assert.equal((await c2('POST', '/api/invites/accept', as(crypto.randomUUID(), 'mail2@acme.test'), { token: f.json.token })).status, 400);       // the old link is dead
    const l = (await c2('GET', `/api/w/${T.ws}/invites`, O)).json.invites.filter(i => i.email === 'mail2@acme.test' && i.state === 'pending'); assert.equal(l.length, 1);
    assert.equal((await c2('POST', `/api/w/${T.ws}/invites/${rs.json.id}/resend`, as(T.ed, 'new.person@acme.test'))).status, 404);                    // not a member any more: no access
  } finally { app2.server.closeAllConnections?.(); app2.server.close(); }
});
test('mailer: Resend request shape, no key leaks into errors, and an unset or partial config is "not configured"', async () => {
  const { createMailer, inviteMessage } = await import('../server/mailer.mjs'); let seen;
  const f = async (u, o) => { seen = { u, o }; return { ok: true, status: 200 }; };
  const m = createMailer({ apiKey: 'rk_secret', from: 'ORBIT <i@x.test>', appUrl: 'https://orbit.example/', fetchImpl: f }); assert.equal(m.configured, true); assert.equal(m.appUrl, 'https://orbit.example');
  await m.send({ to: 'a@b.co', subject: 's', text: 't', html: 'h' }); assert.equal(seen.u, 'https://api.resend.com/emails'); assert.equal(seen.o.headers.authorization, 'Bearer rk_secret');
  assert.deepEqual(JSON.parse(seen.o.body), { from: 'ORBIT <i@x.test>', to: ['a@b.co'], subject: 's', text: 't', html: 'h' });
  const bad = createMailer({ apiKey: 'rk_secret', from: 'x', appUrl: 'https://o.example', fetchImpl: async () => ({ ok: false, status: 403 }) });
  await assert.rejects(bad.send({ to: 'a@b.co', subject: 's', text: 't', html: 'h' }), e => !/rk_secret/.test(e.message) && e.code === 'MAIL_FAIL');
  for (const cfg of [{}, { apiKey: 'k', from: 'f' }, { apiKey: 'k', appUrl: 'https://o.example' }, { apiKey: 'k', from: 'f', appUrl: 'javascript:alert(1)' }]) assert.equal(createMailer({ apiKey: '', from: '', appUrl: '', ...cfg }).configured, false);
  const msg = inviteMessage({ workspace: 'A <b>&Co', inviter: 'o@x.test', role: 'editor', url: 'https://o.example/#invite=ab' }); assert.ok(!msg.html.includes('<b>')); assert.match(msg.html, /&lt;b&gt;/);
});

// ---------- Business profile saved in the workspace (migration 005)
test('profile: starts empty, saves, versions, drops unknown fields and refuses stale saves', { skip }, async () => {
  const P = (u, body) => call('PUT', `/api/w/${ws.a}/profile`, u, body);
  assert.deepEqual((await call('GET', `/api/w/${ws.a}/profile`, ids.a)).json, { profile: null });
  const a = await P(ids.a, { data: { name: '  Ayb Fashion ', products: 'Ankara bags', channels: ['Instagram', 'Instagram', 'WhatsApp'], is_admin: true, extra: { x: 1 }, location: '' }, version: 0 });
  assert.equal(a.status, 200); assert.equal(a.json.version, 1); assert.deepEqual(a.json.data, { name: 'Ayb Fashion', products: 'Ankara bags', channels: ['Instagram', 'WhatsApp'] });   // trimmed, de-duplicated, unknown and empty fields gone
  const g = (await call('GET', `/api/w/${ws.a}/profile`, ids.a)).json.profile; assert.equal(g.version, 1); assert.equal(g.data.name, 'Ayb Fashion');
  assert.equal((await P(ids.a, { data: { name: 'Stale' }, version: 0 })).status, 409);                    // saved from an old copy (and a second "first save")
  const b = await P(ids.a, { data: { name: 'Ayb Fashion Ltd', products: 'Bags and shoes' }, version: 1 }); assert.equal(b.json.version, 2);
  assert.equal((await P(ids.a, { data: { name: 'X' }, version: 1 })).status, 409);
  assert.equal((await call('GET', `/api/w/${ws.a}/profile`, ids.a)).json.profile.data.name, 'Ayb Fashion Ltd');
});
test('profile: bad input is refused; editors and admins may save, viewers and outsiders may not; other workspaces stay separate', { skip }, async () => {
  const P = (u, body, w = ws.a) => call('PUT', `/api/w/${w}/profile`, u, body);
  for (const bad of [{ data: [] }, { data: 'x' }, { data: { name: 5 } }, { data: { name: 'x'.repeat(121) } }, { data: { channels: ['Telegram'] } }, { data: { channels: 'Instagram' } }, { data: { name: 'ok' }, version: -1 }, { data: { name: 'ok' }, version: 'two' }]) assert.equal((await P(ids.a, { version: 2, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await P(ids.c, { data: { name: 'Viewer edit' }, version: 2 })).status, 403);                       // viewer
  assert.equal((await call('GET', `/api/w/${ws.a}/profile`, ids.c)).json.profile.version, 2);                    // but a viewer can read
  assert.equal((await P(ids.b, { data: { name: 'Outsider' }, version: 2 })).status, 404);
  assert.equal((await call('GET', `/api/w/${ws.a}/profile`, ids.b)).status, 404);
  assert.equal((await P(ws.ed, { data: { name: 'Editor edit' }, version: 2 })).json.version, 3);
  assert.equal((await P(ws.ad, { data: { name: 'Admin edit' }, version: 3 })).json.version, 4);
  assert.deepEqual((await call('GET', `/api/w/${ws.b}/profile`, ids.b)).json, { profile: null });                // Beta has its own, empty profile
});
test('profile: the database itself refuses a viewer, a forged author and a version rewind', { skip }, async () => {
  const db = await openDb();
  assert.equal(await db.asUser(ids.c, c => c.query("update business_profiles set data = '{}' where workspace_id = $1", [ws.a]).then(r => r.rowCount)), 0);   // row-level security hides it from a viewer
  assert.equal(await db.asUser(ids.b, c => c.query('select count(*)::int n from business_profiles where workspace_id = $1', [ws.a]).then(r => r.rows[0].n)), 0);
  await assert.rejects(db.asUser(ids.a, c => c.query('update business_profiles set updated_by = $1 where workspace_id = $2', [ids.b, ws.a])), e => e.code === '42501');
  await assert.rejects(db.asUser(ids.b, c => c.query("insert into business_profiles(workspace_id, data, updated_by) values ($1, '{}', $2)", [ws.a, ids.b])), e => e.code === '42501');
  await assert.rejects(db.asUser(ids.a, c => c.query("update business_profiles set workspace_id = $1 where workspace_id = $2", [ws.b, ws.a])), e => e.code === '42501');
  await closeDb(db);
});

test('profile verify: owner/admin only, current version only, an edit cancels it', { skip }, async () => {
  const url = `/api/w/${ws.a}/profile`, get = async () => (await call('GET', url, ids.a)).json.profile;
  const { version, data } = await get();
  assert.equal((await get()).verified, false);
  assert.equal((await call('PATCH', url, ids.c, { verified: true, version })).status, 403);
  assert.equal((await call('PATCH', url, ids.a, { verified: true, version: version - 1 })).status, 409);
  assert.equal((await call('PATCH', url, ids.a, { verified: true, version })).status, 200);
  assert.equal((await get()).verified, true);
  await call('PUT', url, ids.a, { version, data: { ...data, name: 'Changed' } });
  assert.equal((await get()).verified, false);
});

test('profile reaches the AI only while verified', { skip }, async () => {
  const { loadFacts } = await import('../server/ai-run.mjs'); const db = await openDb();
  const url = `/api/w/${ws.a}/profile`, sent = async () => (await loadFacts({ db, userId: ids.a, ws: ws.a })).filter(f => f.source === 'Business profile').map(f => f.fact);
  const { version } = (await call('GET', url, ids.a)).json.profile;
  assert.deepEqual(await sent(), []);
  await call('PATCH', url, ids.a, { verified: true, version });
  assert.ok((await sent()).includes('Business name: Changed'));
  await call('PATCH', url, ids.a, { verified: false, version });
  assert.deepEqual(await sent(), []);
  await closeDb(db);
});

test('growth plan: needs a verified profile, is saved as draft, only owner/admin approve', { skip }, async () => {
  const { createDb } = await import('../server/db.mjs'); const { runAiTask } = await import('../server/ai-run.mjs'); const { mock } = await import('../ai/providers/mock.mjs');
  const db = await openDb(), run = u => runAiTask({ db, userId: u, ws: ws.a, name: 'growth-plan', input: {}, provider: mock() });
  const { default: pg } = await import('pg'); const su = new pg.Client({ connectionString: URL_ }); await su.connect(); await su.query('update workspaces set ai_monthly_token_cap = 10000000'); await su.query("insert into members(workspace_id, user_id, email, role) values ($1, $2, 'v@x.test', 'viewer') on conflict (workspace_id, user_id) do update set role = 'viewer'", [ws.a, ids.c]); await su.end();
  const url = `/api/w/${ws.a}/plan`, get = async () => (await call('GET', url, ids.c)).json.plan;
  await assert.rejects(run(ids.a), /Verify the Business profile/);
  const { version } = (await call('GET', `/api/w/${ws.a}/profile`, ids.a)).json.profile;
  await call('PATCH', `/api/w/${ws.a}/profile`, ids.a, { verified: true, version });
  await assert.rejects(run(ids.c));
  await run(ids.a);
  assert.equal((await get()).status, 'draft');
  assert.equal((await call('PATCH', url, ids.c, { version: 1 })).status, 403);
  assert.equal((await call('PATCH', url, ids.a, { version: 9 })).status, 409);
  assert.equal((await call('PATCH', url, ids.a, { version: 1 })).status, 200);
  assert.equal((await get()).status, 'approved');
  assert.equal((await call('GET', url, ids.b)).status, 404);
  await closeDb(db);
});

test('workspace state: shared, versioned, role-checked, isolated', { skip }, async () => {
  const url = `/api/w/${ws.a}/state`;                                 // ids.c is a viewer by now
  assert.equal((await call('PUT', url + '/log', ids.a, { data: [1], version: 0 })).status, 200);
  assert.equal((await call('PUT', url + '/log', ids.a, { data: [2], version: 0 })).status, 409);
  assert.equal((await call('PUT', url + '/log', ids.a, { data: [2], version: 1 })).json.version, 2);
  assert.deepEqual((await call('GET', url, ids.c)).json.state.log.data, [2]);
  assert.equal((await call('PUT', url + '/log', ids.c, { data: [], version: 2 })).status, 403);
  assert.equal((await call('PUT', url + '/secrets', ids.a, { data: 1, version: 0 })).status, 400);
  assert.equal((await call('GET', url, ids.b)).status, 404);
});

// ---------- publishing (migration 009): a real app + real Postgres + a fake Facebook Graph API ----------
test('publishing: connect, publish, refusals, unknown outcomes, resolve, and what the database itself refuses', { skip }, async () => {
  const { fakeGraph } = await import('./fakegraph.mjs'); const { createFacebook } = await import('../server/publishing.mjs').then(() => import('../server/publishers/facebook.mjs'));
  const { createPublishing } = await import('../server/publishing.mjs'); const { createBox } = await import('../server/secretbox.mjs'); const { createDb } = await import('../server/db.mjs'); const { createApp } = await import('../server.mjs');
  const { default: pg } = await import('pg');
  const g = await fakeGraph(), key = crypto.randomBytes(32).toString('base64');
  const mk = async (box) => { const a = createApp({ log() {}, databaseUrl: URL_, verifyAccessToken: token => mod.verifyJwt(token, SECRET), publishing: createPublishing({ box, adapters: { facebook: createFacebook({ base: g.base, timeoutMs: 1500 }) } }) }); await new Promise(r => a.server.listen(0, '127.0.0.1', r)); return a; };
  const app2 = await mk(createBox(key)), app3 = await mk(createBox('')), b2 = 'http://127.0.0.1:' + app2.server.address().port, b3 = 'http://127.0.0.1:' + app3.server.address().port;
  const on = (b) => (method, path, user, body) => fetch(b + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok(user) }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async r => ({ status: r.status, json: await r.json().catch(() => ({})) }));
  const api = on(b2), nokey = on(b3);
  const own = crypto.randomUUID(), adm = crypto.randomUUID(), edt = crypto.randomUUID(), vwr = crypto.randomUUID(), out = crypto.randomUUID();
  const W = (await api('POST', '/api/workspaces', own, { name: 'Bakery' })).json.id, su = new pg.Client({ connectionString: URL_ }); await su.connect();
  await su.query("insert into members(workspace_id, user_id, email, role) values ($1,$2,'a@x.test','admin'),($1,$3,'e@x.test','editor'),($1,$4,'v@x.test','viewer')", [W, adm, edt, vwr]);
  const db = await openDb(), conn = { account_id: '1234567890', token: 'good-token-1111111111' };
  const status = async id => (await su.query('select status, platform_post_id from content_items where id = $1', [id])).rows[0];
  const approved = async (platform = 'facebook', data = { caption: 'Fresh bread today', fmt: 'Text post' }) => {
    const id = (await api('POST', `/api/w/${W}/content`, edt, { platform, data })).json.id;
    assert.equal((await api('POST', `/api/w/${W}/content/${id}/status`, edt, { to: 'pending_approval' })).status, 200);
    assert.equal((await api('POST', `/api/w/${W}/content/${id}/status`, adm, { to: 'approved' })).status, 200); return id;
  };
  try {
    // --- nothing is connected yet
    let ch = (await api('GET', `/api/w/${W}/channels`, vwr)).json; assert.equal(ch.storage, true); assert.deepEqual(ch.channels.map(c => [c.id, c.connected]), [['facebook', false]]);
    const early = await approved(); assert.equal((await api('POST', `/api/w/${W}/content/${early}/publish`, own)).status, 409);       // not connected
    assert.equal((await status(early)).status, 'approved');

    // --- connecting: who may, what is checked, what is stored
    assert.equal((await api('PUT', `/api/w/${W}/channels/facebook`, edt, conn)).status, 403); assert.equal((await api('PUT', `/api/w/${W}/channels/facebook`, vwr, conn)).status, 403);
    assert.equal((await api('PUT', `/api/w/${W}/channels/facebook`, out, conn)).status, 404);                                         // outsider cannot tell the workspace exists
    assert.equal((await api('PUT', `/api/w/${W}/channels/facebook`, own, { account_id: 'abc', token: 'good-token-1111111111' })).status, 400);
    assert.equal((await api('PUT', `/api/w/${W}/channels/facebook`, own, { account_id: '1234567890', token: 'short' })).status, 400);
    assert.equal((await nokey('PUT', `/api/w/${W}/channels/facebook`, own, conn)).status, 503);                                       // no CHANNEL_SECRET_KEY: refuses before calling Facebook
    const bad = await api('PUT', `/api/w/${W}/channels/facebook`, own, { account_id: '1234567890', token: 'bad-token-xxxxxxxxxxxxxxx' }); assert.equal(bad.status, 400); assert.ok(!JSON.stringify(bad.json).includes('bad-token'));
    assert.equal((await su.query('select count(*) from channel_connections')).rows[0].count, '0');                                   // a refused credential stores nothing
    const okc = await api('PUT', `/api/w/${W}/channels/facebook`, own, conn); assert.equal(okc.status, 200); assert.equal(okc.json.account_name, 'Acme Bakery');
    const row = (await su.query('select * from channel_connections')).rows[0]; assert.ok(!row.secret_enc.includes('good-token')); assert.match(row.secret_enc, /^v1\./);   // stored sealed, not readable
    ch = (await api('GET', `/api/w/${W}/channels`, vwr)).json.channels[0]; assert.equal(ch.connected, true); assert.equal(ch.account_name, 'Acme Bakery'); assert.ok(!JSON.stringify(ch).includes('good-token') && !('secret_enc' in ch));
    assert.equal((await api('GET', `/api/w/${W}/channels`, out)).status, 404);

    // --- the database itself: a signed-in user can never read the credential or write publisher fields
    await assert.rejects(db.asUser(own, c => c.query('select secret_enc from channel_connections')), e => e.code === '42501');
    await assert.rejects(db.asUser(own, c => c.query('select * from channel_connections')), e => e.code === '42501');
    await assert.rejects(db.asUser(own, c => c.query("update channel_connections set account_id = '1'")), e => e.code === '42501');
    await assert.rejects(db.asUser(own, c => c.query("delete from channel_connections")), e => e.code === '42501');
    await assert.rejects(db.asUser(own, c => c.query("insert into channel_connections(workspace_id, platform, account_id, secret_enc, connected_by) values ($1,'x','1','s',$2)", [W, own])), e => e.code === '42501');
    const a1 = await approved();
    for (const to of ['publishing', 'failed']) await assert.rejects(db.asUser(own, c => c.query('update content_items set status = $1 where id = $2', [to, a1])), e => e.code === '42501', 'owner cannot set ' + to);
    await assert.rejects(db.asUser(own, c => c.query("update content_items set platform_post_id = 'x_1' where id = $1", [a1])), e => e.code === '42501');
    await assert.rejects(db.asUser(own, c => c.query("update content_items set status = 'posted', platform_post_id = 'x_1' where id = $1", [a1])), e => e.code === '42501');

    // --- publishing: who may, and what gets sent
    g.mode = 'ok';
    for (const u of [edt, vwr]) assert.equal((await api('POST', `/api/w/${W}/content/${a1}/publish`, u)).status, 403);
    assert.equal((await api('POST', `/api/w/${W}/content/${a1}/publish`, out)).status, 404);
    assert.equal((await status(a1)).status, 'approved'); assert.equal(g.reqs.filter(r => r.edge === 'feed').length, 0);               // nothing was sent
    const pub = await api('POST', `/api/w/${W}/content/${a1}/publish`, adm); assert.equal(pub.status, 200, JSON.stringify(pub.json)); assert.match(pub.json.platform_post_id, /^1234567890_\d+$/);
    const sent = g.reqs.filter(r => r.edge === 'feed'); assert.equal(sent.length, 1); assert.equal(sent[0].form.message, 'Fresh bread today'); assert.equal(sent[0].auth, 'Bearer good-token-1111111111');
    const st = await status(a1); assert.deepEqual(st, { status: 'posted', platform_post_id: pub.json.platform_post_id });
    const hist = (await api('GET', `/api/w/${W}/content/${a1}`, vwr)).json; assert.deepEqual(hist.history.map(e => e.to_status), ['draft', 'pending_approval', 'approved', 'publishing', 'posted']); assert.equal(hist.platform_post_id, st.platform_post_id);
    assert.equal(hist.history.at(-1).actor, adm); assert.match(hist.history.at(-1).note, /Published by ORBIT/);
    assert.equal((await api('POST', `/api/w/${W}/content/${a1}/publish`, own)).status, 409); assert.equal(g.reqs.filter(r => r.edge === 'feed').length, 1);   // no second post
    assert.equal((await api('POST', `/api/w/${W}/content/${a1}/status`, own, { to: 'archived' })).status, 409);                       // posted is final
    assert.equal((await api('PATCH', `/api/w/${W}/content/${a1}`, edt, { data: { caption: 'changed' } })).status, 409);
    await assert.rejects(su.query("update content_items set platform_post_id = 'other_1' where id = $1", [a1]), e => e.code === '23514');   // not even the server can swap the id
    await assert.rejects(su.query("update content_items set status = 'draft' where id = $1", [a1]), e => e.code === '23514' || e.code === '23514');
    await assert.rejects(su.query("update content_items set status = 'posted' where id = (select id from content_items where status = 'approved' limit 1)"), e => e.code === '23514');   // posted only from publishing, and only with an id

    // --- refusals before anything is claimed
    const img = await approved('facebook', { caption: 'Photo', fmt: 'Image post' }); const r1 = await api('POST', `/api/w/${W}/content/${img}/publish`, own);
    assert.equal(r1.status, 409); assert.match(r1.json.error, /text posts to Facebook only/); assert.equal((await status(img)).status, 'approved');
    const li = await approved('linkedin'); assert.equal((await api('POST', `/api/w/${W}/content/${li}/publish`, own)).status, 409); assert.equal((await status(li)).status, 'approved');
    const dr = (await api('POST', `/api/w/${W}/content`, edt, { platform: 'facebook', data: { caption: 'draft', fmt: 'Text post' } })).json.id; assert.equal((await api('POST', `/api/w/${W}/content/${dr}/publish`, own)).status, 409);

    // --- Facebook refuses: certainly not posted -> failed, no id, can go back to draft
    const f1 = await approved(); g.mode = 'refuse'; const rf = await api('POST', `/api/w/${W}/content/${f1}/publish`, own);
    assert.equal(rf.status, 502); assert.equal(rf.json.outcome, 'failed'); assert.match(rf.json.error, /pages_manage_posts/); assert.deepEqual(await status(f1), { status: 'failed', platform_post_id: null });
    assert.equal((await api('POST', `/api/w/${W}/content/${f1}/status`, edt, { to: 'draft' })).status, 200);

    // --- no usable answer: held as publishing, never retried, never failed on a guess
    for (const mode of ['error500', 'noid']) {
      const u = await approved(); g.mode = mode; const n0 = g.reqs.filter(r => r.edge === 'feed').length, ru = await api('POST', `/api/w/${W}/content/${u}/publish`, own);
      assert.equal(ru.status, 502); assert.equal(ru.json.outcome, 'unknown'); assert.deepEqual(await status(u), { status: 'publishing', platform_post_id: null });
      assert.equal((await api('POST', `/api/w/${W}/content/${u}/publish`, own)).status, 409); assert.equal(g.reqs.filter(r => r.edge === 'feed').length, n0 + 1);   // second press sends nothing
      assert.equal((await api('POST', `/api/w/${W}/content/${u}/status`, own, { to: 'failed' })).status, 409);
      assert.equal((await api('POST', `/api/w/${W}/content/${u}/resolve`, edt, { outcome: 'not_posted' })).status, 403);
      if (mode === 'error500') { assert.equal((await api('POST', `/api/w/${W}/content/${u}/resolve`, own, { outcome: 'not_posted' })).json.status, 'failed'); }
      else { g.mode = 'ok'; g.posts.add('1234567890_777'); assert.equal((await api('POST', `/api/w/${W}/content/${u}/resolve`, own, { outcome: 'posted', post_id: '1234567890_999' })).status, 409);   // Facebook does not show it
        assert.equal((await api('POST', `/api/w/${W}/content/${u}/resolve`, own, { outcome: 'posted', post_id: '../1234567890_777' })).status, 400);                                  // not a post id at all
        assert.equal((await api('POST', `/api/w/${W}/content/${u}/resolve`, own, { outcome: 'posted', post_id: '999_777' })).status, 409);                                             // another Page's id
        assert.equal((await api('POST', `/api/w/${W}/content/${u}/resolve`, own, { outcome: 'posted', post_id: pub.json.platform_post_id })).status, 409);                          // already belongs to another post
        assert.equal((await status(u)).status, 'publishing'); const rr = await api('POST', `/api/w/${W}/content/${u}/resolve`, own, { outcome: 'posted', post_id: '1234567890_777' });
        assert.equal(rr.status, 200); assert.deepEqual(await status(u), { status: 'posted', platform_post_id: '1234567890_777' }); }
      assert.equal((await api('POST', `/api/w/${W}/content/${u}/resolve`, own, { outcome: 'not_posted' })).status, 409);                                                            // only while stuck
    }
    // a timeout where Facebook DID post: held, and resolvable with the real id
    const t = await approved(); g.mode = 'lost'; const rt = await api('POST', `/api/w/${W}/content/${t}/publish`, own); assert.equal(rt.json.outcome, 'unknown'); assert.equal((await status(t)).status, 'publishing');
    const lostId = [...g.posts].pop(); assert.equal((await api('POST', `/api/w/${W}/content/${t}/resolve`, own, { outcome: 'posted', post_id: lostId })).status, 200); assert.equal((await status(t)).platform_post_id, lostId);

    // --- a bad or expired credential marks the channel as needing attention; re-check recovers it
    const x = await approved(); g.mode = 'auth'; const ra = await api('POST', `/api/w/${W}/content/${x}/publish`, own); assert.equal(ra.json.outcome, 'failed'); assert.equal((await status(x)).status, 'failed');
    assert.equal((await api('GET', `/api/w/${W}/channels`, own)).json.channels[0].state, 'failed'); assert.equal((await api('GET', `/api/w/${W}/channels`, own)).json.channels[0].connected, false);
    await api('POST', `/api/w/${W}/content/${x}/status`, own, { to: 'draft' }); const y = await approved(); g.mode = 'ok';
    assert.equal((await api('POST', `/api/w/${W}/content/${y}/publish`, own)).status, 409);                                          // not while the channel needs attention
    assert.equal((await api('POST', `/api/w/${W}/channels/facebook/verify`, edt)).status, 403);
    assert.equal((await api('POST', `/api/w/${W}/channels/facebook/verify`, own)).status, 200); assert.equal((await api('GET', `/api/w/${W}/channels`, own)).json.channels[0].connected, true);
    assert.equal((await api('POST', `/api/w/${W}/content/${y}/publish`, own)).status, 200);

    // --- a sealed credential cannot be used from another workspace's row, and disconnecting removes it
    const W2 = (await api('POST', '/api/workspaces', out, { name: 'Other' })).json.id; await su.query("insert into channel_connections(workspace_id, platform, account_id, secret_enc, connected_by) select $1, platform, account_id, secret_enc, connected_by from channel_connections where workspace_id = $2", [W2, W]);
    const z = (await api('POST', `/api/w/${W2}/content`, out, { platform: 'facebook', data: { caption: 'x', fmt: 'Text post' } })).json.id; 
    for (const to of ['pending_approval', 'approved']) assert.equal((await api('POST', `/api/w/${W2}/content/${z}/status`, out, { to })).status, 200);
    const rz = await api('POST', `/api/w/${W2}/content/${z}/publish`, out); assert.equal(rz.status, 409); assert.match(rz.json.error, /cannot be opened/); assert.equal((await status(z)).status, 'approved');   // the copied credential is useless in another workspace
    assert.equal(g.reqs.filter(r => r.edge === 'feed' && r.form.message === 'x').length, 0);
    assert.equal((await api('POST', `/api/w/${W}/channels/facebook/verify`, edt)).status, 403);
    assert.equal((await api('DELETE', `/api/w/${W}/channels/facebook`, edt)).status, 403); assert.equal((await api('DELETE', `/api/w/${W}/channels/facebook`, own)).status, 200);
    assert.equal((await api('GET', `/api/w/${W}/channels`, own)).json.channels[0].connected, false); assert.equal((await api('DELETE', `/api/w/${W}/channels/facebook`, own)).status, 404);
  } finally { await su.end(); await closeDb(db); app2.server.closeAllConnections?.(); app3.server.closeAllConnections?.(); app2.server.close(); app3.server.close(); await g.close(); }
});
