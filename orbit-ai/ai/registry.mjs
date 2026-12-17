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
