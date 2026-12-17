// Workspace API. Every call runs under the caller's identity, so row-level security decides what they can see.
// route() returns [status, json] or null when the path is not ours.
const PLATFORMS = ['instagram', 'facebook', 'tiktok', 'linkedin', 'whatsapp', 'x', 'youtube'];
const KINDS = ['business', 'audience', 'competitor', 'offer', 'brand', 'claim', 'other'];
// Status moves a person may make. "publishing", "posted" and "failed" are set only by a publisher after platform evidence.
export const MOVES = { draft: ['pending_approval', 'archived'], pending_approval: ['approved', 'draft', 'archived'], approved: ['scheduled', 'draft', 'archived'], scheduled: ['approved', 'archived'], failed: ['draft', 'archived'], archived: [], publishing: [], posted: [] };
const MATERIAL = ['caption', 'cap', 'cta', 'tags', 'brief', 'fmt'];     // wording and format fields an approval covers
const PROFILE_TEXT = { name: 120, location: 160, industry: 60, website: 200, products: 3000, prices: 2000, customers: 2000, challenges: 2000, revenue: 80, budget: 80, growth: 1000 };
const CHANNELS = ['Instagram', 'TikTok', 'WhatsApp', 'Facebook', 'LinkedIn', 'Email', 'Website', 'Word of mouth'];
// Keeps only the known profile fields, trimmed and length-limited; anything else the browser sends is dropped.
export function cleanProfile(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw Object.assign(new Error('data must be an object'), { status: 400 });
  const out = {};
  for (const [k, max] of Object.entries(PROFILE_TEXT)) { if (d[k] === undefined || d[k] === null) continue; if (typeof d[k] !== 'string') throw Object.assign(new Error(k + ' must be text'), { status: 400 }); const v = d[k].trim(); if (v.length > max) throw Object.assign(new Error(k + ' is too long'), { status: 400 }); if (v) out[k] = v; }
  if (d.channels !== undefined) { if (!Array.isArray(d.channels) || d.channels.length > CHANNELS.length || d.channels.some(x => !CHANNELS.includes(x))) throw Object.assign(new Error('Unknown channel'), { status: 400 }); out.channels = [...new Set(d.channels)]; }
  return out;
}
const bad = (m, status = 400, extra = {}) => Object.assign(new Error(m), { status, ...extra });
const str = (v, max, name, req = true) => { const s = String(v ?? '').trim(); if (req && !s) throw bad(name + ' is required'); if (s.length > max) throw bad(name + ' is too long'); return s; };

import { inviteMessage } from './mailer.mjs';
import { claim, finish, resolve, aad, PublishError } from './publishing.mjs';
import { aiAad } from './ai-config.mjs';
import { createConfiguredProvider } from '../ai/registry.mjs';
const NO_PUBLISH = { box: { configured: false }, adapters: {}, available: () => [] };
// mail = { configured, appUrl, send } from server/mailer.mjs. An invite goes out by email when mail is configured; otherwise (or if sending fails) the link is returned so the person inviting can pass it on.
export async function route(method, url, input, userId, db, email = '', mail = { configured: false }, pub = NO_PUBLISH) {
  let m;
  if (url === '/api/workspaces' && method === 'GET') return [200, { workspaces: await db.asUser(userId, c => c.query('select id, name, created_at from workspaces order by created_at').then(r => r.rows), email) }];
  if (url === '/api/workspaces' && method === 'POST') {
    const name = str(input.name, 120, 'Name');
    return [201, { id: await db.asUser(userId, c => c.query('select create_workspace($1) as id', [name]).then(r => r.rows[0].id), email) }];
  }
  if (url === '/api/invites/accept' && method === 'POST') {                    // the invited person, signed in: the token must match and the sign-in email must equal the invited email
    const token = String(input.token ?? '').trim().slice(0, 200);     // no separate message for an empty token: every failure reads the same
    return [200, await db.asUser(userId, c => c.query('select accept_invite($1) as r', [token]).then(r => r.rows[0].r), email)];
  }
  if (!(m = url.match(/^\/api\/w\/([^/]+)\/(knowledge|content|me|settings|team|invites|profile|plan|channels|state|ai-config)(?:\/([^/]+)(?:\/(status|revoke|resend|publish|resolve|verify|test))?)?$/))) return null;
  const [, ws, what, rid, sub] = m;
  return db.asUser(userId, async c => {
    const member = (await c.query('select role from members where workspace_id = $1 and user_id = $2', [ws, userId])).rows[0];
    if (!member) throw bad('Workspace not found', 404);                       // outsiders cannot tell whether it exists
    if (what === 'me' && !rid && method === 'GET') return [200, { role: member.role, require_qa: (await c.query('select require_qa from workspaces where id = $1', [ws])).rows[0].require_qa }];     // the dashboard follows the real role, not a preview
    if (what === 'settings' && !rid && method === 'PATCH') {                      // owner only (row-level security enforces it too)
      if (typeof input.require_qa !== 'boolean') throw bad('require_qa must be true or false');
      if (member.role !== 'owner') throw bad('Only the owner can change this', 403);
      await c.query('update workspaces set require_qa = $1 where id = $2', [input.require_qa, ws]); return [200, { require_qa: input.require_qa }];
    }

    if (what === 'ai-config') {
      if (!['owner', 'admin'].includes(member.role)) throw bad('Only an owner or administrator can manage AI provider settings', 403);
      if (!rid && method === 'GET') {
        const row = (await db.asPublisher(cc => cc.query(
          'select provider, model, base_url, api_key_enc, enabled, updated_at from workspace_ai_config where workspace_id = $1',
          [ws]
        ))).rows[0];
        return [200, { config: row ? { provider: row.provider, model: row.model, base_url: row.base_url,
          enabled: row.enabled, key_configured: !!row.api_key_enc, updated_at: row.updated_at } :
          { provider: 'openai', model: '', base_url: '', enabled: false, key_configured: false, updated_at: null } }];
      }
      if (!rid && method === 'PUT') {
        const provider = str(input.provider, 20, 'Provider').toLowerCase();
        const model = str(input.model, 160, 'Model');
        const baseUrl = str(input.base_url, 500, 'API endpoint', false);
        if (!['nvidia', 'openai', 'anthropic', 'custom'].includes(provider)) throw bad('Unsupported AI provider');
        if (typeof input.enabled !== 'boolean') throw bad('enabled must be true or false');
        const suppliedKey = str(input.api_key, 5000, 'API key', false);
        if (!pub.box?.configured) throw bad('Encrypted credential storage is not configured on this server (CHANNEL_SECRET_KEY)', 503);
        const old = (await db.asPublisher(cc => cc.query(
          'select api_key_enc from workspace_ai_config where workspace_id = $1', [ws]
        ))).rows[0];
        const oldKey = old?.api_key_enc ? pub.box.open(old.api_key_enc, aiAad(ws)) : '';
        const effectiveKey = suppliedKey || oldKey;
        if (input.enabled && !effectiveKey) throw bad('Add an API key before enabling this provider');
        if (effectiveKey) {
          try { createConfiguredProvider({ provider, model, baseUrl, apiKey: effectiveKey }); }
          catch (e) { throw bad(e.message); }
        } else if (provider === 'custom' && !baseUrl) throw bad('Custom API endpoint is required');
        const encrypted = suppliedKey ? pub.box.seal(suppliedKey, aiAad(ws)) : (old?.api_key_enc || '');
        await db.asPublisher(cc => cc.query(
          `insert into workspace_ai_config(workspace_id, provider, model, base_url, api_key_enc, enabled, updated_by, updated_at)
           values ($1,$2,$3,$4,$5,$6,$7,now())
           on conflict (workspace_id) do update set provider=excluded.provider, model=excluded.model,
           base_url=excluded.base_url, api_key_enc=excluded.api_key_enc, enabled=excluded.enabled,
           updated_by=excluded.updated_by, updated_at=now()`,
          [ws, provider, model, baseUrl, encrypted, input.enabled, userId]
        ));
        return [200, { saved: true, provider, model, enabled: input.enabled, key_configured: !!encrypted }];
      }
      if (!rid && method === 'DELETE') {
        await db.asPublisher(cc => cc.query('delete from workspace_ai_config where workspace_id = $1', [ws]));
        return [200, { removed: true }];
      }
      if (rid === 'test' && method === 'POST') {
        const suppliedKey = str(input.api_key, 5000, 'API key', false);
        return [200, null, async () => {
          const row = (await db.asPublisher(cc => cc.query(
            'select provider, model, base_url, api_key_enc from workspace_ai_config where workspace_id = $1', [ws]
          ))).rows[0];
          const key = suppliedKey || (row?.api_key_enc ? pub.box.open(row.api_key_enc, aiAad(ws)) : '');
          const providerId = input.provider || row?.provider, model = input.model || row?.model, baseUrl = input.base_url ?? row?.base_url;
          if (!key) throw bad('Save an API key or enter one to test');
          let client; try { client = createConfiguredProvider({ provider: providerId, model, baseUrl, apiKey: key }); }
          catch (e) { throw bad(e.message); }
          try {
            await client.complete({ system: 'You are a connection test. Reply with the single word OK.', user: 'Reply OK.', maxTokens: 8, temperature: 0 });
            return [200, { ok: true, provider: client.name, model: client.model }];
          } catch (e) {
            const msg = String(e.message || 'Connection failed').replace(/Bearer\\s+\\S+/gi, 'Bearer [redacted]').slice(0, 260);
            throw bad('Connection test failed: ' + msg, 502);
          }
        }];
      }
    }
    if (what === 'channels') {
      if (!rid && method === 'GET') {                                           // who is connected: never the credential
        const rows = (await c.query('select platform, account_id, account_name, status, verified_at from channel_connections where workspace_id = $1', [ws])).rows;
        return [200, { storage: pub.box.configured, channels: pub.available().map(p => { const r = rows.find(x => x.platform === p); return { id: p, label: pub.adapters[p].label, connected: !!r && r.status === 'connected', state: r ? r.status : 'not_connected', account_id: r ? r.account_id : null, account_name: r ? r.account_name : null, verified_at: r ? r.verified_at : null }; }) }];
      }
      if (!rid || !pub.adapters[rid]) throw bad('Unknown channel', 404);
      if (!['owner', 'admin'].includes(member.role)) throw bad('Only an owner or administrator can manage channels', 403);
      const adapter = pub.adapters[rid], fail = e => { if (!(e instanceof PublishError)) throw e; throw bad(e.kind === 'unknown' ? e.message + '. Try again in a minute.' : `${adapter.label} did not accept that: ${e.message}`, e.kind === 'unknown' ? 502 : 400); };
      if (!sub && method === 'PUT') {                                           // connect: the credential is checked with the platform BEFORE anything is stored
        const accountId = str(input.account_id, 40, 'Page ID'), secret = str(input.token, 1000, 'Access token');
        if (!/^\d{5,30}$/.test(accountId)) throw bad('The Page ID is the number shown in the Page\u2019s About section');
        if (/\s/.test(secret) || secret.length < 20) throw bad('That does not look like an access token');
        if (!pub.box.configured) throw bad('Channel storage is not set up on this server yet (CHANNEL_SECRET_KEY)', 503);
        return [200, null, async () => {
          let acct; try { acct = await adapter.verify({ accountId, secret }); } catch (e) { fail(e); }
          await db.asPublisher(cc => cc.query("insert into channel_connections(workspace_id, platform, account_id, account_name, secret_enc, status, verified_at, connected_by) values ($1,$2,$3,$4,$5,'connected',now(),$6) on conflict (workspace_id, platform) do update set account_id = excluded.account_id, account_name = excluded.account_name, secret_enc = excluded.secret_enc, status = 'connected', verified_at = now(), connected_by = excluded.connected_by", [ws, rid, acct.id, acct.name, pub.box.seal(secret, aad(ws, rid)), userId]));
          return [200, { id: rid, connected: true, account_id: acct.id, account_name: acct.name }];
        }];
      }
      if (sub === 'verify' && method === 'POST') {                              // re-check a stored credential (it may have expired)
        return [200, null, async () => {
          const cn = (await db.asPublisher(cc => cc.query('select account_id, secret_enc from channel_connections where workspace_id = $1 and platform = $2', [ws, rid]))).rows[0];
          if (!cn) throw bad('That channel is not connected', 404);
          try { await adapter.verify({ accountId: cn.account_id, secret: pub.box.open(cn.secret_enc, aad(ws, rid)) }); }
          catch (e) { if (e instanceof PublishError && e.kind !== 'unknown') { await db.asPublisher(cc => cc.query("update channel_connections set status = 'failed' where workspace_id = $1 and platform = $2", [ws, rid])); } fail(e); }
          await db.asPublisher(cc => cc.query("update channel_connections set status = 'connected', verified_at = now() where workspace_id = $1 and platform = $2", [ws, rid]));
          return [200, { id: rid, connected: true }];
        }];
      }
      if (!sub && method === 'DELETE') {
        return [200, null, async () => { const r = await db.asPublisher(cc => cc.query('delete from channel_connections where workspace_id = $1 and platform = $2', [ws, rid])); if (!r.rowCount) throw bad('That channel is not connected', 404); return [200, { id: rid, connected: false }]; }];
      }
    }
    if (what === 'knowledge') {
      if (!rid && method === 'GET') return [200, { records: (await c.query('select id, kind, body, source, source_date, verification, created_at from knowledge_records where workspace_id = $1 order by created_at desc limit 200', [ws])).rows }];
      if (!rid && method === 'POST') {
        const kind = str(input.kind, 20, 'Kind'); if (!KINDS.includes(kind)) throw bad('Unknown kind');
        const ver = input.verification === 'assumption' ? 'assumption' : 'unverified';   // people cannot self-verify on create
        const r = await c.query('insert into knowledge_records(workspace_id, kind, body, source, source_date, verification, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id', [ws, kind, str(input.body, 4000, 'Body'), str(input.source, 500, 'Source', false), input.source_date || null, ver, userId]);
        return [201, { id: r.rows[0].id }];
      }
      if (rid && method === 'PATCH') {                                          // verification is an owner/admin decision
        if (!['verified', 'unverified', 'assumption'].includes(input.verification)) throw bad('Unknown verification');
        const r = await c.query('update knowledge_records set verification = $1 where id = $2 and workspace_id = $3 returning id', [input.verification, rid, ws]);
        if (!r.rowCount) throw bad('Not found or not allowed', 403); return [200, { id: rid, verification: input.verification }];
      }
    }
    if (what === 'content') {
      if (!rid && method === 'GET') return [200, { items: (await c.query('select id, platform, status, data, platform_post_id, version, created_at, updated_at from content_items where workspace_id = $1 order by created_at desc limit 200', [ws])).rows }];
      if (!rid && method === 'POST') {
        const platform = str(input.platform, 20, 'Platform'); if (!PLATFORMS.includes(platform)) throw bad('Unknown platform');
        if (!input.data || typeof input.data !== 'object' || Array.isArray(input.data)) throw bad('data must be an object');
        str(input.data.caption, 5000, 'Caption');
        const r = await c.query('insert into content_items(workspace_id, platform, data, created_by) values ($1,$2,$3,$4) returning id', [ws, platform, input.data, userId]);
        await c.query("insert into content_events(workspace_id, content_id, actor, from_status, to_status, note) values ($1,$2,$3,null,'draft','Created')", [ws, r.rows[0].id, userId]);
        return [201, { id: r.rows[0].id, status: 'draft' }];
      }
      if (rid && !sub && method === 'PATCH') {                                  // edit a post. Wording changes need the post back in draft, so an approval can never cover text nobody approved.
        if (member.role === 'viewer') throw bad('Your role cannot edit content', 403);
        if (!input.data || typeof input.data !== 'object' || Array.isArray(input.data)) throw bad('data must be an object');
        str(input.data.caption, 5000, 'Caption');
        const cur = (await c.query('select status, platform, data from content_items where id = $1 and workspace_id = $2 for update', [rid, ws])).rows[0];
        if (!cur) throw bad('Not found', 404);
        const platform = input.platform === undefined ? cur.platform : str(input.platform, 20, 'Platform'); if (!PLATFORMS.includes(platform)) throw bad('Unknown platform');
        if (cur.status === 'archived') throw bad('Archived posts cannot be edited', 409);
        if (['publishing', 'posted'].includes(cur.status)) throw bad('Posted posts cannot be edited', 409);
        if (cur.status !== 'draft' && (platform !== cur.platform || MATERIAL.some(k => JSON.stringify(cur.data[k] ?? null) !== JSON.stringify(input.data[k] ?? null)))) throw bad('Move the post back to draft before changing its wording', 409);
        const r = await c.query('update content_items set data = $1, platform = $2, version = version + 1 where id = $3 and workspace_id = $4 returning version', [input.data, platform, rid, ws]);
        return [200, { id: rid, version: r.rows[0].version }];
      }
      if (rid && sub === 'status' && method === 'POST') {
        const to = str(input.to, 30, 'to'), cur = (await c.query('select status from content_items where id = $1 and workspace_id = $2 for update', [rid, ws])).rows[0];
        if (!cur) throw bad('Not found', 404);
        if (!(MOVES[cur.status] || []).includes(to)) throw bad(`Cannot move from ${cur.status} to ${to}`, 409);
        const r = await c.query('update content_items set status = $1, version = version + 1 where id = $2 and workspace_id = $3 and status = $4 returning version', [to, rid, ws, cur.status]);
        if (!r.rowCount) throw bad('Changed by someone else, reload', 409);
        await c.query('insert into content_events(workspace_id, content_id, actor, from_status, to_status, note) values ($1,$2,$3,$4,$5,$6)', [ws, rid, userId, cur.status, to, str(input.note, 500, 'note', false)]);
        return [200, { id: rid, status: to, version: r.rows[0].version }];
      }
      if (rid && (sub === 'publish' || sub === 'resolve') && method === 'POST') {   // publishing is a human act: only the people who can approve may press it
        if (!['owner', 'admin'].includes(member.role)) throw bad('Only an owner or administrator can publish', 403);
        if (sub === 'resolve') return [200, null, async () => [200, await resolve({ db, ws, contentId: rid, actor: userId, pub, outcome: input.outcome, postId: input.post_id })]];
        return [200, null, async () => {
          const ctx = await claim({ db, ws, contentId: rid, actor: userId, pub });
          let outcome;
          try { outcome = { postId: (await ctx.adapter.publish(ctx.conn, ctx.msg)).postId }; }
          catch (e) { outcome = e instanceof PublishError ? { kind: e.kind, message: e.message } : { kind: 'unknown', message: 'Unexpected error while publishing' }; }
          for (let i = 0; ; i++) {                                              // the platform may already have posted: recording the result is retried once, and the id is never lost
            try { await finish({ db, ws, contentId: rid, actor: userId, platform: ctx.platform, outcome }); break; }
            catch (e) { if (i === 0) continue; throw bad(outcome.postId ? `Posted, but ORBIT could not record it. Use Resolve with post id ${outcome.postId}.` : 'ORBIT could not record the result. Check the Page, then resolve the post.', 500, { outcome: outcome.postId ? 'posted_unrecorded' : 'unknown' }); }
          }
          if (outcome.postId) return [200, { status: 'posted', platform_post_id: outcome.postId }];
          if (outcome.kind === 'unknown') throw bad(outcome.message + '. ORBIT cannot tell whether it was posted, so the post is held as publishing. Check the Page, then resolve it.', 502, { outcome: 'unknown' });
          throw bad('Not posted. ' + outcome.message, 502, { outcome: 'failed' });
        }];
      }
      if (rid && !sub && method === 'GET') {
        const it = (await c.query('select id, platform, status, data, platform_post_id, version from content_items where id = $1 and workspace_id = $2', [rid, ws])).rows[0];
        if (!it) throw bad('Not found', 404);
        return [200, { ...it, history: (await c.query('select actor, from_status, to_status, note, at from content_events where content_id = $1 order by id', [rid])).rows }];
      }
    }
    if (what === 'state') {
      if (method === 'GET' && !rid) {
        const rows = (await c.query('select key, data, version from workspace_state where workspace_id = $1', [ws])).rows;
        const writable = member.role === 'viewer' ? [] : ['ap','log','mode','st','sm','xl','cha','inb','out','aif','up'].filter(k => ['owner', 'admin'].includes(member.role) || !['mode', 'st'].includes(k));
        return [200, { writable, state: Object.fromEntries(rows.map(r => [r.key, { data: r.data, version: r.version }])) }];
      }
      if (method === 'PUT' && rid) {
        if (!['ap','log','mode','st','sm','xl','cha','inb','out','aif','up'].includes(rid)) throw bad('Unknown key');
        if (!(['mode', 'st'].includes(rid) ? ['owner', 'admin'] : ['owner', 'admin', 'editor']).includes(member.role)) throw bad('Your role cannot change this', 403);
        const json = JSON.stringify(input.data);
        if (json === undefined || json.length > 150000 || !Number.isInteger(input.version)) throw bad('data (under 150 KB) and version are required');
        const r = input.version === 0
          ? await c.query('insert into workspace_state(workspace_id, key, data) values ($1,$2,$3) on conflict do nothing returning version', [ws, rid, json])
          : await c.query('update workspace_state set data = $3, version = version + 1 where workspace_id = $1 and key = $2 and version = $4 returning version', [ws, rid, json, input.version]);
        if (!r.rowCount) throw bad('Someone else changed this. It has been reloaded.', 409);
        return [200, { version: r.rows[0].version }];
      }
    }
    if (what === 'plan' && !rid) {
      if (method === 'GET') return [200, { plan: (await c.query('select data as content, status, version from growth_plans where workspace_id = $1', [ws])).rows[0] || null }];
      if (method === 'PATCH') {                                                 // approve the version on screen
        if (!['owner', 'admin'].includes(member.role)) throw bad('Only an owner or administrator can approve the plan', 403);
        const r = await c.query("update growth_plans set status = 'approved' where workspace_id = $1 and version = $2", [ws, input.version]);
        if (!r.rowCount) throw bad('The plan changed. Reload it and try again.', 409);
        return [200, { status: 'approved' }];
      }
    }
    if (what === 'profile' && !rid) {
      if (method === 'GET') { const r = (await c.query('select data, version, updated_at, coalesce(verified_version = version, false) as verified from business_profiles where workspace_id = $1', [ws])).rows[0]; return [200, { profile: r || null }]; }
      if (method === 'PATCH') {                                                 // verify (or withdraw) the exact version the person is looking at
        if (!['owner', 'admin'].includes(member.role)) throw bad('Only an owner or administrator can verify the profile', 403);
        if (typeof input.verified !== 'boolean' || !Number.isInteger(input.version)) throw bad('verified and version are required');
        const r = await c.query('update business_profiles set verified_version = $1, updated_by = $2 where workspace_id = $3 and version = $4', [input.verified ? input.version : null, userId, ws, input.version]);
        if (!r.rowCount) throw bad('The profile was changed by someone else. Reload it and try again.', 409);
        return [200, { verified: input.verified }];
      }
      if (method === 'PUT') {                                                   // save the whole profile; `version` is the one this copy was loaded from (0 or missing when none exists yet)
        if (member.role === 'viewer') throw bad('Your role cannot edit the business profile', 403);
        const data = cleanProfile(input.data), exp = input.version === undefined || input.version === null ? 0 : input.version;
        if (!Number.isInteger(exp) || exp < 0) throw bad('Invalid version');
        const cur = (await c.query('select version from business_profiles where workspace_id = $1 for update', [ws])).rows[0];
        if ((cur ? cur.version : 0) !== exp) throw bad('The profile was changed by someone else. Reload it and try again.', 409);
        if (!cur) { await c.query('insert into business_profiles(workspace_id, data, updated_by) values ($1,$2,$3)', [ws, data, userId]); return [200, { version: 1, data }]; }
        const r = await c.query('update business_profiles set data = $1, version = version + 1, updated_by = $2 where workspace_id = $3 returning version', [data, userId, ws]);
        return [200, { version: r.rows[0].version, data }];
      }
    }
    if (what === 'team') {
      if (!rid && method === 'GET') return [200, { members: (await c.query('select user_id, email, role, created_at from members where workspace_id = $1 order by created_at', [ws])).rows.map(r => ({ ...r, you: r.user_id === userId })) }];
      if (rid && method === 'PATCH') {                                          // change a role: owner only, never to or from owner
        if (member.role !== 'owner') throw bad('Only the owner can change roles', 403);
        const role = str(input.role, 20, 'Role'); if (!['admin', 'editor', 'viewer'].includes(role)) throw bad('Unknown role');
        const r = await c.query('update members set role = $1 where workspace_id = $2 and user_id = $3 returning user_id', [role, ws, rid]);
        if (!r.rowCount) throw bad('Member not found', 404); return [200, { user_id: rid, role }];
      }
      if (rid && method === 'DELETE') {                                         // the owner removes anyone else; anyone else may leave
        if (rid !== userId && member.role !== 'owner') throw bad('Only the owner can remove people', 403);
        const r = await c.query('delete from members where workspace_id = $1 and user_id = $2 returning user_id', [ws, rid]);
        if (!r.rowCount) throw bad('Member not found', 404); return [200, { removed: rid }];
      }
    }
    async function invite(c, to, role) {
      const r = (await c.query('select create_invite($1, $2, $3) as r', [ws, to, role])).rows[0].r;
      const wsName = (await c.query('select name from workspaces where id = $1', [ws])).rows[0].name;
      const after = async () => {                                               // runs after the invite is committed; the token is never returned when the email went out
        if (!mail.configured) return { id: r.id, email: r.email, role: r.role, email_sent: false, mail: 'not_configured', token: r.token };
        try { await mail.send({ to: r.email, ...inviteMessage({ workspace: wsName, inviter: email, role: r.role, url: mail.appUrl + '/#invite=' + r.token }) }); return { id: r.id, email: r.email, role: r.role, email_sent: true }; }
        catch { return { id: r.id, email: r.email, role: r.role, email_sent: false, mail: 'failed', token: r.token }; }
      };
      return [201, null, after];
    }
    if (what === 'invites') {
      if (!['owner', 'admin'].includes(member.role)) throw bad('Only an owner or admin can manage invites', 403);
      if (!rid && method === 'GET') return [200, { invites: (await c.query("select id, email, role, created_at, expires_at, case when accepted_at is not null then 'accepted' when revoked_at is not null then 'revoked' when expires_at <= now() then 'expired' else 'pending' end as state from invites where workspace_id = $1 order by created_at desc limit 50", [ws])).rows }];
      if (!rid && method === 'POST') return invite(c, str(input.email, 254, 'Email'), str(input.role, 20, 'Role'));
      if (rid && sub === 'resend' && method === 'POST') {                       // only a hash is stored, so a resend replaces the old invite with a new one for the same email and role
        const old = (await c.query('select email, role from invites where id = $1 and workspace_id = $2 and accepted_at is null and revoked_at is null', [rid, ws])).rows[0];
        if (!old) throw bad('Invite not found, or it cannot be resent', 404);
        if (old.role === 'admin' && member.role !== 'owner') throw bad('Only the owner can resend an administrator invite', 403);
        await c.query('update invites set revoked_at = now() where id = $1', [rid]);
        return invite(c, old.email, old.role);
      }
      if (rid && sub === 'revoke' && method === 'POST') {
        const r = await c.query('update invites set revoked_at = now() where id = $1 and workspace_id = $2 and accepted_at is null and revoked_at is null returning id', [rid, ws]);
        if (!r.rowCount) throw bad('Invite not found, or it cannot be revoked', 404); return [200, { id: rid, state: 'revoked' }];
      }
    }
    throw bad('Not found', 404);
  }, email);
}
