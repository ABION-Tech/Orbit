// Validate Supabase access tokens through Supabase Auth itself.
// This supports both legacy HS256 JWTs and asymmetric signing keys without copying a JWT secret into Vercel.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (message, status) => Object.assign(new Error(message), { status });

export async function verifySupabaseAccessToken(token, supabaseUrl, publishableKey, fetchImpl = fetch) {
  if (!supabaseUrl || !publishableKey) throw fail('Sign-in verification is not configured on the server', 503);
  if (!token) throw fail('Invalid or expired sign-in', 401);
  let response;
  try {
    response = await fetchImpl(supabaseUrl.replace(/\\/+$/, '') + '/auth/v1/user', {
      method: 'GET',
      headers: { apikey: publishableKey, authorization: 'Bearer ' + token },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw fail('Could not reach Supabase Auth to verify your sign-in. Please try again.', 503);
  }
  if (response.status === 401 || response.status === 403) throw fail('Invalid or expired sign-in', 401);
  if (!response.ok) throw fail('Supabase Auth could not verify your sign-in. Please try again.', 503);
  let user;
  try { user = await response.json(); } catch { throw fail('Supabase Auth returned an invalid verification response', 503); }
  if (!user || !UUID.test(String(user.id || ''))) throw fail('Invalid or expired sign-in', 401);
  return {
    userId: user.id.toLowerCase(),
    email: typeof user.email === 'string' ? user.email.trim().toLowerCase().slice(0, 254) : '',
  };
}

export function bearer(req) {
  const match = String(req.headers.authorization || '').match(/^Bearer\\s+(\\S+)$/i);
  return match ? match[1] : '';
}
