// Publishing: adapter registry and the three database steps (claim, finish, resolve).
// Only this module writes status publishing / posted / failed or a platform_post_id, and only through db.asPublisher
// (the server's privileged connection). The database refuses the same writes from any signed-in request.
import { createBox } from './secretbox.mjs'; import { createFacebook, PublishError } from './publishers/facebook.mjs';
export { PublishError };

export function createPublishing({ box = createBox(), adapters = { facebook: createFacebook() } } = {}) {
  return { box, adapters, available: () => Object.keys(adapters) };
}
export const aad = (ws, platform) => ws + ':' + platform;
const bad = (m, status = 400, extra = {}) => Object.assign(new Error(m), { status, ...extra });
const note = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 480);

// Step 1: claim the post. One transaction, row locked: the post must still be approved or scheduled, the channel connected.
// After this the post is `publishing` and no second publish can start.
export async function claim({ db, ws, contentId, actor, pub }) {
  return db.asPublisher(async c => {
    const it = (await c.query('select id, platform, status, data, platform_post_id from content_items where id = $1 and workspace_id = $2 for update', [contentId, ws])).rows[0];
    if (!it) throw bad('Not found', 404);
    if (!['approved', 'scheduled'].includes(it.status)) throw bad(it.status === 'publishing' ? 'This post is already being published' : `A ${it.status.replace('_', ' ')} post cannot be published`, 409);
    const adapter = pub.adapters[it.platform]; if (!adapter) throw bad(`ORBIT cannot publish to ${it.platform} yet`, 409);
    const msg = (() => { try { return adapter.compose(it.data); } catch (e) { throw bad(e.message, 409); } })();
    const cn = (await c.query('select account_id, secret_enc, status from channel_connections where workspace_id = $1 and platform = $2', [ws, it.platform])).rows[0];
    if (!cn) throw bad(`${adapter.label} is not connected. Connect it first.`, 409);
    if (cn.status !== 'connected') throw bad(`The ${adapter.label} connection needs attention. Re-check or reconnect it.`, 409);
    const secret = pub.box.open(cn.secret_enc, aad(ws, it.platform));
    await c.query("update content_items set status = 'publishing', version = version + 1 where id = $1", [it.id]);
    await c.query("insert into content_events(workspace_id, content_id, actor, from_status, to_status, note) values ($1,$2,$3,$4,'publishing',$5)", [ws, it.id, actor, it.status, 'Publishing to ' + adapter.label]);
    return { adapter, platform: it.platform, conn: { accountId: cn.account_id, secret }, msg };
  });
}

// Step 2: record what the platform said. Posted only with a platform id; refused -> failed; no usable answer -> stays publishing.
export async function finish({ db, ws, contentId, actor, platform, outcome }) {
  return db.asPublisher(async c => {
    if (outcome.postId) {
      await c.query("update content_items set status = 'posted', platform_post_id = $1, version = version + 1 where id = $2 and workspace_id = $3 and status = 'publishing'", [outcome.postId, contentId, ws]);
      await c.query("insert into content_events(workspace_id, content_id, actor, from_status, to_status, note) values ($1,$2,$3,'publishing','posted',$4)", [ws, contentId, actor, 'Published by ORBIT. Platform post id ' + outcome.postId]);
      return;
    }
    if (outcome.kind === 'unknown') {
      await c.query("insert into content_events(workspace_id, content_id, actor, from_status, to_status, note) values ($1,$2,$3,'publishing','publishing',$4)", [ws, contentId, actor, note('Outcome unknown: ' + outcome.message + '. Check the Page, then resolve.')]);
      return;
    }
    await c.query("update content_items set status = 'failed', version = version + 1 where id = $1 and workspace_id = $2 and status = 'publishing'", [contentId, ws]);
    await c.query("insert into content_events(workspace_id, content_id, actor, from_status, to_status, note) values ($1,$2,$3,'publishing','failed',$4)", [ws, contentId, actor, note('Not posted: ' + outcome.message)]);
    if (outcome.kind === 'auth') await c.query("update channel_connections set status = 'failed' where workspace_id = $1 and platform = $2", [ws, platform]);
  });
}

// Resolve a post stuck in `publishing` (the platform gave no usable answer, or the server stopped midway).
// A person says what happened; "posted" must be proven by asking the platform for that post id.
export async function resolve({ db, ws, contentId, actor, pub, outcome, postId }) {
  const ctx = await db.asPublisher(async c => {
    const it = (await c.query('select platform, status from content_items where id = $1 and workspace_id = $2', [contentId, ws])).rows[0];
    if (!it) throw bad('Not found', 404);
    if (it.status !== 'publishing') throw bad('Only a post that is stuck publishing can be resolved', 409);
    const cn = (await c.query('select account_id, secret_enc from channel_connections where workspace_id = $1 and platform = $2', [ws, it.platform])).rows[0];
    return { platform: it.platform, cn };
  });
  if (outcome === 'not_posted') {
    await db.asPublisher(async c => {
      const r = await c.query("update content_items set status = 'failed', version = version + 1 where id = $1 and workspace_id = $2 and status = 'publishing' returning id", [contentId, ws]);
      if (!r.rowCount) throw bad('The post changed. Reload it.', 409);
      await c.query("insert into content_events(workspace_id, content_id, actor, from_status, to_status, note) values ($1,$2,$3,'publishing','failed','Resolved by a person: not posted (they checked the Page)')", [ws, contentId, actor]);
    });
    return { status: 'failed' };
  }
  if (outcome !== 'posted') throw bad('outcome must be posted or not_posted');
  const id = String(postId ?? '').trim(); if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw bad('Enter the platform post id (letters, digits, _ -)');
  if (!ctx.cn) throw bad('The channel is no longer connected, so the post cannot be checked. Reconnect it first.', 409);
  const adapter = pub.adapters[ctx.platform]; let real;
  try { real = await adapter.exists({ accountId: ctx.cn.account_id, secret: pub.box.open(ctx.cn.secret_enc, aad(ws, ctx.platform)) }, id); }
  catch (e) { if (e instanceof PublishError) throw bad(e.kind === 'unknown' ? 'The platform could not be reached. Try again.' : 'The platform refused the check: ' + e.message, e.kind === 'unknown' ? 502 : 409); throw e; }
  if (!real) throw bad('The platform does not show that post on this account', 409);
  await db.asPublisher(async c => {
    let r; try { r = await c.query("update content_items set status = 'posted', platform_post_id = $1, version = version + 1 where id = $2 and workspace_id = $3 and status = 'publishing' returning id", [id, contentId, ws]); }
    catch (e) { if (e.code === '23505') throw bad('That platform post id already belongs to another post', 409); throw e; }
    if (!r.rowCount) throw bad('The post changed. Reload it.', 409);
    await c.query("insert into content_events(workspace_id, content_id, actor, from_status, to_status, note) values ($1,$2,$3,'publishing','posted',$4)", [ws, contentId, actor, 'Resolved by a person; the platform confirms post id ' + id]);
  });
  return { status: 'posted', platform_post_id: id };
}
