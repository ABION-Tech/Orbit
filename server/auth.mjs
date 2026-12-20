// Validate Supabase access tokens through Supabase Auth itself.
// This supports both legacy HS256 JWTs and asymmetric signing keys without copying a JWT secret into Vercel.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (message, status) => Object.assign(new Error(message), { status });

export async function verifySupabaseAccessToken(token, supabaseUrl, publishableKey, fetchImpl = fetch) {
  if (!supabaseUrl || !publishableKey) throw fail('Sign-in verification is not configured on the server', 503);
  if (!token) throw fail('Invalid or expired sign-in', 401);
  let response;
  try {
    response = await fetchImpl(new URL('/auth/v1/user', supabaseUrl).toString(), {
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
  const header = String(req.headers.authorization || '').trim();
  const split = header.indexOf(' ');
  if (split < 0 || header.slice(0, split).toLowerCase() !== 'bearer') return '';
  return header.slice(split + 1).trim().split(' ')[0] || '';
}

// Legacy HS256 helpers are retained only for isolated local database-test fixtures.
// Production requests use verifySupabaseAccessToken above, which delegates validation to Supabase Auth.
import crypto from 'node:crypto';
const b64 = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
export function verifyJwt(token, secret, now = Date.now()) {
  if (!secret) throw fail('Sign-in is not configured on the server', 503);
  const bad = () => fail('Invalid or expired sign-in', 401);
  const parts = String(token || '').split('.'); if (parts.length !== 3) throw bad();
  let head, claims; try { head = JSON.parse(b64(parts[0]).toString()); claims = JSON.parse(b64(parts[1]).toString()); } catch { throw bad(); }
  if (head.alg !== 'HS256') throw bad();
  const want = crypto.createHmac('sha256', secret).update(parts[0] + '.' + parts[1]).digest(), got = b64(parts[2]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw bad();
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) throw bad();
  if (claims.role !== 'authenticated' || !UUID.test(String(claims.sub))) throw bad();
  return { userId: claims.sub.toLowerCase(), email: typeof claims.email === 'string' ? claims.email.trim().toLowerCase().slice(0, 254) : '' };
}
export function signJwt(claims, secret) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' }), payload = encode(claims);
  return header + '.' + payload + '.' + crypto.createHmac('sha256', secret).update(header + '.' + payload).digest('base64url');
}
