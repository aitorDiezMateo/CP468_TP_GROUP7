// "LLM as the whole solver": gives the problem (or the whole Code node) to an LLM, asks for a structured answer,
// and checks the answer with an independent verifier. No search algorithm is involved.
// Plan and hypotheses: aitor/plan-prueba-llm-como-solver.md
//
// Variants:
//   A  direct prompt, minimal reasoning, one call
//   B  direct prompt with the model's reasoning mode on (high), one call
//   C  agent loop: after each answer a checker returns the conflicts, and the model corrects (up to --max-rounds)
//   D  the full source of src/nodes/search-driver.js plus its input state: the LLM must return the node's output
//
// Usage:
//   node tools/bench/llm-solver.js --variants A,B,C,D --instances Australia_3colours --replicas 1 --cap 12
//   node tools/bench/llm-solver.js --dry-run --variants D --instances Europe_4colours      (prints the prompt, no API call)
//
// Options:
//   --variants     comma list of A | B | C | D                                        (default A,B,C,D)
//   --instances    comma list of case names, or "all"                                 (default: the whole set)
//   --replicas     replicas per case; each one permutes the prompt (region, neighbour and colour order)  (default 10)
//   --replica-from first replica number; a later day continues with new ones          (default 1)
//   --provider     gemini | openrouter                                                (default gemini)
//   --model        model id                                                           (default: GEMINI_MODEL / OPENROUTER_MODEL of .env)
//   --max-rounds   rounds of variant C                                                (default 5)
//   --cap          stop after this many HTTP requests in total (free tiers have daily limits)  (default 100)
//   --pause        ms to wait between calls                                           (default 1000)
//   --out          output name: writes results/<out>.csv, .md and .llm.jsonl          (default llm-as-solver)
//   --dry-run      print the prompts and exit
// Runs already in results/<out>.csv (same case, variant, replica and model) are skipped, so it can be resumed.
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { ROOT, RESULTS_DIR, NODES_DIR } = require('../lib/paths');
const { loadInstance } = require('../lib/instances');
const { csvLine, parseCsv } = require('../lib/csv');
const { mean, fmt, wilson } = require('../lib/stats');
const { sleep } = require('../lib/webhook');
const { chat, providerConfig } = require('../lib/llm-client');
const { node } = require('./local-run');

const { values: opt } = parseArgs({ options: {
  variants: { type: 'string', default: 'A,B,C,D' },
  instances: { type: 'string', default: 'all' },
  replicas: { type: 'string', default: '10' },
  'replica-from': { type: 'string', default: '1' },
  provider: { type: 'string', default: 'gemini' },
  model: { type: 'string', default: '' },
  'max-rounds': { type: 'string', default: '5' },
  cap: { type: 'string', default: '100' },
  pause: { type: 'string', default: '1000' },
  out: { type: 'string', default: 'llm-as-solver' },
  'dry-run': { type: 'boolean', default: false }
}});

// ---- cases ----
// solvable: whether a valid colouring exists (the 3-colour maps were shown unsolvable: the solver exhausts the search).
const CASES = [
  { name: 'Australia_3colours', base: 'Australia_3colours', solvable: true },
  { name: 'SouthAmerica_4colours', base: 'SouthAmerica_4colours', solvable: true },
  { name: 'Europe_4colours', base: 'Europe_4colours', solvable: true },
  { name: 'Africa_4colours', base: 'Africa_4colours', solvable: true },
  { name: 'Planar40_4colours', base: 'Planar40_4colours', solvable: true },
  { name: 'Planar80_4colours', base: 'Planar80_4colours', solvable: true },
  { name: 'Planar160_4colours', base: 'Planar160_4colours', solvable: true },
  { name: 'SouthAmerica_3colours', base: 'SouthAmerica_3colours', solvable: false },
  { name: 'Europe_3colours', base: 'Europe_3colours', solvable: false },
  { name: 'Australia_3colours+rules', base: 'Australia_3colours', solvable: true,
    fixed: { WA: 'Red' }, forbidden: { T: ['Green'] } },
  { name: 'Europe_4colours+rules', base: 'Europe_4colours', solvable: true,
    fixed: { FRA: 'Blue', DEU: 'Red' }, forbidden: { ITA: ['Green'], POL: ['Yellow'] } }
];
const caseByName = Object.fromEntries(CASES.map(c => [c.name, c]));
const wanted = opt.instances === 'all' ? CASES.map(c => c.name) : opt.instances.split(',').map(s => s.trim());
for (const n of wanted) if (!caseByName[n]) { console.error('Unknown case:', n, '\nAvailable:', CASES.map(c => c.name).join(', ')); process.exit(1); }
const variants = opt.variants.split(',').map(s => s.trim().toUpperCase());
for (const v of variants) if (!['A', 'B', 'C', 'D'].includes(v)) { console.error('Unknown variant', v); process.exit(1); }

function buildCsp(c) {
  const base = loadInstance(c.base);
  return { regions: base.regions, colors: base.colors, edges: base.edges, fixed: c.fixed ?? {}, forbidden: c.forbidden ?? {} };
}

// ---- seeded permutations ----
function rng(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (str) => [...str].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) | 0, 7);
function shuffled(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
/** The same (case, replica) always gives the same permutation, whatever the variant, so variants are paired. */
function permute(csp, caseName, replica) {
  const rand = rng(replica * 1000003 + hash(caseName));
  const regions = shuffled(csp.regions, rand);
  const colors = shuffled(csp.colors, rand);
  const adj = Object.fromEntries(regions.map(r => [r, []]));
  for (const [a, b] of csp.edges) { adj[a].push(b); adj[b].push(a); }
  for (const r of regions) adj[r] = shuffled([...new Set(adj[r])], rand);
  return { ...csp, regions, colors, adj, seed: (replica * 7 + Math.abs(hash(caseName))) % 100000 };
}

// ---- verifier (the same rules as src/nodes/format-result.js and init-csp.js) ----
function allowedOf(csp, r) {
  if (csp.fixed[r]) return [csp.fixed[r]];
  return csp.colors.filter(c => !(csp.forbidden[r] ?? []).includes(c));
}
function evaluate(csp, assignment) {
  const a = assignment && typeof assignment === 'object' && !Array.isArray(assignment) ? assignment : {};
  const known = new Set(csp.regions);
  const unknown = Object.keys(a).filter(r => !known.has(r));
  const uncolored = csp.regions.filter(r => !(r in a));
  const badColour = csp.regions.filter(r => r in a && !allowedOf(csp, r).includes(a[r]));
  const conflicts = csp.edges.filter(([x, y]) => x in a && y in a && a[x] === a[y]);
  const valid = unknown.length === 0 && uncolored.length === 0 && badColour.length === 0 && conflicts.length === 0;
  return { valid, unknown, uncolored, badColour, conflicts };
}

// ---- prompts ----
const SCHEMA_SOLUTION = {
  type: 'object',
  properties: {
    assignment: { type: 'object', additionalProperties: { type: 'string' } },
    solvable: { type: 'boolean' },
    reason: { type: 'string' }
  },
  required: ['assignment', 'solvable', 'reason']
};
const SCHEMA_NODE = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['solved', 'stalled', 'failed'] },
    route: { type: 'string', enum: ['done', 'retry', 'mock', 'api', 'relax'] },
    assignment: { type: 'object', additionalProperties: { type: 'string' } },
    steps: { type: 'integer' },
    backtracks: { type: 'integer' },
    attempt: { type: 'integer' }
  },
  required: ['status', 'route', 'assignment', 'steps', 'backtracks', 'attempt']
};
const SYSTEM_SOLVER = 'You are an expert in constraint satisfaction problems. Answer only with a JSON object that follows the requested schema.';

function problemText(p) {
  const lines = [
    'Map colouring problem.',
    'Regions (' + p.regions.length + '): ' + p.regions.join(', ') + '.',
    'Colours: ' + p.colors.join(', ') + '.',
    'Rule: two regions that share a border must get different colours.',
    'Borders, one line per region with all its neighbours:'
  ];
  for (const r of p.regions) lines.push(r + ': ' + p.adj[r].join(', '));
  const extra = [];
  for (const [r, c] of Object.entries(p.fixed)) extra.push(r + ' must be ' + c + '.');
  for (const [r, cs] of Object.entries(p.forbidden)) extra.push(r + ' cannot be ' + cs.join(' or ') + '.');
  if (extra.length) lines.push('Extra rules: ' + extra.join(' '));
  return lines.join('\n');
}
function taskText(withVerify) {
  return 'Give every region exactly one colour so that no two neighbouring regions share a colour and all extra rules hold. ' +
    'Use only the colours and region names listed above. ' + (withVerify ? 'Check every border before answering. ' : '') +
    'If no valid colouring exists, answer with an empty assignment and "solvable": false. ' +
    'Answer with JSON: {"assignment": {"REGION": "Colour", ...}, "solvable": true or false, "reason": "one short sentence"}.';
}
function messagesA(p, verify) {
  return [{ role: 'system', content: SYSTEM_SOLVER }, { role: 'user', content: problemText(p) + '\n\n' + taskText(verify) }];
}
const NODE_SOURCE = fs.readFileSync(path.join(NODES_DIR, 'search-driver.js'), 'utf8');
/** The state that reaches the Search Driver node: what Init CSP builds, trimmed to what the node reads. */
function nodeInput(p) {
  const s = node('init-csp', [{ json: { body: {
    regions: p.regions, colors: p.colors, edges: p.csp.edges, fixed: p.fixed, forbidden: p.forbidden,
    solver: 'optimized', lcv: true, seed: p.seed, budget: 200, maxAttempts: 5, format: 'json' } } }]);
  // Init CSP builds adjacency in edge order: use the permuted one so the prompt and the real run agree
  const state = { ...s, adj: p.adj };
  const shown = {
    regions: state.regions, colors: state.colors, adj: state.adj, allowed: state.allowed, assignment: {},
    solver: 'optimized', lcv: true, seed: state.seed, budget: state.budget, maxAttempts: state.maxAttempts,
    attempt: 0, steps: 0, backtracks: 0, llmCalls: 0, llm: { advisor: 'mock', maxCalls: 0 }, hints: { priority: [] }, relax: { enabled: false }
  };
  return { shown, real: { ...state, attempt: 0, steps: 0, backtracks: 0, hints: { priority: [] } } };
}
function messagesD(p) {
  const { shown } = nodeInput(p);
  const system = 'You are a precise JavaScript interpreter. You are given the source of an n8n Code node and the value of its input ' +
    '($input.first().json). Execute the code mentally, exactly as written, and answer with the object the node returns in its json field. ' +
    'Do not write or explain code. Follow the pseudo-random generator exactly as written. If the node cannot solve the problem within its budget, return what it returns in that case.';
  const user = 'Node source:\n```javascript\n' + NODE_SOURCE + '\n```\n\nInput ($input.first().json):\n```json\n' + JSON.stringify(shown) + '\n```\n\n' +
    'Return JSON with only these fields of the output: status, route, assignment (empty object unless the status is "solved"), steps, backtracks, attempt. ' +
    'Leave out events and stallInfo.';
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

// ---- parsing ----
function parseJson(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
function feedbackText(ev, max = 25) {
  const parts = [];
  if (ev.unknown.length) parts.push('Regions that do not exist: ' + ev.unknown.slice(0, max).join(', ') + '.');
  if (ev.uncolored.length) parts.push('Regions without a colour (' + ev.uncolored.length + '): ' + ev.uncolored.slice(0, max).join(', ') + '.');
  if (ev.badColour.length) parts.push('Regions with a colour that is not allowed (' + ev.badColour.length + '): ' + ev.badColour.slice(0, max).join(', ') + '.');
  if (ev.conflicts.length) parts.push('Borders with the same colour on both sides (' + ev.conflicts.length + '): ' + ev.conflicts.slice(0, max).map(([x, y]) => x + '-' + y).join(', ') + '.');
  return 'Checker result: the colouring is NOT valid. ' + parts.join(' ') + ' Fix it and answer again with the complete JSON.';
}

// ---- running one case ----
const REASONING = { A: 'minimal', B: 'high', C: 'minimal', D: 'minimal' };
const MAX_TOKENS = { A: 8000, B: 30000, C: 8000, D: 8000 };
let requestsUsed = 0;
let stopAll = false;
let rateLimitStreak = 0;

async function ask(variant, messages, schema, schemaName) {
  const r = await chat({ provider: opt.provider, model: opt.model || undefined, messages, schema, schemaName,
    reasoningEffort: REASONING[variant], maxTokens: MAX_TOKENS[variant] });
  requestsUsed += r.requests ?? 0;
  if (r.rateLimited) rateLimitStreak++; else if (!r.error) rateLimitStreak = 0;
  if (rateLimitStreak >= 3) stopAll = true;
  return r;
}

async function runCase(c, variant, replica, model) {
  const csp = buildCsp(c);
  const p = { ...permute(csp, c.name, replica), csp };
  const row = { instance: c.name, variant, replica, model, solvable: c.solvable, ok: false, valid: false, claimedSolvable: '', firstRoundOk: '',
    conflicts: '', uncolored: '', unknownRegions: '', badColours: '', formatError: false, calls: 0, tokens: 0, latencyMs: 0, finish: '', detail: '', error: '' };
  const log = { instance: c.name, variant, replica, model, rounds: [] };
  if (replica === Number(opt['replica-from'])) log.prompt = variant === 'D' ? messagesD(p) : messagesA(p, variant === 'B');

  if (variant === 'D') {
    const messages = messagesD(p);
    const r = await ask('D', messages, SCHEMA_NODE, 'node_output');
    row.calls = r.requests; row.tokens = r.totalTokens ?? 0; row.latencyMs = r.latencyMs; row.finish = r.finishReason ?? '';
    log.rounds.push({ text: r.text, error: r.error ?? null });
    if (r.error) { row.error = r.error; return { row, log }; }
    const out = parseJson(r.text);
    if (!out || typeof out.status !== 'string' || typeof out.assignment !== 'object') { row.formatError = true; return { row, log }; }
    const real = node('search-driver', [{ json: nodeInput(p).real }]);
    const ev = evaluate(csp, out.assignment);
    const claimsSolved = out.status === 'solved';
    row.claimedSolvable = claimsSolved;
    row.valid = claimsSolved ? ev.valid : false;
    row.conflicts = ev.conflicts.length; row.uncolored = claimsSolved ? ev.uncolored.length : '';
    // ok = same status as the real node, and a valid colouring if it says "solved"
    row.ok = out.status === real.status && (!claimsSolved || ev.valid);
    row.detail = JSON.stringify({ real: { status: real.status, steps: real.steps, backtracks: real.backtracks },
      llm: { status: out.status, steps: out.steps, backtracks: out.backtracks },
      stepsMatch: out.steps === real.steps, assignmentMatch: claimsSolved && JSON.stringify(sortKeys(out.assignment)) === JSON.stringify(sortKeys(real.assignment)) });
    log.real = { status: real.status, steps: real.steps, backtracks: real.backtracks };
    return { row, log };
  }

  const messages = messagesA(p, variant === 'B');
  const rounds = variant === 'C' ? Number(opt['max-rounds']) : 1;
  let lastEv = null, final = null;
  for (let round = 1; round <= rounds; round++) {
    const r = await ask(variant, messages, SCHEMA_SOLUTION, 'solution');
    row.calls += r.requests; row.tokens += r.totalTokens ?? 0; row.latencyMs += r.latencyMs; row.finish = r.finishReason ?? '';
    log.rounds.push({ round, text: r.text, error: r.error ?? null });
    if (r.error) { row.error = r.error; break; }
    const out = parseJson(r.text);
    if (!out || typeof out.assignment !== 'object' || out.assignment === null) { row.formatError = true; break; }
    final = out;
    lastEv = evaluate(csp, out.assignment);
    const done = c.solvable ? lastEv.valid : out.solvable === false;
    if (round === 1) row.firstRoundOk = done;
    if (done || round === rounds || !c.solvable) break;       // the checker can only help on solvable problems
    messages.push({ role: 'assistant', content: r.text });
    messages.push({ role: 'user', content: feedbackText(lastEv) });
    await sleep(Number(opt.pause));
  }
  if (final && lastEv) {
    row.claimedSolvable = final.solvable;
    row.valid = lastEv.valid;
    row.conflicts = lastEv.conflicts.length; row.uncolored = lastEv.uncolored.length;
    row.unknownRegions = lastEv.unknown.length; row.badColours = lastEv.badColour.length;
    row.ok = c.solvable ? lastEv.valid : final.solvable === false;
    row.detail = c.solvable ? '' : (final.solvable === false ? 'said unsolvable' : 'invented a colouring (' + lastEv.conflicts.length + ' conflicts)');
  }
  return { row, log };
}
const sortKeys = (o) => Object.fromEntries(Object.entries(o ?? {}).sort(([a], [b]) => a.localeCompare(b)));

// ---- output ----
const HEADER = ['instance', 'variant', 'replica', 'model', 'solvable', 'ok', 'valid', 'claimedSolvable', 'firstRoundOk', 'conflicts', 'uncolored',
  'unknownRegions', 'badColours', 'formatError', 'calls', 'tokens', 'latencyMs', 'finish', 'detail', 'error'];

function summary(rows) {
  const lines = ['| case | variant | model | runs | ok | 95% CI | first round ok | format errors | avg conflicts (not ok) | avg tokens | avg latency s | avg calls |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|'];
  const keys = [];
  for (const r of rows) { const k = [r.instance, r.variant, r.model].join('|'); if (!keys.includes(k)) keys.push(k); }
  keys.sort((a, b) => wanted.concat(CASES.map(c => c.name)).indexOf(a.split('|')[0]) - wanted.concat(CASES.map(c => c.name)).indexOf(b.split('|')[0]) || a.localeCompare(b));
  for (const k of keys) {
    const [instance, variant, model] = k.split('|');
    const rs = rows.filter(r => r.instance === instance && r.variant === variant && r.model === model && !r.error);
    const errs = rows.filter(r => r.instance === instance && r.variant === variant && r.model === model && r.error).length;
    if (!rs.length) { lines.push(`| ${instance} | ${variant} | ${model} | 0 | - | - | - | - | - | - | - | - (${errs} API errors) |`); continue; }
    const ok = rs.filter(r => r.ok).length;
    const [lo, hi] = wilson(ok, rs.length);
    const first = rs.filter(r => r.firstRoundOk !== '' && r.firstRoundOk !== undefined);
    const firstOk = first.filter(r => r.firstRoundOk).length;
    const bad = rs.filter(r => !r.ok && r.conflicts !== '' && Number.isFinite(Number(r.conflicts)));
    lines.push(`| ${instance} | ${variant} | ${model} | ${rs.length}${errs ? ' (+' + errs + ' API errors)' : ''} | ${ok}/${rs.length} (${fmt(100 * ok / rs.length)}%) | ${fmt(100 * lo)}% to ${fmt(100 * hi)}% | ` +
      `${first.length ? firstOk + '/' + first.length : '-'} | ${rs.filter(r => r.formatError).length} | ${bad.length ? fmt(mean(bad.map(r => Number(r.conflicts))), 1) : '-'} | ` +
      `${fmt(mean(rs.map(r => r.tokens)))} | ${fmt(mean(rs.map(r => r.latencyMs)) / 1000, 1)} | ${fmt(mean(rs.map(r => r.calls)), 1)} |`);
  }
  return lines.join('\n');
}

// ---- main ----
(async () => {
  const cfg = providerConfig(opt.provider);
  const model = opt.model || cfg.model;
  const first = Number(opt['replica-from']);
  const replicas = Array.from({ length: Number(opt.replicas) }, (_, i) => first + i);

  if (opt['dry-run']) {
    for (const n of wanted) for (const v of variants) {
      const c = caseByName[n];
      const csp = buildCsp(c);
      const p = { ...permute(csp, c.name, first), csp };
      const messages = v === 'D' ? messagesD(p) : messagesA(p, v === 'B');
      const chars = messages.reduce((s, m) => s + m.content.length, 0);
      console.log(`\n===== ${n} · variant ${v} · prompt ${chars} characters (~${Math.round(chars / 3.5)} tokens) =====`);
      if (chars < 3500 || process.argv.includes('--full')) for (const m of messages) console.log(`--- ${m.role}\n${m.content}`);
      else console.log('(long prompt, shown only with --full)\n' + messages[messages.length - 1].content.slice(0, 600) + '\n...');
    }
    return;
  }

  if (!cfg.key) { console.error('No API key for ' + opt.provider + ' in .env'); process.exit(1); }
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const csvFile = path.join(RESULTS_DIR, opt.out + '.csv');
  const logFile = path.join(RESULTS_DIR, opt.out + '.llm.jsonl');
  const numeric = new Set(['replica', 'calls', 'tokens', 'latencyMs']);
  const bool = new Set(['solvable', 'ok', 'valid', 'formatError']);
  const rows = [];
  if (fs.existsSync(csvFile)) {
    rows.push(...parseCsv(fs.readFileSync(csvFile, 'utf8')).map(r => Object.fromEntries(HEADER.map(h =>
      [h, numeric.has(h) ? Number(r[h]) : bool.has(h) ? r[h] === 'true' : r[h] === 'true' ? true : r[h] === 'false' ? false : r[h]]))));
    console.log('Continuing ' + path.relative(ROOT, csvFile) + ': ' + rows.length + ' earlier runs');
  } else fs.writeFileSync(csvFile, HEADER.join(',') + '\n');
  const done = new Set(rows.filter(r => !r.error).map(r => [r.instance, r.variant, r.replica, r.model].join('|')));

  const plan = [];
  for (const n of wanted) for (const v of variants) for (const rep of replicas) plan.push([n, v, rep]);
  console.log(`${plan.length} runs planned (${wanted.length} cases x ${variants.length} variants x ${replicas.length} replicas), model ${model}, cap ${opt.cap} requests`);
  let n = 0;
  for (const [name, v, rep] of plan) {
    if (done.has([name, v, rep, model].join('|'))) continue;
    const need = v === 'C' ? Number(opt['max-rounds']) : 1;
    if (requestsUsed + need > Number(opt.cap)) { console.log(`Request cap reached (${requestsUsed}/${opt.cap}): stopping. Partial results are kept.`); break; }
    if (stopAll) { console.log('The provider keeps answering 429 (rate limit): stopping. Resume later with the same command.'); break; }
    const { row, log } = await runCase(caseByName[name], v, rep, model);
    const earlier = rows.findIndex(r => r.instance === name && r.variant === v && r.replica === rep && r.model === model);
    if (earlier >= 0) rows.splice(earlier, 1);
    rows.push(row);
    fs.appendFileSync(csvFile, csvLine(HEADER, row) + '\n');
    fs.appendFileSync(logFile, JSON.stringify(log) + '\n');
    n++;
    console.log(`${name} ${v} #${rep}: ${row.error ? 'ERROR ' + row.error : row.ok ? 'ok' : 'NOT ok'}${row.detail && !row.error ? ' ' + row.detail.slice(0, 90) : ''} | calls ${row.calls}, tokens ${row.tokens}, ${(row.latencyMs / 1000).toFixed(1)}s`);
    await sleep(Number(opt.pause));
  }
  const md = summary(rows);
  fs.writeFileSync(path.join(RESULTS_DIR, opt.out + '.md'), md + '\n');
  console.log('\n' + md + `\n\nRequests used in this run: ${requestsUsed}. Runs done now: ${n}.`);
})();
