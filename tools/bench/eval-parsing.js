// Evaluates "LLM as modelling interface": sends each data/text/<case>.txt to the webhook, compares the CSP the LLM
// produced with <case>.truth.json and checks whether the final colouring is valid for the TRUE problem.
//
// Usage: node tools/bench/eval-parsing.js [--cases Australia,SouthAmerica,Europe] [--model id] [--out parsing] [--pause 1500]
//                                         [--repeats 1]
// --repeats N sends each case N times (seed = repeat number) and adds a per-case summary to the report.
// Writes results/<out>.md and results/<out>.json.
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { RESULTS_DIR, TEXT_DIR } = require('../lib/paths');
const { DEFAULT_URL, sleep, callWebhook } = require('../lib/webhook');
const { values: opt } = parseArgs({ options: {
  cases: { type: 'string', default: 'Australia,SouthAmerica,Europe' },
  model: { type: 'string', default: '' },
  out: { type: 'string', default: 'parsing' },
  pause: { type: 'string', default: '1500' },
  repeats: { type: 'string', default: '1' },
  url: { type: 'string', default: DEFAULT_URL }
}});

const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const pairKey = (a, b) => [norm(a), norm(b)].sort().join('|');
function prf(found, truth) {
  const f = new Set(found), t = new Set(truth);
  const tp = [...f].filter(x => t.has(x)).length;
  const p = f.size ? tp / f.size : 0, r = t.size ? tp / t.size : 0;
  return { tp, found: f.size, truth: t.size, precision: p, recall: r, f1: p + r ? 2 * p * r / (p + r) : 0 };
}

async function evaluate(name, seed = 1) {
  const dir = TEXT_DIR;
  const description = fs.readFileSync(path.join(dir, name + '.txt'), 'utf8');
  const truth = JSON.parse(fs.readFileSync(path.join(dir, name + '.truth.json'), 'utf8'));
  const body = { description, solver: 'optimized', format: 'json', seed, ...(opt.model ? { llm: { model: opt.model } } : {}) };
  const t0 = Date.now();
  let r;
  try { r = await callWebhook(opt.url, body); } catch (e) { return { name, error: e.message }; }
  const csp = r.parsing?.csp ?? { regions: [], edges: [], colors: [], fixed: {}, forbidden: {} };

  const regions = prf(csp.regions.map(norm), truth.regions.map(norm));
  const edges = prf(csp.edges.map(([a, b]) => pairKey(a, b)), truth.edges.map(([a, b]) => pairKey(a, b)));
  const colorsOk = norm(csp.colors.slice().sort().join()) === norm(truth.colors.slice().sort().join());
  const fixedP = prf(Object.entries(csp.fixed).map(([k, v]) => norm(k) + '=' + norm(v)), Object.entries(truth.fixed).map(([k, v]) => norm(k) + '=' + norm(v)));
  const forbP = prf(Object.entries(csp.forbidden).flatMap(([k, v]) => v.map(c => norm(k) + '!' + norm(c))), Object.entries(truth.forbidden).flatMap(([k, v]) => v.map(c => norm(k) + '!' + norm(c))));

  // is the final colouring a solution of the TRUE problem?
  const col = Object.fromEntries(Object.entries(r.assignment ?? {}).map(([k, v]) => [norm(k), v]));
  const problems = [];
  for (const reg of truth.regions) if (!col[norm(reg)]) problems.push('uncoloured ' + reg);
  for (const [a, b] of truth.edges) if (col[norm(a)] && col[norm(a)] === col[norm(b)]) problems.push('clash ' + a + '-' + b);
  for (const [k, v] of Object.entries(truth.fixed)) if (col[norm(k)] !== v) problems.push('fixed ' + k);
  for (const [k, v] of Object.entries(truth.forbidden)) if (v.includes(col[norm(k)])) problems.push('forbidden ' + k);
  const trueValid = r.status === 'solved' && problems.length === 0;

  return { name, status: r.status, validForParsed: r.valid, trueValid, problems: problems.slice(0, 6), regions, edges, colorsOk, fixed: fixedP, forbidden: forbP,
    parsingError: r.parsing?.error ?? null, droppedItems: r.parsing?.droppedItems, latencyMs: r.parsing?.latencyMs, tokens: r.parsing?.tokens, wallMs: Date.now() - t0 };
}

(async () => {
  const results = [];
  const repeats = Number(opt.repeats);
  for (const name of opt.cases.split(',').map(s => s.trim())) {
    for (let seed = 1; seed <= repeats; seed++) {
      const e = await evaluate(name, seed);
      e.seed = seed;
      results.push(e);
      console.log(name, seed, e.error ?? `edges F1 ${e.edges.f1.toFixed(2)} trueValid ${e.trueValid}`);
      await sleep(Number(opt.pause));
    }
  }
  const pc = x => (100 * x).toFixed(0) + '%';
  let md = '';
  if (repeats > 1) {
    const mean = xs => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
    md += '| case | runs | errors | mean edge F1 | runs with edge F1 = 100% | valid for TRUE CSP | mean latency (s) | mean tokens |\n|---|---|---|---|---|---|---|---|\n';
    for (const name of [...new Set(results.map(e => e.name))]) {
      const all = results.filter(e => e.name === name), ok = all.filter(e => !e.error);
      md += `| ${name} | ${all.length} | ${all.length - ok.length} | ${pc(mean(ok.map(e => e.edges.f1)))} | ${ok.filter(e => e.edges.f1 === 1).length}/${all.length} | ${ok.filter(e => e.trueValid).length}/${all.length} | ${(mean(ok.map(e => e.latencyMs)) / 1000).toFixed(1)} | ${Math.round(mean(ok.map(e => e.tokens ?? 0)))} |\n`;
    }
    md += '\n';
  }
  md += '| case | seed | regions P/R | edges P/R/F1 | colours | fixed R | forbidden R | parsed CSP solved | valid for TRUE CSP | latency (s) | tokens |\n|---|---|---|---|---|---|---|---|---|---|---|\n';
  for (const e of results) {
    if (e.error) { md += `| ${e.name} | ${e.seed} | error: ${e.error} |||||||||\n`; continue; }
    md += `| ${e.name} | ${e.seed} | ${pc(e.regions.precision)}/${pc(e.regions.recall)} | ${pc(e.edges.precision)}/${pc(e.edges.recall)}/${pc(e.edges.f1)} | ${e.colorsOk ? 'ok' : 'wrong'} | ${e.fixed.truth ? pc(e.fixed.recall) : '-'} | ${e.forbidden.truth ? pc(e.forbidden.recall) : '-'} | ${e.status} | ${e.trueValid ? 'yes' : 'NO ' + e.problems.join('; ')} | ${(e.latencyMs / 1000).toFixed(1)} | ${e.tokens} |\n`;
  }
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(path.join(RESULTS_DIR, opt.out + '.md'), md);
  fs.writeFileSync(path.join(RESULTS_DIR, opt.out + '.json'), JSON.stringify(results, null, 1));
  console.log('\n' + md);
})();
