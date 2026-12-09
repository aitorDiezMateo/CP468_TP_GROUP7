// Runs the Code nodes of the workflow outside n8n (no network, no LLM) to test the logic quickly.
// It supports everything that needs no API: the four solvers with the "mock" advisor, retries,
// and relaxation with the greedy / random / addcolor advisors. Requests that need the LLM
// (llm.advisor = "openrouter", relax.advisor = "openrouter", text descriptions) are rejected.
//
// Usage: node tools/bench/local-run.js <map.json> '<json overrides>'
// As a module: require('./local-run').run(body) returns what the workflow answers with format "json".
// For the benchmarks without n8n, see tools/bench/local-server.js.
const fs = require('fs');
const path = require('path');
const { NODES_DIR } = require('../lib/paths');
const { chat, defaultProvider, providerConfig } = require('../lib/llm-client');

const code = n => fs.readFileSync(path.join(NODES_DIR, n + '.js'), 'utf8');
const node = (n, items, named = {}) =>
  new Function('$input', '$', code(n))({ first: () => items[0], all: () => items }, name => ({ first: () => named[name] }))[0].json;

const MAX_SEARCHES = 500;   // attempts x relaxation rounds, with a wide margin

function run(body) {
  if (typeof body.description === 'string' && body.description.trim()) {
    throw new Error('Text descriptions need the LLM: run them through n8n or runAsync');
  }
  let s = node('init-csp', [{ json: { body } }]);
  for (let i = 0; i < MAX_SEARCHES; i++) {
    s = node('search-driver', [{ json: s }]);
    if (s.route === 'done') break;
    if (s.route === 'retry') continue;
    if (s.route === 'mock') {
      s = node('mock-advice', [{ json: s }]);
      continue;
    }
    if (s.route === 'dynamic') {
      s = node('dynamic-update', [{ json: s }]);
      continue;
    }
    if (s.route === 'relax') {
      s = node('relax-analysis', [{ json: s }]);
      if (s.relaxRoute === 'llm') throw new Error('The openrouter relax advisor needs n8n or runAsync');
      s = node('baseline-relax', [{ json: s }]);
      s = node('apply-relaxation', [{ json: s }]);
      continue;
    }
    throw new Error('The route "' + s.route + '" needs the LLM: run it through n8n or runAsync');
  }
  return node('format-result', [{ json: s }]);
}

async function callLlmNode(llmRequest, provider) {
  const cfg = providerConfig(provider);
  const useModel = provider === 'openrouter' ? (llmRequest.model || cfg.model) : (cfg.model || llmRequest.model);
  const res = await chat({
    provider,
    model: useModel,
    messages: llmRequest.messages,
    maxTokens: provider === 'anthropic' ? Math.max(llmRequest.max_tokens ?? 1200, 4096) : (llmRequest.max_tokens ?? 1200),
    temperature: llmRequest.temperature ?? 0
  });
  return {
    choices: res.text ? [{ message: { content: res.text } }] : [],
    usage: { total_tokens: res.totalTokens ?? 0 },
    error: res.error ? { message: res.error } : null
  };
}

async function runAsync(body, { llmProvider } = {}) {
  const provider = llmProvider || defaultProvider();
  const cfg = providerConfig(provider);
  const reqBody = {
    ...body,
    llm: {
      ...(body.llm || {}),
      model: body.llm?.model || cfg.model
    }
  };
  let initInput = { body: reqBody };
  if (typeof reqBody.description === 'string' && reqBody.description.trim()) {
    const built = node('build-parse-request', [{ json: { body: reqBody } }]);
    const apiRes = await callLlmNode(built.llmRequest, provider);
    initInput = node('parse-description', [{ json: apiRes }], { 'Build Parse Request': { json: built } });
  }
  let s = node('init-csp', [{ json: initInput }]);
  for (let i = 0; i < MAX_SEARCHES; i++) {
    s = node('search-driver', [{ json: s }]);
    if (s.route === 'done') break;
    if (s.route === 'retry') continue;
    if (s.route === 'mock') {
      s = node('mock-advice', [{ json: s }]);
      continue;
    }
    if (s.route === 'dynamic') {
      s = node('dynamic-update', [{ json: s }]);
      continue;
    }
    if (s.route === 'api') {
      const built = node('build-llm-request', [{ json: s }]);
      const apiRes = await callLlmNode(built.llmRequest, provider);
      s = node('parse-llm-advice', [{ json: apiRes }], { 'Build LLM Request': { json: built } });
      continue;
    }
    if (s.route === 'relax') {
      s = node('relax-analysis', [{ json: s }]);
      if (s.relaxRoute === 'llm') {
        const built = node('build-relax-request', [{ json: s }]);
        const apiRes = await callLlmNode(built.llmRequest, provider);
        s = node('parse-relax-advice', [{ json: apiRes }], { 'Build Relax Request': { json: built } });
      } else {
        s = node('baseline-relax', [{ json: s }]);
      }
      s = node('apply-relaxation', [{ json: s }]);
      continue;
    }
    throw new Error('Unknown route: ' + s.route);
  }
  return node('format-result', [{ json: s }]);
}
module.exports = { run, runAsync, node };

if (require.main === module) {
  const map = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const over = JSON.parse(process.argv[3] ?? '{}');
  const r = run({ ...map, format: 'json', ...over });
  console.log(JSON.stringify({ status: r.status, valid: r.valid, steps: r.steps, relaxation: r.relaxation && { ...r.relaxation, log: undefined } }, null, 1));
}
