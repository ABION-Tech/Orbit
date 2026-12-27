import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createNexusLinkIntent,
  nexusRequestSignature,
  authenticateNexusServiceRequest,
  completeNexusLinkIntent,
  inspectNexusLinkIntent,
} from '../server/nexus-integration.mjs';

const userId = '6d8bfc02-a4e2-4f33-ad7f-688ec574e733';
const workspaceId = 'ab8bfc02-a4e2-4f33-ad7f-688ec574e733';
const linkId = 'cb8bfc02-a4e2-4f33-ad7f-688ec574e733';

test('creates a short-lived link intent for an active workspace member', async () => {
  const calls = [];
  const db = { asPublisher: fn => fn({ query: async (sql, args) => {
    calls.push({ sql, args });
    if (sql.includes('select m.role')) return { rows: [{ role: 'owner', name: 'Orbit Demo' }] };
    return { rows: [{ id: linkId, expires_at: new Date('2026-12-27T12:10:00Z') }] };
  } }) };
  const out = await createNexusLinkIntent({
    db, userId, input: { workspace_id: workspaceId },
    orbitWebOrigin: 'https://orbit.example', nexusWebOrigin: 'https://nexus.example',
    now: Date.parse('2026-12-27T12:00:00Z'),
  });
  assert.equal(out.link_intent_id, linkId);
  assert.equal(out.workspace_name, 'Orbit Demo');
  const url = new URL(out.authorization_url);
  assert.equal(url.origin, 'https://nexus.example');
  assert.equal(url.pathname, '/connect/orbit');
  const fragment = new URLSearchParams(url.hash.slice(1));
  assert.equal(fragment.get('intent'), linkId);
  assert.ok(fragment.get('request').length >= 40);
  assert.equal(url.search, '');
  assert.equal(calls.length, 2);
});

test('allows any active workspace member to link their own Nexus identity', async () => {
  const db = { asPublisher: fn => fn({ query: async sql => sql.includes('select m.role')
    ? { rows: [{ role: 'member', name: 'Orbit Demo' }] }
    : { rows: [{ id: linkId, expires_at: new Date(Date.now() + 600000) }] } }) };
  const out = await createNexusLinkIntent({ db, userId, input: { workspace_id: workspaceId }, orbitWebOrigin: 'https://orbit.example', nexusWebOrigin: 'https://nexus.example' });
  assert.equal(out.link_intent_id, linkId);
  assert.equal(out.workspace_name, 'Orbit Demo');
});

test('rejects users who are not members of the selected Orbit workspace', async () => {
  const db = { asPublisher: fn => fn({ query: async () => ({ rows: [] }) }) };
  await assert.rejects(() => createNexusLinkIntent({ db, userId, input: { workspace_id: workspaceId } }), e => e.status === 404);
});

test('rejects return URLs outside Orbit integration settings', async () => {
  const db = { asPublisher: async () => { throw new Error('must not query'); } };
  await assert.rejects(() => createNexusLinkIntent({
    db, userId, input: { workspace_id: workspaceId, return_url: 'https://evil.example/steal' },
    orbitWebOrigin: 'https://orbit.example',
  }), e => e.status === 403);
});

test('authenticates signed Nexus service calls and rejects replayed nonces', async () => {
  const secret = 'test-secret-that-is-at-least-32-characters-long';
  const body = { approval_id: 'approval-1' };
  const req = { method: 'POST', url: '/api/integrations/nexus/link-intents/' + linkId + '/complete', headers: {} };
  const timestamp = String(Date.now());
  const nonce = 'test_nonce_12345678901234567890';
  req.headers['x-nexus-timestamp'] = timestamp;
  req.headers['x-nexus-nonce'] = nonce;
  req.headers['x-nexus-signature'] = nexusRequestSignature({ method: req.method, path: req.url, timestamp, nonce, body, secret });
  let seen = false;
  const db = { asPublisher: async fn => fn({ query: async sql => sql.startsWith('delete from nexus_integration_nonces') ? { rowCount: 0 } : ({ rowCount: seen ? 0 : (seen = true, 1) }) }) };
  await authenticateNexusServiceRequest({ req, body, db, secret });
  await assert.rejects(() => authenticateNexusServiceRequest({ req, body, db, secret }), e => e.status === 409);
});

test('rejects tampered signed request bodies', async () => {
  const secret = 'test-secret-that-is-at-least-32-characters-long';
  const body = { approval_id: 'approval-1' };
  const req = { method: 'POST', url: '/api/integrations/nexus/link-intents/' + linkId + '/complete', headers: {
    'x-nexus-timestamp': String(Date.now()),
    'x-nexus-nonce': 'test_nonce_12345678901234567890',
  } };
  req.headers['x-nexus-signature'] = nexusRequestSignature({ method: req.method, path: req.url, timestamp: req.headers['x-nexus-timestamp'], nonce: req.headers['x-nexus-nonce'], body, secret });
  await assert.rejects(() => authenticateNexusServiceRequest({ req, body: { approval_id: 'tampered' }, db: { asPublisher: async () => ({ rowCount: 1 }) }, secret }), e => e.status === 401);
});

test('returns the saved Orbit return URL after validating a pending link intent', async () => {
  const request = 'one-time-request-token-12345678901234567890';
  const requestHash = crypto.createHash('sha256').update(request).digest('hex');
  const returnUrl = 'https://orbit.example/?nexus=connected#settings';
  const db = { asPublisher: fn => fn({ query: async sql => {
    assert.ok(sql.includes('i.return_url'));
    return { rows: [{
      id: linkId,
      workspace_id: workspaceId,
      workspace_name: 'Orbit Demo',
      return_url: returnUrl,
      status: 'pending',
      expires_at: new Date(Date.now() + 60000),
      request_hash: requestHash,
    }] };
  } }) };
  const out = await inspectNexusLinkIntent({ db, id: linkId, request });
  assert.equal(out.return_url, returnUrl);
  assert.equal(out.workspace_name, 'Orbit Demo');
  assert.equal(out.status, 'pending');
});

test('allows an active workspace member to complete their own identity link idempotently', async () => {
  const sql = [];
  const request = 'one-time-request-token-12345678901234567890';
  const requestHash = crypto.createHash('sha256').update(request).digest('hex');
  const db = { asPublisher: async fn => fn({ query: async (q, args) => {
    sql.push(q);
    if (q.includes('select i.id')) return { rows: [{ id: linkId, workspace_id: workspaceId, created_by: userId, status: 'pending', expires_at: new Date(Date.now() + 60000), request_hash: requestHash }] };
    if (q.includes('select role from members')) return { rows: [{ role: 'member' }] };
    if (q.includes('select id from nexus_user_links')) return { rows: [] };
    if (q.includes('insert into nexus_user_links')) return { rows: [{ id: linkId, linked_at: new Date() }] };
    return { rows: [], rowCount: 1 };
  } }) };
  const out = await completeNexusLinkIntent({ db, id: linkId, body: { approval_id: 'approval-1', nexus_user_ref: 'nexus-user-ref-1', request } });
  assert.equal(out.status, 'confirmed');
  assert.equal(out.approval_id, 'approval-1');
  assert.ok(sql.some(q => q.includes("set status = 'confirmed'")));
  assert.ok(!sql.some(q => q.trim().toLowerCase() === 'begin' || q.trim().toLowerCase() === 'commit'));
});

test('makes link revocation idempotent for retry after a lost response', async () => {
  const db = { asPublisher: fn => fn({ query: async sql => {
    if (sql.startsWith("update nexus_user_links")) return { rowCount: 0 };
    if (sql.startsWith("select status")) return { rows: [{ status: 'revoked' }] };
    return { rows: [] };
  } }) };
  const { unlinkNexusIdentity } = await import('../server/nexus-integration.mjs');
  const out = await unlinkNexusIdentity({ db, linkId });
  assert.deepEqual(out, { link_id: linkId, status: 'revoked', replay: true });
});
