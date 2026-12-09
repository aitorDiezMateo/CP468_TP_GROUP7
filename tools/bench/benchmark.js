// Benchmark: runs every instance x solver x budget x seed through the n8n webhook (format "json"),
// saves one CSV row per run and prints a summary table.
//
// Usage:
//   node tools/bench/benchmark.js --solvers basic,optimized --seeds 30
//   node tools/bench/benchmark.js --solvers basic,llm --instances Europe_4colours,Planar80_4colours --advisor mock
//
// Options:
//   --solvers     comma list of basic | optimized | llm | llm-optimized     (default basic,optimized)
//   --instances   comma list of instance names (file name without .json), or "all"   (default: the benchmark set)
//   --seeds       number of seeds per case: 1..N                              (default 30)
//   --budgets     comma list of per-attempt step budgets                      (default 200)
//   --attempts    maxAttempts per run                                          (default 5)
//   --advisor     openrouter | mock, used by the llm solvers                   (default openrouter)
//   --model       OpenRouter model id for the llm solvers                      (default: the workflow's)
//   --max-calls   max LLM calls per run                                        (default 3)
//   --max-priority  max regions a hint may fix at the start of an attempt         (default: the workflow's, 20)
//   --lcv         true | false: least-constraining-value ordering in the optimized solvers  (default true)
//   --ac3         true | false: AC-3 / MAC arc-consistency propagation in the optimized solvers (default false)
//   --llm-cap     stop after this many LLM calls in total (free OpenRouter keys allow 50 requests/day)  (default 30)
//   --pause       ms to wait between runs that call the LLM                    (default 1500)
//   --seed-from   first seed; a later day continues with new seeds              (default 1)
//   --out         output name; writes results/<out>.csv and results/<out>.md   (default: timestamp)
//                 If results/<out>.csv exists, new runs are appended and the summary covers everything.
//   --url         webhook URL                                                  (default http://localhost:5678/webhook/map-colouring)
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { ROOT, RESULTS_DIR } = require('../lib/paths');
const { catalog: loadCatalog } = require('../lib/instances');
const { csvLine: toCsvLine, parseCsv } = require('../lib/csv');
const { mean, median, fmt } = require('../lib/stats');
const { DEFAULT_URL, sleep, callWebhook } = require('../lib/webhook');
const { values: opt } = parseArgs({
  options: {
    solvers: { type: 'string', default: 'basic,optimized' },
    instances: { type: 'string', default: '' },
    seeds: { type: 'string', default: '30' },
    'seed-from': { type: 'string', default: '1' },
    budgets: { type: 'string', default: '200' },
    attempts: { type: 'string', default: '5' },
    advisor: { type: 'string', default: 'openrouter' },
    model: { type: 'string', default: '' },
    'max-calls': { type: 'string', default: '3' },
    'max-priority': { type: 'string', default: '' },
    lcv: { type: 'string', default: 'true' },
    ac3: { type: 'string', default: 'false' },
    'llm-cap': { type: 'string', default: '30' },
    pause: { type: 'string', default: '1500' },
    out: { type: 'string', default: '' },
    url: { type: 'string', default: DEFAULT_URL }
  }
});

// ---- instances ----

const catalog = loadCatalog();

// Default set: solvable maps of different size and difficulty, plus the unsolvable Europe with 3 colours
const DEFAULT_SET = [
  'Australia_3colours', 'SouthAmerica_4colours', 'Europe_4colours', 'Africa_4colours',
  'Planar40_4colours', 'Planar80_4colours', 'Planar160_4colours', 'Europe_3colours'
];

let names = opt.instances === 'all' ? Object.keys(catalog).sort()
  : (opt.instances ? opt.instances.split(',') : DEFAULT_SET).map(s => s.trim());
for (const n of names) if (!catalog[n]) { console.error('Unknown instance:', n, '\nAvailable:', Object.keys(catalog).sort().join(', ')); process.exit(1); }

const solvers = opt.solvers.split(',').map(s => s.trim());
// The CSV tells apart which advisor a llm solver used: llm+mock, llm+openrouter
const label = (s) => s.startsWith('llm') ? s + '+' + opt.advisor : s;
const budgets = opt.budgets.split(',').map(Number);
const seeds = Array.from({ length: Number(opt.seeds) }, (_, i) => Number(opt['seed-from']) + i);

// ---- runs ----

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outName = opt.out || ('run-' + stamp);
const outDir = RESULTS_DIR;
fs.mkdirSync(outDir, { recursive: true });
const csvFile = path.join(outDir, outName + '.csv');
const header = ['instance', 'solver', 'budget', 'seed', 'status', 'valid', 'steps', 'backtracks', 'attempts',
  'llmCalls', 'llmLatencyMs', 'llmTokens', 'wallMs', 'error'];

// Reads an earlier run so it can be continued
function loadRows(file) {
  const numeric = new Set(['budget', 'seed', 'steps', 'backtracks', 'attempts', 'llmCalls', 'llmLatencyMs', 'llmTokens', 'wallMs']);
  return parseCsv(fs.readFileSync(file, 'utf8')).filter(r => Object.keys(r).length === header.length).map(r => Object.fromEntries(header.map(h =>
    [h, numeric.has(h) ? Number(r[h]) : (h === 'valid' ? r[h] === 'true' : r[h])])));
}

const rows = [];
if (fs.existsSync(csvFile)) {
  rows.push(...loadRows(csvFile));
  console.log('Continuing ' + path.relative(ROOT, csvFile) + ': ' + rows.length + ' earlier runs');
} else {
  fs.writeFileSync(csvFile, header.join(',') + '\n');
}

async function runOne(name, instance, solver, budget, seed) {
  const body = {
    ...instance, solver, format: 'json', seed, budget, maxAttempts: Number(opt.attempts), lcv: opt.lcv !== 'false', ac3: opt.ac3 === 'true',
    llm: { advisor: opt.advisor, maxCalls: Number(opt['max-calls']), ...(opt['max-priority'] ? { maxPriority: Number(opt['max-priority']) } : {}), ...(opt.model ? { model: opt.model } : {}) }
  };
  const t0 = Date.now();
  const row = { instance: name, solver: label(solver), budget, seed, status: '', valid: false, steps: 0, backtracks: 0, attempts: 0,
    llmCalls: 0, llmLatencyMs: 0, llmTokens: 0, wallMs: 0, error: '' };
  try {
    const r = await callWebhook(opt.url, body);
    Object.assign(row, {
      status: r.status, valid: r.valid, steps: r.steps, backtracks: r.backtracks, attempts: r.attempts,
      llmCalls: r.llmCalls, llmLatencyMs: r.llmLatencyMs, llmTokens: r.llmTokens
    });
    row.llmErrors = (r.llmLog || []).filter(l => l.error).length;
    row.llmLog = r.llmLog;
  } catch (e) {
    row.status = 'error';
    row.error = e.message;
  }
  row.wallMs = Date.now() - t0;
  return row;
}

const csvLine = (row) => toCsvLine(header, row);

// ---- summary ----

function summary() {
  const lines = ['| instance | budget | solver | runs | solved | avg steps (solved) | median steps | avg backtracks | avg attempts | LLM calls | avg wall ms |',
    '|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const name of names) for (const budget of budgets) for (const solver of solvers.map(label)) {
    const rs = rows.filter(r => r.instance === name && r.budget === budget && r.solver === solver);
    if (!rs.length) continue;
    const ok = rs.filter(r => r.status === 'solved' && r.valid);
    const errors = rs.filter(r => r.status === 'error').length;
    lines.push(`| ${name} | ${budget} | ${solver} | ${rs.length} | ${ok.length}/${rs.length} (${fmt(100 * ok.length / rs.length)}%)${errors ? ' ' + errors + ' errors' : ''} | ` +
      `${fmt(mean(ok.map(r => r.steps)))} | ${fmt(median(ok.map(r => r.steps)))} | ${fmt(mean(rs.map(r => r.backtracks)))} | ` +
      `${fmt(mean(rs.map(r => r.attempts)), 1)} | ${fmt(mean(rs.map(r => r.llmCalls)), 1)} | ${fmt(mean(rs.map(r => r.wallMs)))} |`);
  }
  return lines.join('\n');
}

(async () => {
  const total = names.length * budgets.length * solvers.length * seeds.length;
  console.log(`${total} runs: ${names.length} instances x ${budgets.length} budgets x ${solvers.length} solvers x ${seeds.length} seeds -> ${path.relative(ROOT, csvFile)}`);
  let done = 0;
  let llmUsed = 0;
  let capped = false;
  for (const name of names) {
    if (capped) break;
    const instance = JSON.parse(fs.readFileSync(catalog[name], 'utf8'));
    for (const budget of budgets) for (const solver of solvers) for (const seed of seeds) {
      const usesLlm = solver.startsWith('llm') && opt.advisor === 'openrouter';
      if (usesLlm && llmUsed + Number(opt['max-calls']) > Number(opt['llm-cap'])) {
        if (!capped) console.log('  LLM call cap reached (' + llmUsed + '/' + opt['llm-cap'] + '): stopping. Partial results are kept.');
        capped = true;
        break;
      }
      const row = await runOne(name, instance, solver, budget, seed);
      rows.push(row);
      llmUsed += row.llmCalls || 0;
      fs.appendFileSync(csvFile, csvLine(row) + '\n');
      if (solver.startsWith('llm') && opt.advisor === 'openrouter') {
        fs.appendFileSync(path.join(outDir, outName + '.llm.jsonl'), JSON.stringify({ instance: name, solver, budget, seed, llmLog: row.llmLog }) + '\n');
        await sleep(Number(opt.pause));
      }
      if (++done % 25 === 0 || done === total) console.log(`  ${done}/${total}`);
    }
  }
  const md = summary();
  fs.writeFileSync(path.join(outDir, outName + '.md'), md + '\n');
  console.log('\n' + md);
  const bad = rows.filter(r => r.status === 'solved' && !r.valid).length;
  console.log(`\nInvalid "solved" results: ${bad}. Errors: ${rows.filter(r => r.status === 'error').length}.`);
})();
