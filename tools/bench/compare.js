// Compares solver variants from benchmark CSVs: does the LLM beat the non-LLM methods significantly?
//
// For every instance it reports, per variant:
//   success rate with a 95% Wilson interval, mean steps spent per run (failures included) and LLM cost;
// and paired comparisons by seed (same seed = same first attempt) using the exact McNemar test:
//   llm+openrouter vs basic            does the LLM help the plain solver?
//   llm+openrouter vs llm+mock         does the LLM beat a simple degree rule in its place? (the fair control)
//   llm+openrouter vs optimized        does it beat MRV + forward checking?
//
// Usage: node tools/bench/compare.js results/<run>.csv [more.csv ...] [--out comparison] [--instances A,B] [--solvers a,b]
// --instances keeps only those instances (default: every instance found in the CSVs).
// --solvers keeps only those solver variants, e.g. basic,optimized,llm+mock,llm+openrouter (default: all).
// A run that appears in several CSVs (same instance, solver, budget and seed) is counted once, from the first file.
// Writes results/<out>.md and results/<out>.html
const fs = require('fs');
const path = require('path');

const { RESULTS_DIR } = require('../lib/paths');
const { parseCsv } = require('../lib/csv');
const { mean } = require('../lib/stats');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outName = outIdx >= 0 ? args[outIdx + 1] : 'comparison';
const instIdx = args.indexOf('--instances');
const onlyInstances = instIdx >= 0 ? args[instIdx + 1].split(',').map(s => s.trim()) : null;
const solIdx = args.indexOf('--solvers');
const onlySolvers = solIdx >= 0 ? args[solIdx + 1].split(',').map(s => s.trim()) : null;
// option values sit right after their flag; an absent flag (index -1) must not hide args[0]
const valueIdx = new Set([outIdx, instIdx, solIdx].filter(i => i >= 0).map(i => i + 1));
const files = args.filter((a, i) => !a.startsWith('--') && !valueIdx.has(i));
if (!files.length) { console.error('Usage: node tools/bench/compare.js results/<run>.csv [--out name] [--instances A,B]'); process.exit(1); }

// ---- load ----

const rows = files.flatMap(f => parseCsv(fs.readFileSync(path.resolve(f), 'utf8'))).map(r => ({
  instance: r.instance, solver: r.solver, budget: Number(r.budget), seed: Number(r.seed),
  ok: r.status === 'solved' && r.valid === 'true', steps: Number(r.steps), attempts: Number(r.attempts),
  llmCalls: Number(r.llmCalls), wallMs: Number(r.wallMs), error: r.status === 'error'
})).filter(r => !r.error && (!onlyInstances || onlyInstances.includes(r.instance)) && (!onlySolvers || onlySolvers.includes(r.solver)));

// Drop repeated runs (the same run can be in several CSVs): the first one wins
const seen = new Set();
const unique = rows.filter(r => { const k = [r.instance, r.solver, r.budget, r.seed].join('|'); return seen.has(k) ? false : (seen.add(k), true); });
rows.length = 0;
rows.push(...unique);

// ---- statistics ----

function wilson(k, n) {
  if (!n) return [NaN, NaN];
  const z = 1.96, p = k / n, d = 1 + z * z / n;
  const centre = (p + z * z / (2 * n)) / d;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

const logFact = (n) => { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; };
function binomPmf(n, k) { return Math.exp(logFact(n) - logFact(k) - logFact(n - k) - n * Math.log(2)); }
// Exact two-sided McNemar test on the discordant pairs
function mcnemar(b, c) {
  const n = b + c;
  if (n === 0) return 1;
  let p = 0;
  for (let k = 0; k <= Math.min(b, c); k++) p += binomPmf(n, k);
  return Math.min(1, 2 * p);
}

const pct = (v) => Number.isFinite(v) ? Math.round(v * 100) + '%' : '-';
const fmtP = (p) => p < 0.001 ? '<0.001' : p.toFixed(3);

const ORDER = ['basic', 'llm+mock', 'llm+openrouter', 'optimized', 'llm-optimized+mock', 'llm-optimized+openrouter'];
const LABEL = {
  'basic': 'A. Basic', 'llm+mock': 'Basic + degree rule (no LLM)', 'llm+openrouter': 'C. Basic + LLM',
  'optimized': 'B. Optimized (MRV + FC)', 'llm-optimized+mock': 'Optimized + degree rule', 'llm-optimized+openrouter': 'Optimized + LLM'
};
const COMPARISONS = [
  ['llm+openrouter', 'basic', 'LLM vs plain basic'],
  ['llm+openrouter', 'llm+mock', 'LLM vs a simple degree rule (same hint size, no LLM)'],
  ['llm+openrouter', 'optimized', 'LLM vs optimized solver'],
  ['llm-optimized+openrouter', 'optimized', 'Optimized + LLM vs optimized']
];

const instances = [...new Set(rows.map(r => r.instance))];
const report = [];

for (const instance of instances) for (const budget of [...new Set(rows.filter(r => r.instance === instance).map(r => r.budget))]) {
  const cell = rows.filter(r => r.instance === instance && r.budget === budget);
  const variants = ORDER.filter(v => cell.some(r => r.solver === v)).concat(
    [...new Set(cell.map(r => r.solver))].filter(v => !ORDER.includes(v)));

  const stats = variants.map(v => {
    const rs = cell.filter(r => r.solver === v);
    const k = rs.filter(r => r.ok).length;
    const [lo, hi] = wilson(k, rs.length);
    return { variant: v, n: rs.length, k, rate: k / rs.length, lo, hi,
      steps: mean(rs.map(r => r.steps)), stepsSolved: mean(rs.filter(r => r.ok).map(r => r.steps)),
      calls: mean(rs.map(r => r.llmCalls)), wall: mean(rs.map(r => r.wallMs)) };
  });

  const tests = [];
  for (const [a, b, title] of COMPARISONS) {
    const ra = new Map(cell.filter(r => r.solver === a).map(r => [r.seed, r.ok]));
    const rb = new Map(cell.filter(r => r.solver === b).map(r => [r.seed, r.ok]));
    const seeds = [...ra.keys()].filter(s => rb.has(s));
    if (!seeds.length) continue;
    const onlyA = seeds.filter(s => ra.get(s) && !rb.get(s)).length;
    const onlyB = seeds.filter(s => !ra.get(s) && rb.get(s)).length;
    const p = mcnemar(onlyA, onlyB);
    const kA = seeds.filter(s => ra.get(s)).length, kB = seeds.filter(s => rb.get(s)).length;
    let verdict = 'no significant difference';
    if (p < 0.05) verdict = onlyA > onlyB ? 'SIGNIFICANT improvement' : 'SIGNIFICANTLY WORSE';
    tests.push({ a, b, title, n: seeds.length, kA, kB, onlyA, onlyB, p, verdict });
  }
  report.push({ instance, budget, stats, tests });
}

// ---- markdown ----

const md = ['# Solver comparison', '',
  'Success = a valid colouring found within the step budget. Intervals are 95% Wilson. Paired tests compare the same seeds (exact McNemar, two-sided, significance at p < 0.05).', ''];
for (const r of report) {
  md.push(`## ${r.instance} (budget ${r.budget} steps per attempt)`, '',
    '| variant | runs | success | 95% CI | steps spent / run | LLM calls / run |', '|---|---|---|---|---|---|');
  for (const s of r.stats) {
    md.push(`| ${LABEL[s.variant] ?? s.variant} | ${s.n} | ${s.k}/${s.n} (${pct(s.rate)}) | ${pct(s.lo)} to ${pct(s.hi)} | ${Math.round(s.steps)} | ${s.calls.toFixed(1)} |`);
  }
  if (r.tests.length) {
    md.push('', '| paired comparison | seeds | success (left vs right) | only left | only right | p | verdict |', '|---|---|---|---|---|---|---|');
    for (const t of r.tests) {
      md.push(`| ${t.title} | ${t.n} | ${t.kA} vs ${t.kB} | ${t.onlyA} | ${t.onlyB} | ${fmtP(t.p)} | ${t.verdict} |`);
    }
  }
  md.push('');
}
fs.writeFileSync(path.join(RESULTS_DIR, outName + '.md'), md.join('\n'));

// ---- html ----

const COLOURS = { 'basic': '#8a94a6', 'llm+mock': '#7fb3e6', 'llm+openrouter': '#e8590c', 'optimized': '#2f9e5a',
  'llm-optimized+mock': '#a9c8ea', 'llm-optimized+openrouter': '#f08c4a' };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

function chart(r) {
  const rowH = 34, left = 210, barW = 380, top = 8;
  const h = top + r.stats.length * rowH + 22;
  const x = (v) => left + v * barW;
  let svg = `<svg viewBox="0 0 ${left + barW + 150} ${h}" role="img" aria-label="Success rate per variant for ${esc(r.instance)}">`;
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    svg += `<line x1="${x(t)}" y1="${top}" x2="${x(t)}" y2="${h - 22}" class="grid"/><text x="${x(t)}" y="${h - 6}" class="tick">${t * 100}%</text>`;
  }
  r.stats.forEach((s, i) => {
    const y = top + i * rowH, cy = y + rowH / 2;
    const colour = COLOURS[s.variant] ?? '#888';
    svg += `<text x="${left - 10}" y="${cy + 4}" class="name">${esc(LABEL[s.variant] ?? s.variant)}</text>`;
    svg += `<rect x="${left}" y="${y + 6}" width="${Math.max(1, s.rate * barW)}" height="${rowH - 12}" rx="3" fill="${colour}"/>`;
    svg += `<line x1="${x(s.lo)}" y1="${cy}" x2="${x(s.hi)}" y2="${cy}" class="ci"/>` +
      `<line x1="${x(s.lo)}" y1="${cy - 5}" x2="${x(s.lo)}" y2="${cy + 5}" class="ci"/>` +
      `<line x1="${x(s.hi)}" y1="${cy - 5}" x2="${x(s.hi)}" y2="${cy + 5}" class="ci"/>`;
    svg += `<text x="${left + barW + 10}" y="${cy + 4}" class="val">${pct(s.rate)}  <tspan class="n">${s.k}/${s.n}</tspan></text>`;
  });
  return svg + '</svg>';
}

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Solver comparison</title>
<style>
  :root { --bg:#f5f7fa; --card:#fff; --text:#172033; --muted:#5b6780; --line:#dde3ee; --good:#1b7f45; --bad:#b3261e; }
  @media (prefers-color-scheme: dark) { :root { --bg:#10141c; --card:#1a202c; --text:#e8ecf4; --muted:#9aa6bd; --line:#2a3345; --good:#5fd08a; --bad:#ff8a80; } }
  body { font-family: system-ui, Arial, sans-serif; background: var(--bg); color: var(--text); margin: 0; padding: 24px 16px 48px; }
  main { max-width: 900px; margin: 0 auto; }
  h1 { margin: 0 0 4px; } .sub { color: var(--muted); margin: 0 0 24px; }
  section { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px 20px; margin-bottom: 20px; }
  h2 { margin: 0 0 8px; font-size: 18px; } h2 small { color: var(--muted); font-weight: normal; }
  svg { width: 100%; height: auto; display: block; }
  .grid { stroke: var(--line); } .tick { fill: var(--muted); font-size: 11px; text-anchor: middle; }
  .name { fill: var(--text); font-size: 13px; text-anchor: end; } .val { fill: var(--text); font-size: 13px; font-weight: 600; } .n { fill: var(--muted); font-weight: normal; font-size: 11px; }
  .ci { stroke: var(--text); stroke-width: 1.5; opacity: .75; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; margin-top: 10px; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); } th { color: var(--muted); font-weight: 600; }
  .up { color: var(--good); font-weight: 700; } .down { color: var(--bad); font-weight: 700; } .flat { color: var(--muted); }
  .note { color: var(--muted); font-size: 12px; margin-top: 8px; }
</style></head><body><main>
<h1>Does the LLM beat the non-LLM methods?</h1>
<p class="sub">Success rate = valid colouring found within the step budget. Whiskers: 95% confidence interval. Paired tests use the same seeds for every variant.</p>
${report.map(r => `<section>
<h2>${esc(r.instance)} <small>budget ${r.budget} steps per attempt</small></h2>
${chart(r)}
${r.tests.length ? `<table><tr><th>Paired comparison</th><th>Seeds</th><th>Success</th><th>Only left</th><th>Only right</th><th>p</th><th>Verdict</th></tr>
${r.tests.map(t => `<tr><td>${esc(t.title)}</td><td>${t.n}</td><td>${t.kA} vs ${t.kB}</td><td>${t.onlyA}</td><td>${t.onlyB}</td><td>${fmtP(t.p)}</td>
<td class="${t.verdict.startsWith('SIGNIFICANT improvement') ? 'up' : t.verdict.startsWith('SIGNIFICANTLY') ? 'down' : 'flat'}">${t.verdict}</td></tr>`).join('')}</table>` : ''}
<p class="note">Steps spent per run (failures included): ${r.stats.map(s => `${esc(LABEL[s.variant] ?? s.variant)} ${Math.round(s.steps)}`).join(' · ')}. LLM calls per run: ${r.stats.filter(s => s.calls > 0).map(s => `${esc(LABEL[s.variant] ?? s.variant)} ${s.calls.toFixed(1)}`).join(' · ') || 'none'}.</p>
</section>`).join('\n')}
</main></body></html>`;
fs.writeFileSync(path.join(RESULTS_DIR, outName + '.html'), html);

// ---- console ----

for (const r of report) {
  console.log(`\n${r.instance} (budget ${r.budget})`);
  for (const s of r.stats) console.log('  ' + (LABEL[s.variant] ?? s.variant).padEnd(36) + `${s.k}/${s.n} (${pct(s.rate)})  CI ${pct(s.lo)}-${pct(s.hi)}  steps/run ${Math.round(s.steps)}  LLM calls ${s.calls.toFixed(1)}`);
  for (const t of r.tests) console.log(`  > ${t.title}: ${t.kA} vs ${t.kB} on ${t.n} seeds, only-left ${t.onlyA}, only-right ${t.onlyB}, p=${fmtP(t.p)} -> ${t.verdict}`);
}
console.log(`\nWrote results/${outName}.md and results/${outName}.html`);
