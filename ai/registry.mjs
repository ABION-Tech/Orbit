// ONE place to choose the AI. Switch with env vars only, no code change:
//   AI_PROVIDER = nvidia | anthropic | openai | custom | mock
//   AI_MODEL    = optional model override
// Add a new provider = add one entry below.
import { openaiCompat } from './providers/openai-compat.mjs';
import { anthropic } from './providers/anthropic.mjs';
import { mock } from './providers/mock.mjs';

const env = process.env;
const extra = () => { try { return env.AI_EXTRA_JSON ? JSON.parse(env.AI_EXTRA_JSON) : {}; } catch { throw new Error('AI_EXTRA_JSON is not valid JSON'); } };

export const PROVIDERS = {
  nvidia: () => openaiCompat({ name: 'nvidia', baseUrl: env.AI_BASE_URL || 'https://integrate.api.nvidia.com/v1', apiKey: env.NVIDIA_API_KEY,
    model: env.AI_MODEL || 'nvidia/nemotron-3-super-120b-a12b', extraBody: extra() }),
  openai: () => openaiCompat({ name: 'openai', baseUrl: env.AI_BASE_URL || 'https://api.openai.com/v1', apiKey: env.OPENAI_API_KEY, model: env.AI_MODEL || '', extraBody: extra() }),
  custom: () => openaiCompat({ name: 'custom', baseUrl: env.AI_BASE_URL, apiKey: env.AI_API_KEY, model: env.AI_MODEL, extraBody: extra() }),
  anthropic: () => anthropic({ apiKey: env.ANTHROPIC_API_KEY, model: env.AI_MODEL || '', baseUrl: env.AI_BASE_URL || undefined }),
  mock: () => mock(),
};
const KEYS = { nvidia: 'NVIDIA_API_KEY', openai: 'OPENAI_API_KEY', custom: 'AI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', mock: null };

export function status() {
  const id = (env.AI_PROVIDER || 'nvidia').toLowerCase();
  if (!PROVIDERS[id]) return { ok: false, provider: id, error: `Unknown AI_PROVIDER "${id}". Use: ${Object.keys(PROVIDERS).join(', ')}` };
  const k = KEYS[id];
  if (k && !env[k]) return { ok: false, provider: id, error: `${k} is not set` };
  try { const p = PROVIDERS[id](); if (!p.model && id !== 'mock') return { ok: false, provider: id, error: 'AI_MODEL is not set for this provider' }; return { ok: true, provider: p.name, model: p.model }; }
  catch (e) { return { ok: false, provider: id, error: e.message }; }
}
export function getProvider() { const s = status(); if (!s.ok) throw new Error(s.error); return PROVIDERS[(env.AI_PROVIDER || 'nvidia').toLowerCase()](); }

// Build a provider from workspace-scoped settings. Credentials are supplied only by the server.
export function createConfiguredProvider({ provider, apiKey, model, baseUrl }) {
  const id = String(provider || '').toLowerCase();
  const m = String(model || '').trim();
  const key = String(apiKey || '').trim();
  if (!['nvidia', 'openai', 'anthropic', 'custom'].includes(id)) throw new Error('Choose a supported AI provider');
  if (!m) throw new Error('Model is required');
  if (!key) throw new Error('API key is required');
  let endpoint = String(baseUrl || '').trim();
  if (id === 'nvidia') endpoint ||= 'https://integrate.api.nvidia.com/v1';
  if (id === 'openai') endpoint ||= 'https://api.openai.com/v1';
  if (id === 'anthropic') endpoint ||= 'https://api.anthropic.com';
  if (id === 'custom' && !endpoint) throw new Error('Custom API endpoint is required');
  const u = new URL(endpoint);
  if (u.protocol !== 'https:' || u.username || u.password || u.hash) throw new Error('Use a valid HTTPS API endpoint without embedded credentials or a fragment');
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      /^(127\.|10\.|192\.168\.|169\.254\.)/.test(host) || host === '::1' || host === '0.0.0.0' ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)) throw new Error('Private or local network endpoints are not allowed');
  if (id === 'anthropic') return anthropic({ apiKey: key, model: m, baseUrl: endpoint });
  return openaiCompat({ name: id, baseUrl: endpoint, apiKey: key, model: m });
}

