// One small client for every OpenAI-compatible AI: Grok (xAI), OpenAI, Ollama, vLLM...
// Plus a scripted "mock" brain used by `npm run selftest` (spends no tokens).
import { createMockLlm } from './llm-mock.js';

const RETRY_STATUS = new Set([408, 409, 429, 500, 502, 503, 504]);

export async function createLlm(ai, { log = () => {} } = {}) {
  if (ai.provider === 'mock') return createMockLlm();
  if (!ai.baseUrl) throw new Error('No base URL for the AI. For provider=custom set SUPERQA_BASE_URL in .env');
  if (ai.keyEnv && !ai.apiKey) throw new Error(`No API key. Add ${ai.keyEnv}=... to app/.env (copy .env.example)`);

  const headers = { 'Content-Type': 'application/json' };
  if (ai.apiKey) headers.Authorization = `Bearer ${ai.apiKey}`;

  const model = ai.model || (await pickModel(ai.baseUrl, headers));
  log(`AI: ${ai.label}, model ${model}`);

  return {
    model,
    async chat({ messages, tools, signal }) {
      const body = JSON.stringify({ model, messages, tools, tool_choice: 'auto' });
      let lastErr;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await sleep([0, 2000, 5000, 12000][attempt], signal);
        let res;
        try {
          res = await fetch(`${ai.baseUrl}/chat/completions`, {
            method: 'POST', headers, body,
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(180000)]) : AbortSignal.timeout(180000),
          });
        } catch (e) {
          if (signal?.aborted) throw e;
          lastErr = e; continue; // network blip: retry
        }
        if (res.ok) {
          const data = await res.json();
          const msg = data.choices?.[0]?.message;
          if (!msg) throw new Error(`AI returned no message: ${JSON.stringify(data).slice(0, 300)}`);
          return { message: msg, usage: data.usage || {} };
        }
        const text = (await res.text()).slice(0, 600);
        lastErr = new Error(`AI request failed (${res.status}): ${text}`);
        if (!RETRY_STATUS.has(res.status)) throw lastErr;
      }
      throw lastErr;
    },
  };
}

// Lists models on the account (free call). Used by doctor and by auto model choice.
export async function listModels(baseUrl, apiKey) {
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const res = await fetch(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Could not list models (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return (data.data || data.models || []).map((m) => m.id || m.name).filter(Boolean);
}

// Picks the newest text/chat model, skipping image, video, voice and embedding models.
export function chooseModel(ids) {
  const chat = ids.filter((id) => !/image|imagine|vision|video|embed|tts|voice|audio|whisper|moderation/i.test(id));
  const pool = chat.length ? chat : ids;
  const version = (id) => (id.match(/\d+(\.\d+)?/g) || ['0']).map(Number);
  return [...pool].sort((a, b) => {
    const va = version(a), vb = version(b);
    for (let i = 0; i < Math.max(va.length, vb.length); i++) {
      if ((vb[i] || 0) !== (va[i] || 0)) return (vb[i] || 0) - (va[i] || 0);
    }
    return a.length - b.length; // shorter name = usually the main alias
  })[0];
}

async function pickModel(baseUrl, headers) {
  const ids = await listModels(baseUrl, headers.Authorization?.slice(7));
  if (!ids.length) throw new Error('The AI account lists no models. Set SUPERQA_MODEL in .env');
  return chooseModel(ids);
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
  });
}
