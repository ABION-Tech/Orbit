// Shows which settings are present. Never prints values. Usage: node scripts/check-env.mjs
const need = [['DATABASE_URL', 'Postgres connection (Supabase: pooler URL, transaction mode)'], ['SUPABASE_URL', 'Supabase project URL used to verify access tokens'], ['SUPABASE_PUBLISHABLE_KEY', 'Supabase publishable API key used for Auth verification'], ['AI_PROVIDER', 'nvidia | anthropic | openai | custom | mock'], ['TRUST_PROXY', 'Set to 1 behind Vercel so rate limits see the real client']];
const keys = { nvidia: 'NVIDIA_API_KEY', anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', custom: 'AI_API_KEY' };
let bad = 0;
for (const [k, d] of need) { const ok = !!process.env[k]; if (!ok && k !== 'TRUST_PROXY') bad++; console.log((ok ? 'set     ' : 'MISSING ') + k.padEnd(18) + d); }
const p = (process.env.AI_PROVIDER || 'nvidia').toLowerCase(), k = keys[p];
if (k) { const ok = !!process.env[k]; if (!ok) bad++; console.log((ok ? 'set     ' : 'MISSING ') + k.padEnd(18) + 'API key for ' + p); }
for (const [k, d] of [['RESEND_API_KEY', 'Resend key for invite emails'], ['MAIL_FROM', 'Sender on a domain verified in Resend'], ['APP_URL', 'Public https address of the app (invite links)']]) console.log((process.env[k] ? 'set     ' : 'not set ') + k.padEnd(18) + d + ' (optional: without all three, invite links are shown on screen instead of emailed)');
console.log((process.env.CHANNEL_SECRET_KEY ? 'set     ' : 'not set ') + 'CHANNEL_SECRET_KEY'.padEnd(19) + 'Encrypts stored channel credentials (optional: without it, no channel can be connected and nothing can be published). 32 random bytes, base64.');
if (p === 'mock') console.log('WARNING AI_PROVIDER=mock returns fake output. Do not use in production.');
console.log(bad ? `\n${bad} missing` : '\nall required settings present'); process.exit(bad ? 1 : 0);
