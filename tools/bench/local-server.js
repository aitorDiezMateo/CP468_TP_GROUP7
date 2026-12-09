// Serves the workflow's webhook from the local Code nodes, so the benchmarks can run without Docker or n8n.
// It answers POST /webhook/map-colouring with the same JSON the workflow returns (format "json").
// Anything that needs the LLM answers HTTP 400 with an explanation (see local-run.js).
// The results are the same as in n8n, because both execute the same files in src/nodes/.
//
// Usage: node tools/bench/local-server.js [--port 5678] [--allow-llm] [--provider anthropic|openrouter|gemini]
//   then, in another terminal: node tools/bench/benchmark.js --solvers basic,optimized
const http = require('http');
const { parseArgs } = require('util');
const { run, runAsync } = require('./local-run');

const { values: opt } = parseArgs({ options: {
  port: { type: 'string', default: '5678' },
  'allow-llm': { type: 'boolean', default: false },
  provider: { type: 'string', default: '' }
}});

const server = http.createServer((req, res) => {
  const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (req.method === 'GET' && req.url === '/healthz') return reply(200, { status: 'ok' });
  if (req.method !== 'POST' || req.url !== '/webhook/map-colouring') return reply(404, { message: 'Not found' });
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', async () => {
    try {
      const payload = { format: 'json', ...JSON.parse(raw) };
      const out = opt['allow-llm']
        ? await runAsync(payload, { llmProvider: opt.provider || undefined })
        : run(payload);
      reply(200, out);
    } catch (e) {
      reply(400, { message: e.message });
    }
  });
});
server.listen(Number(opt.port), () => console.log('Local webhook on http://localhost:' + opt.port + '/webhook/map-colouring' + (opt['allow-llm'] ? ' (LLM enabled)' : '')));
