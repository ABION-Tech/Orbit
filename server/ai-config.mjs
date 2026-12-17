import { createConfiguredProvider, getProvider } from '../ai/registry.mjs';

export const aiAad = ws => String(ws) + ':ai-provider:v1';

export async function resolveWorkspaceAiProvider({ db, ws, box }) {
  const row = (await db.asPublisher(c => c.query(
    'select provider, model, base_url, api_key_enc, enabled from workspace_ai_config where workspace_id = $1',
    [ws]
  ))).rows[0];
  if (row?.enabled) {
    if (!row.api_key_enc) throw Object.assign(new Error('Add an API key in Settings before running AI tasks'), { status: 503 });
    if (!box?.configured) throw Object.assign(new Error('Encrypted AI credential storage is not configured on this server'), { status: 503 });
    const apiKey = box.open(row.api_key_enc, aiAad(ws));
    return createConfiguredProvider({ provider: row.provider, model: row.model, baseUrl: row.base_url, apiKey });
  }
  try { return getProvider(); }
  catch { throw Object.assign(new Error('AI is disabled for this workspace. Enable a provider in Settings.'), { status: 503 }); }
}
