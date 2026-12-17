// Applies db/migrations/*.sql in order, once each. Usage: DATABASE_URL=... node server/migrate.mjs [--local]
// --local first runs db/local/bootstrap.sql (plain Postgres only; do NOT use on Supabase).
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export async function migrate(url, { local = false } = {}) {
  const { default: pg } = await import('pg'); const c = new pg.Client({ connectionString: url }); await c.connect();
  try {
    if (local) await c.query(fs.readFileSync(path.join(root, 'db/local/bootstrap.sql'), 'utf8'));
    await c.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await c.query('select name from schema_migrations')).rows.map(r => r.name)), ran = [];
    for (const f of fs.readdirSync(path.join(root, 'db/migrations')).filter(f => f.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      await c.query('begin'); try { await c.query(fs.readFileSync(path.join(root, 'db/migrations', f), 'utf8')); await c.query('insert into schema_migrations(name) values ($1)', [f]); await c.query('commit'); ran.push(f); } catch (e) { await c.query('rollback'); throw new Error(f + ': ' + e.message); }
    }
    return ran;
  } finally { await c.end(); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set'); process.exit(1); }
  migrate(process.env.DATABASE_URL, { local: process.argv.includes('--local') }).then(r => console.log(r.length ? 'applied: ' + r.join(', ') : 'nothing to apply'), e => { console.error(e.message); process.exit(1); });
}
