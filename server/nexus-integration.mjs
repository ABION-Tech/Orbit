import crypto from 'node:crypto';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const equal = (a, b) => {
  const x = Buffer.from(String(a || ''), 'hex'), y = Buffer.from(String(b || ''), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};
const cleanRef = (value, name) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 180 || /[\r\n]/.test(value)) throw fail(name + ' is invalid');
  return value.trim();
};

export async function createNexusLinkIntent({ db, userId, input, orbitWebOrigin = process.env.ORBIT_WEB_ORIGIN || 'https://orbit-abion.vercel.app', nexusWebOrigin = process.env.NEXUS_WEB_ORIGIN || 'https://app.nexusabion.com', now = Date.now() }) {
  const workspaceId = String(input?.workspace_id || '');
  if (!UUID.test(workspaceId)) throw fail('A valid workspace_id is required');
  const returnUrl = typeof input?.return_url === 'string' ? input.return_url : orbitWebOrigin + '/#settings';
  let parsed;
  try { parsed = new URL(returnUrl); } catch { throw fail('return_url is invalid'); }
  const base = new URL(orbitWebOrigin);
  const safePath = parsed.pathname === '/settings/integrations' || parsed.pathname.startsWith('/settings/integrations/') || (parsed.pathname === '/' && parsed.hash === '#settings');
  if (parsed.origin !== base.origin || parsed.username || parsed.password || !safePath) throw fail('return_url must point to Orbit integration settings', 403);

  const intent = await db.asPublisher(async c => {
    const member = (await c.query(
      "select m.role, w.name from members m join workspaces w on w.id = m.workspace_id where m.workspace_id = $1 and m.user_id = $2",
      [workspaceId, userId]
    )).rows[0];
    if (!member) throw fail('Workspace not found', 404);
    // This is a personal identity link, not a workspace/tenant mapping.
    // Any active workspace member may link their own Orbit identity. Admin
    // approval is reserved for the separate organisation/workspace mapping.

    const rawRequest = crypto.randomBytes(32).toString('base64url');
    const row = (await c.query(
      "insert into nexus_link_intents(workspace_id, created_by, return_url, request_hash, expires_at) values ($1,$2,$3,$4,now() + interval '10 minutes') returning id, expires_at",
      [workspaceId, userId, parsed.toString(), hash(rawRequest)]
    )).rows[0];
    return { id: row.id, expiresAt: row.expires_at, workspaceName: member.name, rawRequest };
  });
  const authorizationUrl = new URL('/connect/orbit', nexusWebOrigin);
  authorizationUrl.hash = new URLSearchParams({ intent: intent.id, request: intent.rawRequest }).toString();
  return { link_intent_id: intent.id, workspace_name: intent.workspaceName, authorization_url: authorizationUrl.toString(), expires_at: new Date(intent.expiresAt).toISOString() };
}

export function nexusRequestSignature({ method, path, timestamp, nonce, body, secret }) {
  const canonical = [String(timestamp), nonce, method.toUpperCase(), path, JSON.stringify(body ?? {})].join('\n');
  return crypto.createHmac('sha256', secret).update(canonical).digest('hex');
}

export async function authenticateNexusServiceRequest({ req, body, db, secret = process.env.NEXUS_INTEGRATION_SECRET, now = Date.now() }) {
  if (!secret || secret.length < 32) throw fail('Nexus integration service is not configured', 503);
  const timestamp = String(req.headers['x-nexus-timestamp'] || '');
  const nonce = String(req.headers['x-nexus-nonce'] || '');
  const signature = String(req.headers['x-nexus-signature'] || '');
  if (!/^\d{10,13}$/.test(timestamp) || !/^[A-Za-z0-9_-]{20,100}$/.test(nonce) || !/^[a-f0-9]{64}$/i.test(signature)) throw fail('Invalid service authentication', 401);
  const ts = Number(timestamp.length === 10 ? Number(timestamp) * 1000 : timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 5 * 60 * 1000) throw fail('Expired service authentication', 401);
  const path = String(req.url || '').split('?')[0];
  const expected = nexusRequestSignature({ method: req.method, path, timestamp, nonce, body, secret });
  if (!equal(signature, expected)) throw fail('Invalid service authentication', 401);
  const inserted = await db.asPublisher(async c => {
    await c.query('delete from nexus_integration_nonces where expires_at < now()');
    return c.query(
      "insert into nexus_integration_nonces(nonce, expires_at) values ($1, to_timestamp($2 / 1000.0) + interval '10 minutes') on conflict do nothing returning nonce",
      [nonce, ts]
    );
  });
  if (!inserted.rowCount) throw fail('Replayed service request', 409);
}

export async function inspectNexusLinkIntent({ db, id, request }) {
  if (!UUID.test(String(id || '')) || typeof request !== 'string' || request.length < 30 || request.length > 100) throw fail('Link request not found', 404);
  return db.asPublisher(async c => {
    const row = (await c.query(
      "select i.id, i.workspace_id, w.name as workspace_name, i.status, i.expires_at, i.request_hash from nexus_link_intents i join workspaces w on w.id = i.workspace_id where i.id = $1",
      [id]
    )).rows[0];
    if (!row || row.status !== 'pending' || new Date(row.expires_at).getTime() <= Date.now() || !equal(row.request_hash, hash(request))) throw fail('Link request not found or expired', 404);
    return { link_intent_id: row.id, workspace_name: row.workspace_name, return_url: row.return_url, status: row.status, expires_at: new Date(row.expires_at).toISOString() };
  });
}

export async function completeNexusLinkIntent({ db, id, body }) {
  if (!UUID.test(String(id || ''))) throw fail('Link request not found', 404);
  const approvalId = cleanRef(body?.approval_id, 'approval_id');
  const nexusUserRef = cleanRef(body?.nexus_user_ref, 'nexus_user_ref');
  const request = cleanRef(body?.request, 'request');
  return db.asPublisher(async c => {
      const row = (await c.query(
        "select i.id, i.workspace_id, i.created_by, i.status, i.expires_at, i.request_hash from nexus_link_intents i where i.id = $1 for update",
        [id]
      )).rows[0];
      if (!row || row.request_hash !== hash(request)) throw fail('Link request not found or expired', 404);
      if (row.status === 'confirmed') {
        const prior = (await c.query("select id, approval_id, linked_at from nexus_user_links where link_intent_id = $1", [id])).rows[0];
        if (prior?.approval_id === approvalId) return { link_id: prior.id, approval_id: approvalId, status: 'confirmed', linked_at: new Date(prior.linked_at).toISOString(), replay: true };
        throw fail('Link request has already been consumed', 409);
      }
      if (row.status !== 'pending' || new Date(row.expires_at).getTime() <= Date.now()) throw fail('Link request not found or expired', 404);
      const member = (await c.query(
        "select role from members where workspace_id = $1 and user_id = $2",
        [row.workspace_id, row.created_by]
      )).rows[0];
      if (!member || !['owner', 'admin'].includes(member.role)) throw fail('Orbit workspace permission changed; start a new link request', 403);
      const existing = (await c.query(
        "select id from nexus_user_links where status = 'active' and (orbit_user_id = $1 or nexus_user_ref = $2) limit 1",
        [row.created_by, nexusUserRef]
      )).rows[0];
      if (existing) throw fail('One of these accounts is already linked', 409);
      let link;
      try {
        link = (await c.query(
          "insert into nexus_user_links(link_intent_id, orbit_user_id, nexus_user_ref, approval_id) values ($1,$2,$3,$4) returning id, linked_at",
          [id, row.created_by, nexusUserRef, approvalId]
        )).rows[0];
      } catch (err) {
        if (err?.code === '23505') throw fail('One of these accounts is already linked', 409);
        throw err;
      }
      await c.query("update nexus_link_intents set status = 'confirmed', consumed_at = now() where id = $1", [id]);
      return { link_id: link.id, approval_id: approvalId, status: 'confirmed', linked_at: new Date(link.linked_at).toISOString() };
  });
}

export async function unlinkNexusIdentity({ db, linkId }) {
  if (!UUID.test(String(linkId || ''))) throw fail('Link not found', 404);
  return db.asPublisher(async c => {
    const r = await c.query("update nexus_user_links set status = 'revoked', revoked_at = now() where id = $1 and status = 'active' returning id", [linkId]);
    if (r.rowCount) return { link_id: linkId, status: 'revoked' };
    const prior = (await c.query("select status from nexus_user_links where id = $1", [linkId])).rows[0];
    if (prior?.status === 'revoked') return { link_id: linkId, status: 'revoked', replay: true };
    throw fail('Link not found', 404);
  });
}

export async function getNexusLinkStatus({ db, userId }) {
  return db.asPublisher(async c => {
    const row = (await c.query(
      "select id, linked_at from nexus_user_links where orbit_user_id = $1 and status = 'active' order by linked_at desc limit 1",
      [userId]
    )).rows[0];
    return row
      ? { connected: true, link_id: row.id, linked_at: new Date(row.linked_at).toISOString() }
      : { connected: false, link_id: null, linked_at: null };
  });
}
