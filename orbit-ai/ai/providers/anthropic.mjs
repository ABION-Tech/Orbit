export function anthropic({ apiKey, model, baseUrl = 'https://api.anthropic.com', timeoutMs = 120000 }) {
  return {
    name: 'anthropic', model,
    async complete({ system, user, maxTokens = 6000, temperature = 0.7, onUsage }) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const r = await fetch(baseUrl.replace(/\/$/, '') + '/v1/messages', {
          method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({ model, max_tokens: maxTokens, temperature, system, messages: [{ role: 'user', content: user }] }),
        });
        if (!r.ok) throw new Error(`anthropic returned ${r.status}: ${(await r.text()).slice(0, 300)}`);
        const j = await r.json();
        const text = (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
        if (!text) throw new Error('anthropic returned no text');
        if (j.usage && onUsage) onUsage({ in: j.usage.input_tokens, out: j.usage.output_tokens });
        return text;
      } catch (e) {
        if (e.name === 'AbortError') throw new Error(`anthropic timed out after ${timeoutMs / 1000}s`);
        throw e;
      } finally { clearTimeout(t); }
    },
  };
}
