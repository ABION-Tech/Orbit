import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfiguredProvider } from '../ai/registry.mjs';
import { resolveWorkspaceAiProvider, aiAad } from '../server/ai-config.mjs';

test('workspace provider factory builds supported clients without exposing credentials', () => {
  const p = createConfiguredProvider({ provider: 'openai', apiKey: 'secret-test-key', model: 'test-model' });
  assert.equal(p.name, 'openai');
  assert.equal(p.model, 'test-model');
  assert.equal(JSON.stringify(p).includes('secret-test-key'), false);
});

test('workspace provider factory requires valid secure custom endpoints', () => {
  assert.throws(() => createConfiguredProvider({ provider: 'custom', apiKey: 'x', model: 'm' }), /endpoint/);
  assert.throws(() => createConfiguredProvider({ provider: 'custom', apiKey: 'x', model: 'm', baseUrl: 'http://example.com/v1' }), /HTTPS/);
  assert.throws(() => createConfiguredProvider({ provider: 'custom', apiKey: 'x', model: 'm', baseUrl: 'https://127.0.0.1/v1' }), /Private or local/);
  assert.doesNotThrow(() => createConfiguredProvider({ provider: 'custom', apiKey: 'x', model: 'm', baseUrl: 'https://example.com/v1' }));
  assert.throws(() => createConfiguredProvider({ provider: 'custom', apiKey: 'x', model: 'm', baseUrl: 'https://user:pass@example.com/v1' }), /credentials/);
});

test('workspace provider resolution decrypts the workspace-bound secret only on the server', async () => {
  const original = process.env.AI_PROVIDER;
  process.env.AI_PROVIDER = 'mock';
  try {
    let query = 0;
    const db = { asPublisher: async fn => fn({ query: async () => {
      query++;
      return { rows: [{ provider: 'custom', model: 'unit-model', base_url: 'https://api.example/v1', api_key_enc: 'ciphertext', enabled: true }] };
    } }) };
    const box = { configured: true, open: (cipher, aad) => {
      assert.equal(cipher, 'ciphertext');
      assert.equal(aad, aiAad('workspace-1'));
      return 'decrypted-secret';
    } };
    const p = await resolveWorkspaceAiProvider({ db, ws: 'workspace-1', box });
    assert.equal(p.name, 'custom');
    assert.equal(p.model, 'unit-model');
    assert.equal(query, 1);
  } finally {
    if (original === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = original;
  }
});


test('AI config API is owner/admin-only and never returns plaintext credentials', async () => {
  const { route } = await import('../server/api.mjs');
  let stored = null;
  const db = {
    asUser: async (_uid, fn) => fn({ query: async sql => sql.includes('select role from members') ? { rows: [{ role: 'owner' }] } : { rows: [] } }),
    asPublisher: async fn => fn({ query: async (sql, params) => {
      if (sql.includes('select api_key_enc')) return { rows: stored ? [{ api_key_enc: stored.api_key_enc }] : [] };
      if (sql.includes('insert into workspace_ai_config')) { stored = { provider: params[1], model: params[2], base_url: params[3], api_key_enc: params[4], enabled: params[5] }; return { rowCount: 1, rows: [] }; }
      if (sql.includes('select provider, model, base_url, api_key_enc, enabled, updated_at')) return { rows: stored ? [{ ...stored, updated_at: 'now' }] : [] };
      if (sql.includes('delete from workspace_ai_config')) { stored = null; return { rowCount: 1, rows: [] }; }
      return { rows: [], rowCount: 1 };
    } })
  };
  const box = { configured: true, seal: (v, aad) => `sealed:${aad}:${Buffer.from(v).toString('base64')}`, open: (v, aad) => Buffer.from(v.split(':').slice(2).join(':'), 'base64').toString() };
  const pub = { box, adapters: {}, available: () => [] };
  const saved = await route('PUT', '/api/w/workspace-1/ai-config', {
    provider: 'openai', model: 'test-model', base_url: '', api_key: 'never-return-this', enabled: true
  }, 'user-1', db, '', {}, pub);
  assert.equal(saved[0], 200);
  assert.equal(stored.api_key_enc.includes('never-return-this'), false);
  assert.equal(JSON.stringify(saved).includes('never-return-this'), false);
  const loaded = await route('GET', '/api/w/workspace-1/ai-config', {}, 'user-1', db, '', {}, pub);
  assert.equal(loaded[1].config.key_configured, true);
  assert.equal(JSON.stringify(loaded).includes('never-return-this'), false);
});
