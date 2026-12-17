// Verifies a Supabase-style HS256 access token with node:crypto (no dependency). Secret stays on the server.
import crypto from 'node:crypto';
const b64 = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function verifyJwt(token, secret, now = Date.now()) {
  if (!secret) throw Object.assign(new Error('Sign-in is not configured on the server'), { status: 503 });
  const bad = () => Object.assign(new Error('Invalid or expired sign-in'), { status: 401 });
  const parts = String(token || '').split('.'); if (parts.length !== 3) throw bad();
  let head, claims; try { head = JSON.parse(b64(parts[0]).toString()); claims = JSON.parse(b64(parts[1]).toString()); } catch { throw bad(); }
  if (head.alg !== 'HS256') throw bad();                      // never accept "none" or other algorithms
  const want = crypto.createHmac('sha256', secret).update(parts[0] + '.' + parts[1]).digest(), got = b64(parts[2]);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw bad();
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now) throw bad();
  if (claims.role !== 'authenticated' || !UUID.test(String(claims.sub))) throw bad();
  return { userId: claims.sub.toLowerCase(), email: typeof claims.email === 'string' ? claims.email.trim().toLowerCase().slice(0, 254) : '' };
}
export function bearer(req) { const m = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i); return m ? m[1] : ''; }

// test helper: signs a token the same way Supabase does
export function signJwt(claims, secret) {
  const e = o => Buffer.from(JSON.stringify(o)).toString('base64url'), h = e({ alg: 'HS256', typ: 'JWT' }), p = e(claims);
  return h + '.' + p + '.' + crypto.createHmac('sha256', secret).update(h + '.' + p).digest('base64url');
}
