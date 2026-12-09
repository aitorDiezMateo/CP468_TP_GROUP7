// Minimal chat client for OpenAI-compatible providers (Gemini, OpenRouter) and Anthropic (Claude),
// used by experiments that call an LLM directly from Node (without n8n). Keys are read from .env and never logged.
//
// chat({ provider, model, messages, schema, reasoningEffort, maxTokens }) resolves to
//   { text, totalTokens, promptTokens, completionTokens, latencyMs, requests, finishReason, error }
// It retries on HTTP 429 and 5xx with a growing wait, and never throws: failures come back in `error`
// (with `rateLimited: true` when the provider kept answering 429).
const fs = require('fs');
const path = require('path');
const { ROOT } = require('./paths');
const { sleep } = require('./webhook');

/** Reads .env (KEY=VALUE per line); values already in process.env win. */
function loadEnv() {
  const env = {};
  const file = path.join(ROOT, '.env');
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2];
    }
  }
  return { ...env, ...process.env };
}

function defaultProvider(env = loadEnv()) {
  return (env.LLM_PROVIDER || 'openrouter').toLowerCase();
}

function providerConfig(provider, env = loadEnv()) {
  if (provider === 'gemini') {
    const base = env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/';
    return { kind: 'openai', url: base.replace(/\/?$/, '/') + 'chat/completions', key: env.GEMINI_API_KEY, model: env.GEMINI_MODEL };
  }
  if (provider === 'openrouter') {
    return { kind: 'openai', url: 'https://openrouter.ai/api/v1/chat/completions', key: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL };
  }
  if (provider === 'anthropic') {
    return {
      kind: 'anthropic',
      url: 'https://api.anthropic.com/v1/messages',
      key: env.ANTHROPIC_API_KEY,
      model: env.ANTHROPIC_MODEL || 'claude-3-5-haiku-latest'
    };
  }
  throw new Error('Unknown provider "' + provider + '". Use gemini, openrouter or anthropic');
}

async function chat({ provider = 'gemini', model, messages, schema, schemaName = 'answer', reasoningEffort, maxTokens = 4000,
  temperature = 0, retries = 4, timeoutMs = 300000 }) {
  const cfg = providerConfig(provider);
  if (!cfg.key) return { text: '', error: 'No API key for ' + provider + ' in .env', requests: 0, latencyMs: 0 };

  let headers, body;
  if (cfg.kind === 'anthropic') {
    const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const msgs = messages.filter(m => m.role !== 'system').map(m => ({ role: m.role, content: m.content }));
    headers = {
      'Content-Type': 'application/json',
      'x-api-key': cfg.key,
      'anthropic-version': '2023-06-01'
    };
    body = { model: model || cfg.model, max_tokens: maxTokens, messages: msgs };
    if (sys) body.system = sys;
    // reasoningEffort "high" (variant B of llm-solver.js) maps to Anthropic's adaptive thinking with high effort,
    // the counterpart of Gemini's reasoning_effort (current Claude models reject the older fixed-budget form).
    if (reasoningEffort === 'high') {
      body.thinking = { type: 'adaptive' };
      body.output_config = { effort: 'high' };
    }
  } else {
    headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key };
    body = { model: model || cfg.model, messages, temperature, max_tokens: maxTokens };
    if (schema) body.response_format = { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } };
    if (reasoningEffort && provider === 'gemini') body.reasoning_effort = reasoningEffort;
  }

  const t0 = Date.now();
  let requests = 0, last = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    requests++;
    try {
      const res = await fetch(cfg.url, {
        method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs)
      });
      const raw = await res.text();
      let json = null;
      try { json = JSON.parse(raw); } catch { /* not JSON */ }
      if (cfg.kind === 'anthropic' && res.ok && Array.isArray(json?.content)) {
        const text = json.content.filter(b => b.type === 'text').map(b => b.text).join('');
        const u = json.usage ?? {};
        const promptTokens = u.input_tokens ?? 0;
        const completionTokens = u.output_tokens ?? 0;
        return {
          text, finishReason: json.stop_reason, model: json.model || body.model,
          totalTokens: promptTokens + completionTokens, promptTokens, completionTokens,
          latencyMs: Date.now() - t0, requests
        };
      }
      if (cfg.kind === 'openai' && res.ok && json?.choices?.[0]) {
        const u = json.usage ?? {};
        return {
          text: json.choices[0].message?.content ?? '', finishReason: json.choices[0].finish_reason,
          model: json.model || body.model,
          totalTokens: u.total_tokens ?? 0, promptTokens: u.prompt_tokens ?? 0, completionTokens: u.completion_tokens ?? 0,
          latencyMs: Date.now() - t0, requests
        };
      }
      const msg = (Array.isArray(json) ? json[0] : json)?.error?.message ?? raw.slice(0, 160);
      last = 'HTTP ' + res.status + ' ' + String(msg).replace(/\s+/g, ' ').slice(0, 160);
      if (res.status === 429 || res.status >= 500) {
        const wait = Math.min(60000, 3000 * 2 ** attempt, Number(res.headers.get('retry-after') || 0) * 1000 || Infinity);
        if (attempt < retries) { await sleep(wait); continue; }
        return { text: '', error: last, rateLimited: res.status === 429, requests, latencyMs: Date.now() - t0 };
      }
      return { text: '', error: last, requests, latencyMs: Date.now() - t0 };
    } catch (e) {
      last = String(e.message || e).slice(0, 160);
      if (attempt < retries) { await sleep(3000 * 2 ** attempt); continue; }
      return { text: '', error: last, requests, latencyMs: Date.now() - t0 };
    }
  }
  return { text: '', error: last, requests, latencyMs: Date.now() - t0 };
}

module.exports = { loadEnv, defaultProvider, providerConfig, chat };
