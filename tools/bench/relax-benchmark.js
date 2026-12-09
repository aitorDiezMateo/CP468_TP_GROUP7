// Relaxation benchmark: unsolvable instances through the n8n webhook with relax enabled.
// One CSV row per run (results/<out>.csv) and a summary per instance x advisor (results/<out>.md).
//
// Usage: node tools/bench/relax-benchmark.js --advisors greedy,random,addcolor --seeds 30
//        node tools/bench/relax-benchmark.js --advisors openrouter --seeds 3 --out relax-llm
// Options: --advisors  greedy | random | addcolor | openrouter          (default greedy,random,addcolor)
//          --instances comma list (default Europe_3colours,Africa_3colours,SouthAmerica_3colours)
//          --solver    basic | optimized                                (default optimized)
//          --seeds, --seed-from, --max-rounds (8), --max-drop (25), --budget (200), --attempts (5)
//          --model     OpenRouter model for the openrouter advisor
//          --lcv       true | false: least-constraining-value ordering in the solver (default true)
//          --llm-cap   max LLM calls in total (default 11; 0 = unlimited)   --pause ms between LLM runs (default 1500)
//          --concurrency parallel workers (default 1)
//          --out       output name   --url  webhook URL
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { RESULTS_DIR } = require('../lib/paths');
const { loadInstance } = require('../lib/instances');
const { csvField, parseCsv } = require('../lib/csv');
const { mean } = require('../lib/stats');
const { DEFAULT_URL, sleep, callWebhook } = require('../lib/webhook');

const { values: opt } = parseArgs({ options: {
  advisors: { type: 'string', default: 'greedy,random,addcolor' },
  instances: { type: 'string', default: 'Europe_3colours,Africa_3colours,SouthAmerica_3colours' },
  solver: { type: 'string', default: 'optimized' },
  seeds: { type: 'string', default: '30' },
  'seed-from': { type: 'string', default: '1' },
  'max-rounds': { type: 'string', default: '8' },
  'max-drop': { type: 'string', default: '25' },
  budget: { type: 'string', default: '200' },
  attempts: { type: 'string', default: '5' },
  model: { type: 'string', default: '' },
  lcv: { type: 'string', default: 'true' },
  'llm-cap': { type: 'string', default: '11' },
  pause: { type: 'string', default: '1500' },
  concurrency: { type: 'string', default: '1' },
  out: { type: 'string', default: 'relax' },
  url: { type: 'string', default: DEFAULT_URL }
}});

const instances = opt.instances.split(',').map(s => s.trim());
const advisors = opt.advisors.split(',').map(s => s.trim());
const seeds = Array.from({ length: Number(opt.seeds) }, (_, i) => Number(opt['seed-from']) + i);
const outDir = RESULTS_DIR;
fs.mkdirSync(outDir, { recursive: true });
const csvFile = path.join(outDir, opt.out + '.csv');
const logFile = path.join(outDir, opt.out + '.llm.jsonl');
const header = ['instance', 'advisor', 'solver', 'seed', 'status', 'valid', 'steps', 'rounds', 'dropped', 'violated', 'addedColors', 'calls', 'latencyMs', 'tokens', 'llmErrors', 'error'];
const doneKeys = new Set();
if (!fs.existsSync(csvFile)) {
  fs.writeFileSync(csvFile, header.join(',') + '\n');
} else {
  for (const r of parseCsv(fs.readFileSync(csvFile, 'utf8'))) {
    if (r.status) doneKeys.add(`${r.instance}|${r.advisor}|${r.seed}`);
  }
}
const llmCap = Number(opt['llm-cap']);
const concurrency = Math.max(1, Number(opt.concurrency));
let llmUsed = 0;

async function runOne(instance, advisor, seed) {
  const map = loadInstance(instance);
  const body = { ...map, solver: opt.solver, format: 'json', lcv: opt.lcv !== 'false', seed, budget: Number(opt.budget), maxAttempts: Number(opt.attempts),
    relax: { enabled: true, advisor, maxRounds: Number(opt['max-rounds']), maxDrop: Number(opt['max-drop']) },
    llm: { ...(opt.model ? { model: opt.model } : {}) } };
  const row = { instance, advisor, solver: opt.solver, seed, status: '', valid: false, steps: 0, rounds: 0, dropped: 0, violated: 0, addedColors: 0, calls: 0, latencyMs: 0, tokens: 0, llmErrors: 0, error: '' };
  try {
    const r = await callWebhook(opt.url, body);
    const x = r.relaxation ?? {};
    Object.assign(row, { status: r.status, valid: r.valid, steps: r.steps, rounds: x.rounds ?? 0, dropped: x.droppedBorders ?? 0,
      violated: x.violatedBorders ?? 0, addedColors: x.addedColors ?? 0, calls: x.calls ?? 0, latencyMs: x.latencyMs ?? 0, tokens: x.tokens ?? 0,
      llmErrors: (x.log || []).filter(l => l.error).length });
    if (advisor === 'openrouter') fs.appendFileSync(logFile, JSON.stringify({ instance, seed, dropped: x.dropped, log: x.log }) + '\n');
  } catch (e) { row.error = String(e.message || e).slice(0, 150); }
  return row;
}

(async () => {
  const tasks = [];
  for (const instance of instances) for (const advisor of advisors) for (const seed of seeds) {
    if (doneKeys.has(`${instance}|${advisor}|${seed}`)) continue;
    tasks.push({ instance, advisor, seed });
  }
  let idx = 0;
  async function worker() {
    while (idx < tasks.length) {
      const { instance, advisor, seed } = tasks[idx++];
      if (advisor === 'openrouter' && llmCap > 0 && llmUsed >= llmCap) { console.log('LLM cap reached, skipping', instance, seed); continue; }
      const row = await runOne(instance, advisor, seed);
      llmUsed += row.calls;
      fs.appendFileSync(csvFile, header.map(h => csvField(row[h])).join(',') + '\n');
      console.log(instance, advisor, seed, row.status, row.valid ? 'valid' : 'INVALID', 'rounds', row.rounds, 'dropped', row.dropped, 'violated', row.violated, row.error);
      if (advisor === 'openrouter' && Number(opt.pause) > 0) await sleep(Number(opt.pause));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, tasks.length)) }, () => worker()));

  const allRows = parseCsv(fs.readFileSync(csvFile, 'utf8')).map(r => ({
    ...r,
    valid: r.valid === 'true',
    steps: Number(r.steps),
    rounds: Number(r.rounds),
    dropped: Number(r.dropped),
    violated: Number(r.violated),
    addedColors: Number(r.addedColors),
    calls: Number(r.calls)
  }));
  const f = (v, d = 1) => Number.isNaN(v) ? '-' : v.toFixed(d);
  let md = '| instance | advisor | runs | solved | valid | mean rounds | mean dropped | mean violated | mean added colours | mean steps | LLM calls |\n|---|---|---|---|---|---|---|---|---|---|---|\n';
  for (const instance of instances) for (const advisor of advisors) {
    const g = allRows.filter(r => r.instance === instance && r.advisor === advisor);
    if (!g.length) continue;
    const ok = g.filter(r => r.status === 'solved');
    md += `| ${instance} | ${advisor} | ${g.length} | ${ok.length} | ${g.filter(r => r.valid).length} | ${f(mean(ok.map(r => r.rounds)))} | ${f(mean(ok.map(r => r.dropped)))} | ${f(mean(ok.map(r => r.violated)))} | ${f(mean(ok.map(r => r.addedColors)))} | ${f(mean(ok.map(r => r.steps)), 0)} | ${g.reduce((a, r) => a + r.calls, 0)} |\n`;
  }
  fs.writeFileSync(path.join(outDir, opt.out + '.md'), md);
  console.log('\n' + md);
})();
