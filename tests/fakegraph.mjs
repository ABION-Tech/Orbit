// A fake Facebook Graph API for tests. Real HTTP on localhost, so the adapter's real request code runs.
// Behaviour is set per test with g.mode. It records every request so tests can check what was sent.
import http from 'node:http';
export async function fakeGraph() {
  const g = { mode: 'ok', reqs: [], posts: new Set(), delayMs: 0, next: 1 };
  g.server = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c);
    req.on('end', async () => {
      const u = new URL(req.url, 'http://x'), parts = u.pathname.split('/').filter(Boolean);   // /v21.0/<id>[/feed]
      const r = { method: req.method, id: parts[1], edge: parts[2] || '', auth: req.headers.authorization || '', query: Object.fromEntries(u.searchParams), form: Object.fromEntries(new URLSearchParams(body)), url: req.url };
      g.reqs.push(r);
      const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (g.delayMs) await new Promise(k => setTimeout(k, g.delayMs));
      if (g.mode === 'auth') return json(401, { error: { message: 'Error validating access token: Session has expired', type: 'OAuthException', code: 190 } });
      if (!/^Bearer good-token-\d+$/.test(r.auth) && g.mode !== 'any-token') return json(400, { error: { message: 'Invalid OAuth access token', type: 'OAuthException', code: 190 } });
      if (g.mode === 'error500' && req.method === 'GET') return json(500, { error: { message: 'down', code: 2 } });
      if (req.method === 'GET' && !r.edge && /^\d+$/.test(r.id)) return json(200, { id: g.mode === 'wrong-page' ? '999999' : r.id, name: 'Acme Bakery' });
      if (req.method === 'GET' && /^\d+_\d+$/.test(r.id)) return g.posts.has(r.id) ? json(200, { id: r.id }) : json(400, { error: { message: 'Unsupported get request. Object does not exist', type: 'GraphMethodException', code: 100 } });
      if (req.method === 'POST' && r.edge === 'feed') {
        if (g.mode === 'refuse') return json(400, { error: { message: '(#200) Requires pages_manage_posts permission', type: 'OAuthException', code: 200 } });
        if (g.mode === 'error500') return json(500, { error: { message: 'An unknown error occurred', code: 2 } });
        if (g.mode === 'noid') return json(200, { ok: true });
        const id = r.id + '_' + (1000 + g.next++); if (g.mode === 'ok' || g.mode === 'any-token') g.posts.add(id);
        if (g.mode === 'lost') { g.posts.add(id); return json(500, { error: { message: 'Temporary error', code: 2 } }); }   // posted for real, but the answer says error
        return json(200, { id });
      }
      json(404, { error: { message: 'unknown', code: 100 } });
    });
  });
  await new Promise(r => g.server.listen(0, '127.0.0.1', r));
  g.base = 'http://127.0.0.1:' + g.server.address().port; g.close = () => new Promise(r => { g.server.closeAllConnections?.(); g.server.close(r); });
  return g;
}
