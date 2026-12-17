// Runs one AI action as a recorded task: start (permission + monthly cap) -> call the provider -> finish (done or failed, with tokens).
// A task is "done" only after the provider answered and the reply passed validation in ai/tasks.mjs.
import { weekPlan, qaCheck } from '../ai/tasks.mjs';
import { verifiedFacts, profileRecords } from '../ai/knowledge.mjs';
import { growthPlan } from '../ai/growth.mjs';
const KINDS = {
  'growth-plan': { kind: 'growth_plan', run: growthPlan, prepare: prepareGrowth, after: savePlan, wrap: () => ({ saved: true }), summarize: p => ({ strategies: p.strategies.length }) },
  'week-plan': { kind: 'week_plan', run: weekPlan, prepare: prepareKnowledge, wrap: out => out, summarize: out => ({ posts: out.posts.length }) },
  'qa': { kind: 'qa', run: qaCheck, prepare: prepareQa, after: recordQa, wrap: results => ({ results }), summarize: r => ({ checked: r.length, approve: r.filter(x => x.verdict === 'approve').length, revise: r.filter(x => x.verdict === 'revise').length }) },
};
// QA of saved posts: the server reads the posts itself (not the browser's copy), so the result belongs to the saved wording.
// Only the server decides which Knowledge the AI sees: verified records of this workspace. Whatever the browser sent as "knowledge" is replaced.
export async function loadFacts({ db, userId, ws }) {
  const rows = (await db.asUser(userId, c => c.query("select kind, body, source, verification from knowledge_records where workspace_id = $1 and verification = 'verified' order by created_at desc limit 100", [ws]))).rows;
  const p = (await db.asUser(userId, c => c.query('select data from business_profiles where workspace_id = $1 and verified_version = version', [ws]))).rows[0];
  const profile = verifiedFacts(profileRecords(p?.data), { maxFacts: 15, maxChars: 2500 });   // its own share, so neither source crowds out the other
  return [...profile, ...verifiedFacts(rows, { maxFacts: 40 - profile.length, maxChars: 6000 - JSON.stringify(profile).length })];
}
async function prepareKnowledge({ db, userId, ws, input }) {
  const facts = await loadFacts({ db, userId, ws });
  return { facts, input: { ...input, knowledge: facts } };
}
async function prepareGrowth(args) {
  const ctx = await prepareKnowledge(args);
  if (!ctx.facts.some(f => f.source === 'Business profile')) throw Object.assign(new Error('Verify the Business profile first'), { status: 409 });
  return ctx;
}
async function savePlan({ db, userId, ws, out }) {
  await db.asUser(userId, c => c.query('insert into growth_plans(workspace_id, data) values ($1,$2) on conflict (workspace_id) do update set data = excluded.data', [ws, out]));
}
async function prepareQa({ db, userId, ws, input }) {
  const facts = await loadFacts({ db, userId, ws });
  if (input.content_ids === undefined) return { facts, input: { ...input, knowledge: facts } };   // plain text check, nothing recorded
  const ids = Array.isArray(input.content_ids) ? [...new Set(input.content_ids.map(String))] : [];
  if (!ids.length || ids.length > 14) throw Object.assign(new Error('Choose between 1 and 14 posts'), { status: 400 });
  const rows = (await db.asUser(userId, c => c.query('select id, platform, version, data from content_items where workspace_id = $1 and id = any($2::uuid[])', [ws, ids]))).rows;
  if (rows.length !== ids.length) throw Object.assign(new Error('One of those posts was not found'), { status: 404 });
  const rows2 = ids.map(id => rows.find(r => r.id === id));
  return { rows: rows2, facts, input: { ...input, knowledge: facts, posts: rows2.map(r => ({ platform: r.platform, caption: r.data.caption, cta: r.data.cta, hashtags: r.data.tags, brief: r.data.brief })) } };
}
async function recordQa({ db, userId, task, out, ctx }) {
  if (!ctx || !ctx.rows) return;
  await db.asUser(userId, async c => { for (let i = 0; i < ctx.rows.length; i++) await c.query('select record_qa($1,$2,$3,$4,$5,$6)', [ctx.rows[i].id, task, ctx.rows[i].version, out[i].verdict, out[i].score, JSON.stringify(out[i].issues)]); });
}
export const isAiTask = name => Object.hasOwn(KINDS, name);

// Wraps a provider so token use is counted. Uses the provider's own numbers when it reports them, else ~4 characters per token (flagged as estimated).
export function metered(provider) {
  const t = { in: 0, out: 0, estimated: false };
  return { name: provider.name, model: provider.model, usage: t, async complete(o) {
    let got = false; const out = await provider.complete({ ...o, onUsage: u => { got = true; t.in += u.in || 0; t.out += u.out || 0; } });
    if (!got) { t.estimated = true; t.in += Math.ceil(((o.system || '').length + (o.user || '').length) / 4); t.out += Math.ceil(String(out).length / 4); }
    return out; } };
}

export async function runAiTask({ db, userId, ws, name, input, provider }) {
  const k = KINDS[name];
  const id = (await db.asUser(userId, c => c.query('select start_ai_task($1, $2) as id', [ws, k.kind]))).rows[0].id;     // own transaction: the row exists even if the AI call fails
  const m = metered(provider), fin = (status, error, summary) => db.asUser(userId, c => c.query('select finish_ai_task($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, status, provider.name, provider.model || null, m.usage.in, m.usage.out, m.usage.estimated, error || null, summary ? JSON.stringify(summary) : null]));
  let out;
  let ctx = null;
  try { ctx = k.prepare ? await k.prepare({ db, userId, ws, input }) : null; out = await k.run(m, ctx ? ctx.input : input); if (k.after) await k.after({ db, userId, ws, task: id, out, ctx }); }
  catch (e) { await fin('failed', e.message).catch(() => {}); throw e; }
  const wrapped = k.wrap(out); await fin('done', null, k.summarize(out));
  return { ...wrapped, recorded: !!(ctx && ctx.rows && k.after), knowledge_used: ctx && ctx.facts ? ctx.facts.length : 0, provider: provider.name, model: provider.model, task_id: id, tokens: { in: m.usage.in, out: m.usage.out, estimated: m.usage.estimated } };
}

export async function aiUsage(c, ws) {
  const cap = (await c.query('select ai_monthly_token_cap as cap from workspaces where id = $1', [ws])).rows[0]; if (!cap) return null;
  const u = (await c.query("select coalesce(sum(coalesce(tokens_in,0)+coalesce(tokens_out,0)),0)::int as used, count(*)::int as tasks from ai_tasks where workspace_id = $1 and created_at >= date_trunc('month', now())", [ws])).rows[0];
  const recent = (await c.query('select id, kind, status, provider, model, tokens_in, tokens_out, tokens_estimated, error, summary, created_at, finished_at from ai_tasks where workspace_id = $1 order by created_at desc limit 20', [ws])).rows;
  return { cap: cap.cap, used: u.used, tasks_this_month: u.tasks, recent };
}
