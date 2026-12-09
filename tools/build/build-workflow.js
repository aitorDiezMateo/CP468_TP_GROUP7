// Assembles "workflow/map-colouring-csp.json" (the n8n workflow) from the readable sources:
//   src/nodes/*.js                            JavaScript of each Code node
//   tools/build/template.html HTML page of the visualization
//   data/geo/*.geo.json       map polygons embedded in the visualization node
// Run it after changing any of them, then redeploy with scripts/deploy.ps1.
//
// Usage: node tools/build/build-workflow.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { NODES_DIR, WORKFLOW_FILE: workflowFile, GEO_DIR: geoDir, TEMPLATE_FILE } = require('../lib/paths');
const readNode = (file) => fs.readFileSync(path.join(NODES_DIR, file), 'utf8');

// Keep the ids of the existing workflow and nodes so n8n treats this as an update
const raw = fs.readFileSync(workflowFile, 'utf8');
const eol = raw.includes('\r\n') ? '\r\n' : '\n';
const old = JSON.parse(raw);
// A node may have been renamed by an earlier build, so look it up under any of its names
const oldNode = (...names) => names.map(n => old.nodes.find(x => x.name === n)).find(Boolean);
const uuid = (seed) => {
  const h = crypto.createHash('md5').update(seed).digest('hex');
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join('-');
};
const idFor = (name, previous) => oldNode(name, previous)?.id ?? uuid('node:' + name);

// ---- visualization code (template + every embedded map) ----

function visualizationCode() {
  const template = fs.readFileSync(TEMPLATE_FILE, 'utf8');
  const maps = {};
  for (const file of fs.readdirSync(geoDir).filter(f => f.endsWith('.geo.json')).sort()) {
    maps[file.replace('.geo.json', '')] = JSON.parse(fs.readFileSync(path.join(geoDir, file), 'utf8'));
  }
  return [
    '// Builds a self-contained HTML page (no external requests) that replays the search on a map.',
    '// Template is stored as a string; __DATA__ and __GEO__ are replaced below.',
    'const TEMPLATE = ' + JSON.stringify(template) + ';',
    '',
    '// Simplified polygons per map. Sources: rowanhogan/australian-states, datasets/geo-countries.',
    '// Regenerate with tools/build/build-regions.js and tools/build/build-workflow.js.',
    'const MAPS = ' + JSON.stringify(maps) + ';',
    '',
    'const data = $input.first().json;',
    '',
    '// Use the map that covers most of the regions in the request.',
    'let map = null;',
    'let bestCovered = -1;',
    'for (const m of Object.values(MAPS)) {',
    '  const codes = new Set(m.features.map(f => f.code).filter(Boolean));',
    '  const covered = (data.regions ?? []).filter(r => codes.has(r)).length;',
    '  if (covered > bestCovered) {',
    '    map = m;',
    '    bestCovered = covered;',
    '  }',
    '}',
    '',
    'const payload = {',
    '  solver: data.solver,',
    '  status: data.status,',
    '  valid: data.valid,',
    '  reason: data.reason ?? null,',
    '  regions: data.regions ?? [],',
    '  colors: data.colors ?? [],',
    '  assignment: data.assignment ?? {},',
    '  events: data.events ?? [],',
    '  steps: data.steps,',
    '  backtracks: data.backtracks,',
    '  attempts: data.attempts,',
    '  llmCalls: data.llmCalls,',
    '  relaxation: data.relaxation ?? null',
    '};',
    '',
    '// Escape "<" so the JSON cannot close the <script> tag, and use function replacers so "$" is not interpreted.',
    'const safe = (obj) => JSON.stringify(obj).replace(/</g, "\\\\u003c");',
    'const html = TEMPLATE',
    '  .replace("__DATA__", () => safe(payload))',
    '  .replace("__GEO__", () => safe(map));',
    '',
    'return [{ json: { html } }];',
    ''
  ].join('\n');
}

// ---- node builders ----

const codeNode = (name, jsCode, position, previous) => ({
  parameters: { jsCode },
  type: 'n8n-nodes-base.code',
  typeVersion: 2,
  position,
  id: idFor(name, previous),
  name
});

// Switch on a field of the item: rules = [[outputName, value], ...]
const switchNode = (name, field, rules, position, previous) => ({
  parameters: {
    rules: {
      values: rules.map(([outputKey, value]) => ({
        conditions: {
          options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
          conditions: [{
            id: uuid('rule:' + name + ':' + value),
            leftValue: '={{ $json.' + field + ' }}',
            rightValue: value,
            operator: { type: 'string', operation: 'equals' }
          }],
          combinator: 'and'
        },
        renameOutput: true,
        outputKey
      }))
    },
    options: {}
  },
  type: 'n8n-nodes-base.switch',
  typeVersion: 3.4,
  position,
  id: idFor(name, previous),
  name
});

const openRouterNode = (name, position, timeout) => ({
  parameters: {
    method: 'POST',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    sendBody: true,
    specifyBody: 'json',
    jsonBody: '={{ JSON.stringify($json.llmRequest) }}',
    options: { timeout }
  },
  type: 'n8n-nodes-base.httpRequest',
  typeVersion: 4.2,
  position,
  id: name === 'OpenRouter' ? uuid('node:OpenRouter') : uuid('node:' + name),
  name,
  retryOnFail: true,
  maxTries: 2,
  waitBetweenTries: 4000,
  onError: 'continueRegularOutput',
  credentials: { httpHeaderAuth: { id: 'openrouter-header-auth', name: 'OpenRouter' } }
});

const X = (i) => 16 + 224 * i;

const webhook = {
  parameters: { httpMethod: 'POST', path: 'map-colouring', responseMode: 'responseNode', options: {} },
  type: 'n8n-nodes-base.webhook',
  typeVersion: 2.2,
  position: [X(0), 0],
  id: idFor('Webhook'),
  name: 'Webhook',
  webhookId: oldNode('Webhook')?.webhookId ?? '4edefd46-b107-49fe-85b7-8f9df21070a0'
};

const nodes = [
  webhook,
  // Input: a ready CSP, or a text description that the LLM turns into a CSP
  codeNode('Route Input', readNode('route-input.js'), [X(1), 0]),
  switchNode('Input Type', 'inputType', [['CSP', 'csp'], ['Text', 'text']], [X(2), 0]),
  codeNode('Build Parse Request', readNode('build-parse-request.js'), [X(3), -320]),
  openRouterNode('OpenRouter Parse', [X(4), -320], 120000),
  codeNode('Parse Description', readNode('parse-description.js'), [X(5), -320]),

  codeNode('Init CSP', readNode('init-csp.js'), [X(3), 0]),
  codeNode('Search Driver', readNode('search-driver.js'), [X(4), 0]),
  switchNode('Route', 'route', [['Done', 'done'], ['Retry', 'retry'], ['Mock advisor', 'mock'], ['LLM advisor', 'api'], ['Relax', 'relax'], ['Dynamic Update', 'dynamic']], [X(5), -16], 'Switch'),

  // Relaxation: the search proved there is no solution
  codeNode('Relax Analysis', readNode('relax-analysis.js'), [X(6), 640]),
  switchNode('Relax Advisor', 'relaxRoute', [['LLM', 'llm'], ['Baseline', 'baseline']], [X(7), 640]),
  codeNode('Build Relax Request', readNode('build-relax-request.js'), [X(8), 560]),
  openRouterNode('OpenRouter Relax', [X(9), 560], 90000),
  codeNode('Parse Relax Advice', readNode('parse-relax-advice.js'), [X(10), 560]),
  codeNode('Baseline Relax', readNode('baseline-relax.js'), [X(8), 800]),
  codeNode('Apply Relaxation', readNode('apply-relaxation.js'), [X(11), 680]),

  // LLM interface: ask for advice, then restart the search with the hints
  codeNode('Mock Advice', readNode('mock-advice.js'), [X(6), 208]),
  codeNode('Build LLM Request', readNode('build-llm-request.js'), [X(6), 416]),
  openRouterNode('OpenRouter', [X(7), 416], 60000),
  codeNode('Parse LLM Advice', readNode('parse-llm-advice.js'), [X(8), 416]),

  // Dynamic Update: live CSP modifications during search
  codeNode('Dynamic Update', readNode('dynamic-update.js'), [X(6), -288]),

  // Result and output
  codeNode('Format Result', readNode('format-result.js'), [X(6), -16]),
  switchNode('Output Format', 'format', [['JSON', 'json'], ['HTML', 'html']], [X(7), -16]),
  {
    parameters: { respondWith: 'json', responseBody: '={{ $json }}', options: {} },
    type: 'n8n-nodes-base.respondToWebhook',
    typeVersion: 1.5,
    position: [X(8), -112],
    id: uuid('node:Respond JSON'),
    name: 'Respond JSON'
  },
  codeNode('Generate Map Visualization', visualizationCode(), [X(8), 96]),
  {
    parameters: {
      respondWith: 'text',
      responseBody: '={{ $json.html }}',
      options: { responseHeaders: { entries: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }] } }
    },
    type: 'n8n-nodes-base.respondToWebhook',
    typeVersion: 1.5,
    position: [X(9), 96],
    id: idFor('Respond HTML', 'Respond to Webhook'),
    name: 'Respond HTML'
  }
];

const link = (node, index = 0) => ({ node, type: 'main', index });
const connections = {
  'Webhook': { main: [[link('Route Input')]] },
  'Route Input': { main: [[link('Input Type')]] },
  'Input Type': { main: [[link('Init CSP')], [link('Build Parse Request')]] },
  'Build Parse Request': { main: [[link('OpenRouter Parse')]] },
  'OpenRouter Parse': { main: [[link('Parse Description')]] },
  'Parse Description': { main: [[link('Init CSP')]] },
  'Init CSP': { main: [[link('Search Driver')]] },
  'Search Driver': { main: [[link('Route')]] },
  'Route': { main: [[link('Format Result')], [link('Search Driver')], [link('Mock Advice')], [link('Build LLM Request')], [link('Relax Analysis')], [link('Dynamic Update')]] },
  'Relax Analysis': { main: [[link('Relax Advisor')]] },
  'Relax Advisor': { main: [[link('Build Relax Request')], [link('Baseline Relax')]] },
  'Build Relax Request': { main: [[link('OpenRouter Relax')]] },
  'OpenRouter Relax': { main: [[link('Parse Relax Advice')]] },
  'Parse Relax Advice': { main: [[link('Apply Relaxation')]] },
  'Baseline Relax': { main: [[link('Apply Relaxation')]] },
  'Apply Relaxation': { main: [[link('Search Driver')]] },
  'Mock Advice': { main: [[link('Search Driver')]] },
  'Build LLM Request': { main: [[link('OpenRouter')]] },
  'OpenRouter': { main: [[link('Parse LLM Advice')]] },
  'Parse LLM Advice': { main: [[link('Search Driver')]] },
  'Dynamic Update': { main: [[link('Search Driver')]] },
  'Format Result': { main: [[link('Output Format')]] },
  'Output Format': { main: [[link('Respond JSON')], [link('Generate Map Visualization')]] },
  'Generate Map Visualization': { main: [[link('Respond HTML')]] }
};

const workflow = { ...old, nodes, connections, pinData: {} };
fs.writeFileSync(workflowFile, JSON.stringify(workflow, null, 2).replace(/\r?\n/g, eol));
console.log('workflow written:', nodes.length, 'nodes,', Math.round(fs.statSync(workflowFile).size / 1024) + ' KB');
