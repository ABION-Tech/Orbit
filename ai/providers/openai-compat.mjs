// Any server that speaks POST {baseUrl}/chat/completions (NVIDIA hosted, NIM self-hosted, OpenAI, vLLM, Ollama...).
export function openaiCompat({ name, baseUrl, apiKey, model, extraBody = {}, timeoutMs = 120000 }) {
  return {
    name, model,
    async complete({ system, user, maxTokens = 6000, temperature = 0.7, onUsage }) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const r = await fetch(baseUrl.replace(/\/$/, '') + '/chat/completions', {
          method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
          body: JSON.stringify({ model, temperature, max_tokens: maxTokens, stream: false,
            messages: [{ role: 'system', content: system }, { role: 'user', content: user }], ...extraBody }),
        });
        if (!r.ok) throw new Error(`${name} returned ${r.status}: ${(await r.text()).slice(0, 300)}`);
        const j = await r.json();
        const m = j.choices?.[0]?.message || {};
        if (!m.content) throw new Error(`${name} returned no content` + (m.reasoning_content ? ' (only reasoning text; raise max tokens or turn thinking off)' : ''));
        if (j.usage && onUsage) onUsage({ in: j.usage.prompt_tokens, out: j.usage.completion_tokens });
        return m.content;
      } catch (e) {
        if (e.name === 'AbortError') throw new Error(`${name} timed out after ${timeoutMs / 1000}s`);
        throw e;
      } finally { clearTimeout(t); }
    },
  };
}
