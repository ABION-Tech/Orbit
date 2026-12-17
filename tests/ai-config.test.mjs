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
  assert.throws(() => createConfiguredProvider({ provider: 'custom', apiKey: 'x', model: 'm', baseUrl: 'https://example.com/v1' }), /API key/);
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
