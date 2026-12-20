import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifySupabaseAccessToken } from '../server/auth.mjs';

const id = '6d8bfc02-a4e2-4f33-ad7f-688ec574e733';
const base = ['valid-access-token', 'https://example.supabase.co', 'sb_publishable_test'];

test('verifies a valid Supabase access token and returns a normalized identity', async () => {
  const result = await verifySupabaseAccessToken(...base, async (url, options) => {
    assert.equal(url, 'https://example.supabase.co/auth/v1/user');
    assert.equal(options.headers.apikey, 'sb_publishable_test');
    assert.equal(options.headers.authorization, 'Bearer valid-access-token');
    return new Response(JSON.stringify({ id, email: '  USER@EXAMPLE.COM ' }), { status: 200 });
  });
  assert.deepEqual(result, { userId: id, email: 'user@example.com' });
});

test('rejects a token Supabase Auth says is invalid or expired', async () => {
  await assert.rejects(() => verifySupabaseAccessToken(...base, async () => new Response('{}', { status: 401 })), e => e.status === 401 && /Invalid or expired/.test(e.message));
});

test('rejects successful responses without a valid user id', async () => {
  await assert.rejects(() => verifySupabaseAccessToken(...base, async () => new Response(JSON.stringify({ email: 'user@example.com' }), { status: 200 })), e => e.status === 401);
});

test('reports missing server configuration without pretending the token is invalid', async () => {
  await assert.rejects(() => verifySupabaseAccessToken('token', '', ''), e => e.status === 503 && /not configured/.test(e.message));
});

test('reports Supabase Auth outages as retryable server errors', async () => {
  await assert.rejects(() => verifySupabaseAccessToken(...base, async () => { throw new Error('network down'); }), e => e.status === 503 && /Could not reach Supabase Auth/.test(e.message));
});
