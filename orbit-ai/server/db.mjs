// Database access under the CALLER's identity, so row-level security applies to every query.
// Each request runs in one transaction as role `authenticated` with the user id set (Supabase convention).
export async function createDb(url) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  return {
    async asUser(userId, fn, email = '') {
      const c = await pool.connect();
      try {
        await c.query('begin'); await c.query('set local role authenticated');
        await c.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)", [userId, JSON.stringify({ sub: userId, role: 'authenticated', ...(email ? { email } : {}) })]);
        const out = await fn(c); await c.query('commit'); return out;
      } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
    },
    // The publisher path: runs as the server's own database role (the one that ran the migrations), NOT as a signed-in user.
    // Only server/publishing.mjs and the channel routes call it, always after the caller's role was checked under their own identity.
    // The database refuses publishing / posted / failed and platform_post_id writes from any other path.
    async asPublisher(fn) {
      const c = await pool.connect();
      try { await c.query('begin'); const out = await fn(c); await c.query('commit'); return out; }
      catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
    },
    ping: () => pool.query('select 1'),
    close: () => pool.end(),
  };
}
// Map database errors to safe HTTP errors (never leak SQL).
export function httpError(e) {
  if (e.status) return e;
  const m = { '42501': [403, 'You do not have permission for that'], '23514': [400, 'That value is not allowed'], '22P02': [400, 'Invalid id or value'], '23503': [404, 'Not found'], '23505': [409, 'Already exists'], '23502': [400, 'A required field is missing'], 'ORB01': [429, 'This workspace has used its monthly AI allowance'], 'ORB03': [404, 'Not found'], 'ORB04': [409, 'The post changed while it was being checked. Check it again.'], 'ORB05': [409, 'Run the AI check first. It must pass for the current wording.'], 'ORB06': [403, 'The owner role cannot be changed or removed'], 'ORB07': [400, 'This invite is not valid for this account, or it has expired'], 'ORB08': [409, 'Too many pending invites. Revoke some first.'] }[e.code];
  return m ? Object.assign(new Error((e.code === '23505' && /^(Already a member|An invite)/.test(e.message)) || e.code === '42501' && /append-only|Only an owner|cannot run AI|Only the owner|Only an owner or admin/.test(e.message) ? e.message : m[1]), { status: m[0] }) : Object.assign(new Error('Server error'), { status: 500 });
}
