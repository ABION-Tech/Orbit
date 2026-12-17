// Smoke test of a deployed app. Usage: BASE_URL=https://your-app.vercel.app node scripts/verify-deploy.mjs
// Checks only what is observable from outside. A deployment is not "done" until every line says ok.
const base = (process.env.BASE_URL || '').replace(/\/$/, ''); if (!base) { console.error('BASE_URL is not set'); process.exit(1); }
let fails = 0; const get = (p, o) => fetch(base + p, o).then(async r => ({ status: r.status, text: await r.text() }));
const check = async (name, fn) => { try { const m = await fn(); console.log('ok   ' + name + (m ? '  (' + m + ')' : '')); } catch (e) { fails++; console.log('FAIL ' + name + ': ' + e.message); } };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'expected'} ${b}, got ${a}`); };
await check('dashboard is served', async () => { const r = await get('/'); eq(r.status, 200, 'status'); if (!/<div id="root">/.test(r.text)) throw new Error('not the ORBIT page'); });
await check('health: server, database and sign-in secret configured', async () => { const r = await get('/api/health?deep=1'); const j = JSON.parse(r.text); eq(r.status, 200, 'status'); eq(j.db, 'ok', 'db'); eq(j.auth, 'configured', 'auth'); return 'v' + j.version + ', publishing storage ' + (j.channels === 'configured' ? 'configured' : 'NOT set: no channel can be connected'); });
await check('AI provider is ready and is not the mock', async () => { const j = JSON.parse((await get('/api/ai/status')).text); if (!j.ok) throw new Error(j.error); if (j.provider === 'mock') throw new Error('mock provider in production'); return j.provider + '/' + j.model; });
await check('no integration is claimed as connected', async () => { const j = JSON.parse((await get('/api/integrations')).text); if (j.channels.some(c => c.connected)) throw new Error('a channel reports connected; confirm it was really verified'); });
await check('workspace API refuses requests without sign-in', async () => eq((await get('/api/workspaces')).status, 401, 'status'));
await check('workspace API refuses a forged token', async () => eq((await get('/api/workspaces', { headers: { authorization: 'Bearer a.b.c' } })).status, 401, 'status'));
await check('unknown route returns 404 json', async () => eq((await get('/api/nope')).status, 404, 'status'));
if (process.env.TEST_TOKEN) await check('real signed-in user can list workspaces (TEST_TOKEN)', async () => { const r = await get('/api/workspaces', { headers: { authorization: 'Bearer ' + process.env.TEST_TOKEN } }); eq(r.status, 200, 'status'); });
console.log(fails ? `\n${fails} FAILED` : '\nall checks passed'); process.exit(fails ? 1 : 0);
