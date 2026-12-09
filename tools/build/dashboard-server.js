// Live dashboard for the CSP solver. No dependencies: plain HTTP + Server-Sent Events.
//
//   node tools/build/dashboard-server.js        then open http://localhost:8080
//
//   GET  /               the dashboard page (dashboard.html)
//   GET  /api/instances  the instances under data/instances (name, regions, colours)
//   GET  /events         Server-Sent Events stream with everything the dashboard shows
//   POST /api/run        { instance, overrides? }  solves it with the local Code nodes (same logic as n8n,
//                        no LLM) and streams the result to every open dashboard
//   POST /update         any JSON object { type: "update", ... }: lets an external solver (n8n HTTP node,
//                        a script) push its status to the dashboard; it is forwarded as is
//
// Port: DASHBOARD_PORT (default 8080).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { catalog, loadInstance } = require('../lib/instances');
const { run } = require('../bench/local-run');

const PORT = Number(process.env.DASHBOARD_PORT || 8080);
const PAGE = path.join(__dirname, 'dashboard.html');

const clients = new Set();
function broadcast(data) {
  const msg = 'data: ' + JSON.stringify(data) + '\n\n';
  for (const res of clients) res.write(msg);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 5e6) req.destroy(); });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch (e) { reject(e); } });
  });
}

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function solve({ instance, overrides = {} }) {
  const csp = loadInstance(instance);
  // format "html" keeps the search events in the result (format "json" drops them)
  const r = run({ ...csp, ...overrides, format: 'html' });
  return {
    type: 'run',
    instance,
    solver: r.solver,
    regions: r.regions,
    edges: r.edges,
    colors: r.colors,
    status: r.status,
    valid: r.valid,
    reason: r.reason,
    steps: r.steps,
    backtracks: r.backtracks,
    attempts: r.attempts,
    dynamicUpdates: r.dynamicUpdates,
    relaxation: r.relaxation && { ...r.relaxation, log: undefined },
    assignment: r.assignment,
    // compact form: [0 = assign, 1 = backtrack, region, colour]; the snapshots are rebuilt in the browser
    events: r.events.map(e => [e.type === 'assign' ? 0 : 1, e.region, e.color])
  };
}

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {
    if (req.method === 'GET' && (url === '/' || url === '/dashboard.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(PAGE));
    }
    if (req.method === 'GET' && url === '/api/instances') {
      const list = Object.keys(catalog()).sort()
        .map(name => ({ name, c: loadInstance(name) }))
        .filter(({ c }) => Array.isArray(c.regions))   // skips synthetic/index.json
        .map(({ name, c }) => ({ name, regions: c.regions.length, colors: (c.colors || []).length, type: c.type || 'map-coloring' }));
      return send(res, 200, list);
    }
    if (req.method === 'GET' && url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('data: {"type":"hello"}\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (req.method === 'POST' && url === '/api/run') {
      const result = solve(await readBody(req));
      broadcast(result);
      return send(res, 200, { ok: true, status: result.status, steps: result.steps, clients: clients.size });
    }
    if (req.method === 'POST' && url === '/update') {
      broadcast({ type: 'update', ...(await readBody(req)) });
      return send(res, 200, { ok: true, clients: clients.size });
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 400, { error: String(e.message || e) });
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log('Dashboard on http://localhost:' + PORT));
}

module.exports = { server, broadcast, solve };
