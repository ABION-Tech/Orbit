// ORBIT server. No dependencies (Node 18+). Run: node server.mjs
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { fileURLToPath } from 'node:url';
import { status, getProvider } from './ai/registry.mjs'; import { weekPlan, qaCheck } from './ai/tasks.mjs'; import { runAiTask, isAiTask, aiUsage } from './server/ai-run.mjs'; import { integrationStatus } from './server/integrations.mjs'; import { verifySupabaseAccessToken, bearer } from './server/auth.mjs'; import { route } from './server/api.mjs'; import { createDb, httpError } from './server/db.mjs'; import { createMailer } from './server/mailer.mjs'; import { createPublishing } from './server/publishing.mjs'; import { resolveWorkspaceAiProvider } from './server/ai-config.mjs';
import { createNexusLinkIntent, authenticateNexusServiceRequest, inspectNexusLinkIntent, completeNexusLinkIntent, unlinkNexusIdentity, getNexusLinkStatus } from './server/nexus-integration.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
for (const f of ['.env']) { try { for (const l of fs.readFileSync(path.join(here, f), 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } } catch {} }

const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version; } catch { return 'unknown'; } })();
export const MAX_BODY = 100000;           // bytes
const WINDOW_MS = 60000, MAX_HITS = 20, MAX_TRACKED = 5000, MAX_API_HITS = 300;   // 20/min guards the AI endpoints (they cost money). The signed-in workspace API gets 300/min per user.

// Rate limiter: sliding window per client. The table is pruned so it cannot grow without bound.
export function createLimiter({ windowMs = WINDOW_MS, max = MAX_HITS, maxTracked = MAX_TRACKED } = {}) {
  const hits = new Map();
  const prune = now => { for (const [k, a] of hits) { if (!a.length || now - a[a.length - 1] >= windowMs) hits.delete(k); } };
  const limited = (key, now = Date.now()) => {
    if (hits.size >= maxTracked) { prune(now); if (hits.size >= maxTracked) hits.delete(hits.keys().next().value); } // hard cap: drop the oldest key
    const a = (hits.get(key) || []).filter(t => now - t < windowMs); a.push(now); hits.delete(key); hits.set(key, a); // re-insert keeps Map order = recency
    return a.length > max;
  };
  return { limited, prune, size: () => hits.size };
}

// Client address. Behind a proxy set TRUST_PROXY=<number of proxies>; the Nth address from the right of
// X-Forwarded-For is used. Default 0 = ignore the header (it can be forged by any caller).
export function clientKey(req, trust = +process.env.TRUST_PROXY || 0) {
  if (trust > 0) { const xs = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean); const v = xs[xs.length - trust]; if (v) return v; }
  return req.socket.remoteAddress || 'unknown';
}

const send = (res, code, obj, extra = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra }); res.end(JSON.stringify(obj)); };
const tooLarge = () => Object.assign(new Error('Request too large'), { status: 413 });

// Reads the body as bytes. Over the limit: stop collecting, discard the rest, and let the caller reply 413 (never destroy the socket).
const body = req => new Promise((ok, no) => {
  const declared = +req.headers['content-length'];
  if (declared > MAX_BODY) { req.resume(); return no(tooLarge()); }
  const chunks = []; let size = 0, over = false;
  req.on('data', c => { if (over) return; size += c.length; if (size > MAX_BODY) { over = true; chunks.length = 0; no(tooLarge()); return; } chunks.push(c); });
  req.on('end', () => { if (over) return; try { const s = Buffer.concat(chunks).toString('utf8'); ok(s ? JSON.parse(s) : {}); } catch { no(Object.assign(new Error('Bad JSON'), { status: 400 })); } });
  req.on('error', () => no(Object.assign(new Error('Request aborted'), { status: 400 })));
});

export function createApp({ page = process.env.DASHBOARD_FILE || path.join(here, 'public', 'index.html'), log = console.log, databaseUrl = process.env.DATABASE_URL, supabaseUrl = process.env.SUPABASE_URL, supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY, verifyAccessToken = token => verifySupabaseAccessToken(token, supabaseUrl, supabasePublishableKey), mail = createMailer(), publishing = createPublishing() } = {}) {
  const limiter = createLimiter(), apiLimiter = createLimiter({ max: MAX_API_HITS }); let dbp;
  const getDb = () => dbp ||= createDb(databaseUrl);
  const sweep = setInterval(() => (limiter.prune(Date.now()), apiLimiter.prune(Date.now())), 30000); sweep.unref();
  const server = http.createServer(async (req, res) => {
    const id = crypto.randomUUID().slice(0, 8), url = req.url.split('?')[0], hdr = { 'X-Request-Id': id };
    try {
      if (req.method === 'GET' && (url === '/' || url === '/index.html')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...hdr }); return res.end(fs.readFileSync(page)); }
      if (req.method === 'GET' && url === '/api/health') {      // public, no secrets. ?deep=1 also pings the database (keeps a paused-on-inactivity project awake)
        if (limiter.limited('h:' + clientKey(req))) return send(res, 429, { error: 'Too many requests' }, hdr);
        const out = { ok: true, version: VERSION, ai: status().ok, db: databaseUrl ? 'configured' : 'not_configured', mail: mail.configured ? 'configured' : 'not_configured', channels: publishing.box.configured ? 'configured' : 'not_configured', auth: supabaseUrl && supabasePublishableKey ? 'configured' : 'not_configured' };
        if (/[?&]deep=1\b/.test(req.url) && databaseUrl) { try { await (await getDb()).ping(); out.db = 'ok'; } catch (e) { out.db = 'error'; out.ok = false; log(`[${id}] health db error ${e.code || e.message}`); } }
        return send(res, out.ok ? 200 : 503, out, hdr);
      }
      if (req.method === 'GET' && url === '/api/ai/status') return send(res, 200, status(), hdr);   // never includes keys
      if (req.method === 'GET' && url === '/api/integrations') return send(res, 200, { channels: integrationStatus(publishing.available()) }, hdr);
      if (req.method === 'GET' && url === '/api/integrations/nexus/status') {
        if (!databaseUrl) return send(res, 503, { error: 'Database is not configured' }, hdr);
        const { userId } = await verifyAccessToken(bearer(req));
        if (apiLimiter.limited('nexus-link:' + userId)) return send(res, 429, { error: 'Too many requests. Wait a minute.' }, { ...hdr, 'Retry-After': '60' });
        return send(res, 200, await getNexusLinkStatus({ db: await getDb(), userId }), hdr);
      }
      if (req.method === 'POST' && url === '/api/integrations/nexus/link-intents') {
        if (!databaseUrl) return send(res, 503, { error: 'Database is not configured' }, hdr);
        const input = await body(req);
        const { userId } = await verifyAccessToken(bearer(req));
        if (apiLimiter.limited('nexus-link:' + userId)) return send(res, 429, { error: 'Too many requests. Wait a minute.' }, { ...hdr, 'Retry-After': '60' });
        const out = await createNexusLinkIntent({ db: await getDb(), userId, input });
        return send(res, 201, out, hdr);
      }
      if (url.startsWith('/api/integrations/nexus/')) {
        if (!databaseUrl) return send(res, 503, { error: 'Database is not configured' }, hdr);
        const input = req.method === 'GET' ? {} : await body(req);
        const db = await getDb();
        await authenticateNexusServiceRequest({ req, body: input, db });
        let match;
        if (req.method === 'GET' && (match = url.match(/^\/api\/integrations\/nexus\/link-intents\/([0-9a-f-]{36})$/i))) {
          return send(res, 200, await inspectNexusLinkIntent({ db, id: match[1], request: String(req.headers['x-nexus-link-request'] || '') }), hdr);
        }
        if (req.method === 'POST' && (match = url.match(/^\/api\/integrations\/nexus\/link-intents\/([0-9a-f-]{36})\/complete$/i))) {
          return send(res, 200, await completeNexusLinkIntent({ db, id: match[1], body: input }), hdr);
        }
        if (req.method === 'POST' && (match = url.match(/^\/api\/integrations\/nexus\/links\/([0-9a-f-]{36})\/revoke$/i))) {
          return send(res, 200, await unlinkNexusIdentity({ db, linkId: match[1] }), hdr);
        }
        return send(res, 404, { error: 'Not found' }, hdr);
      }
      if (req.method === 'POST' && url.startsWith('/api/ai/')) {
        if (databaseUrl) return send(res, 401, { error: 'Sign in and use your workspace to run AI tasks' }, hdr);   // with a database, AI runs only as a signed-in, recorded, capped workspace task
        if (limiter.limited(clientKey(req))) { req.resume(); return send(res, 429, { error: 'Too many requests. Wait a minute.' }, { ...hdr, 'Retry-After': '60' }); }
        const input = await body(req), p = getProvider(), t0 = Date.now();
        delete input.knowledge;                       // the open route has no workspace: nothing here may claim to be verified Knowledge
        let out;
        if (url === '/api/ai/week-plan') out = await weekPlan(p, input);
        else if (url === '/api/ai/qa') out = { results: await qaCheck(p, input) };
        else return send(res, 404, { error: 'Unknown task' }, hdr);
        log(`[${id}] ${url} ok ${p.name}/${p.model} ${Date.now() - t0}ms`);
        return send(res, 200, { ...out, provider: p.name, model: p.model }, hdr);
      }
      if (url === '/api/workspaces' || url.startsWith('/api/w/') || url === '/api/invites/accept') {
        if (!databaseUrl) return send(res, 503, { error: 'Database is not configured' }, hdr);
        const { userId, email } = await verifyAccessToken(bearer(req)); // Supabase validates its own access tokens and signing-key rotation
        if (apiLimiter.limited('u:' + userId)) { req.resume(); return send(res, 429, { error: 'Too many requests. Wait a minute.' }, { ...hdr, 'Retry-After': '60' }); }
        let ai = url.match(/^\/api\/w\/([^/]+)\/ai\/([a-z-]+)$/);
        if (req.method === 'POST' && ai && isAiTask(ai[2])) { const input = await body(req); const db = await getDb(); const provider = await resolveWorkspaceAiProvider({ db, ws: ai[1], box: publishing.box });
          let out; try { out = await runAiTask({ db, userId, ws: ai[1], name: ai[2], input, provider }); } catch (e) { throw (e.status || e.code) ? e : Object.assign(e, { status: 502 }); } log(`[${id}] ${url} ok ${out.provider}/${out.model} ${out.tokens.in + out.tokens.out} tokens`); return send(res, 200, out, hdr); }
        if (req.method === 'GET' && (ai = url.match(/^\/api\/w\/([^/]+)\/ai\/usage$/))) { const out = await (await getDb()).asUser(userId, async c => (await c.query('select is_member($1) as m', [ai[1]])).rows[0].m ? aiUsage(c, ai[1]) : null); return out ? send(res, 200, out, hdr) : send(res, 404, { error: 'Not found' }, hdr); }
        const input = req.method === 'GET' ? {} : await body(req);
        const out = await route(req.method, url, input, userId, await getDb(), email, mail, publishing);
        if (out) { if (!out[2]) return send(res, out[0], out[1], hdr); const r = await out[2](); return Array.isArray(r) ? send(res, r[0], r[1], hdr) : send(res, out[0], r, hdr); }
      }
      send(res, 404, { error: 'Not found' }, hdr);
    } catch (e) {
      if (e.code && !e.status) log(`[${id}] db error ${e.code}: ${e.message}`);
      if (!(url.startsWith('/api/ai/'))) e = httpError(e);
      log(`[${id}] ${url} error: ${e.message}`);
      send(res, e.status || 502, { error: e.message, ...(e.outcome ? { outcome: e.outcome } : {}) }, e.status === 413 ? { ...hdr, Connection: 'close' } : hdr);
    }
  });
  server.on('close', () => { clearInterval(sweep); dbp?.then(d => d.close()).catch(() => {}); });
  return { server, limiter };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const PORT = +process.env.PORT || 8787, HOST = process.env.HOST || '127.0.0.1';
  createApp().server.listen(PORT, HOST, () => { const s = status(); console.log(`ORBIT on http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}  AI: ${s.ok ? s.provider + ' / ' + s.model : 'NOT READY: ' + s.error}`); });
}
