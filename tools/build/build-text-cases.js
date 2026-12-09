// Builds natural-language test cases for the "LLM as modelling interface" experiment from the existing maps.
// For each case: data/text/<case>.txt (the description) and <case>.truth.json (the CSP it encodes, by region NAME).
// Every border is written once (under its first region); unary constraints and one irrelevant sentence are added.
//
// Usage: node tools/build/build-text-cases.js
const fs = require('fs');
const path = require('path');
const { ROOT, TEXT_DIR: outDir, GEO_DIR } = require('../lib/paths');
fs.mkdirSync(outDir, { recursive: true });

const cases = [
  { name: 'Australia', csp: 'data/instances/Australia_3colours.json', geo: 'australia', colors: 3,
    fixed: { WA: 'Red' }, forbidden: { T: ['Green'] },
    noise: 'The map was drawn in 1998 and the cartographer was fond of kangaroos.' },
  { name: 'SouthAmerica', csp: 'data/instances/SouthAmerica_4colours.json', geo: 'south-america', colors: 4,
    fixed: {}, forbidden: { BRA: ['Red'], ARG: ['Blue'] },
    noise: 'Football is very popular in most of these countries, but that does not matter here.' },
  { name: 'Europe', csp: 'data/instances/Europe_4colours.json', geo: 'europe', colors: 4,
    fixed: { FRA: 'Blue', DEU: 'Red' }, forbidden: { ITA: ['Green'], POL: ['Yellow'] },
    noise: 'Some of these countries are islands; the number of inhabitants is irrelevant to the colouring.' }
];

for (const c of cases) {
  const csp = JSON.parse(fs.readFileSync(path.join(ROOT, c.csp), 'utf8'));
  const geo = JSON.parse(fs.readFileSync(path.join(GEO_DIR, c.geo + '.geo.json'), 'utf8'));
  const nameOf = Object.fromEntries(geo.features.filter(f => f.code).map(f => [f.code, f.name]));
  for (const r of csp.regions) if (!nameOf[r]) throw new Error(c.name + ': no name for ' + r);

  const regions = csp.regions;
  const lines = [];
  lines.push('We have a map with ' + regions.length + ' regions: ' + regions.map(r => nameOf[r]).join(', ') + '.');

  // each border once, grouped under the first region (in list order) of the pair
  const index = Object.fromEntries(regions.map((r, i) => [r, i]));
  const byFirst = {};
  for (const [a, b] of csp.edges) {
    const [x, y] = index[a] < index[b] ? [a, b] : [b, a];
    (byFirst[x] ??= []).push(y);
  }
  const list = names => names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  for (const r of regions) {
    if (byFirst[r]) lines.push(nameOf[r] + ' shares a border with ' + list(byFirst[r].map(n => nameOf[n])) + '.');
  }
  lines.push(c.noise);

  const colors = csp.colors.slice(0, c.colors);
  lines.push('We want to colour the map using these ' + colors.length + ' colours: ' + colors.join(', ') + '. Regions that share a border must get different colours.');
  for (const [r, col] of Object.entries(c.fixed)) lines.push(nameOf[r] + ' must be ' + col + '.');
  for (const [r, cols] of Object.entries(c.forbidden)) lines.push(nameOf[r] + ' cannot be ' + cols.join(' or ') + '.');

  const truth = {
    regions: regions.map(r => nameOf[r]),
    edges: csp.edges.map(([a, b]) => [nameOf[a], nameOf[b]]),
    colors,
    fixed: Object.fromEntries(Object.entries(c.fixed).map(([r, col]) => [nameOf[r], col])),
    forbidden: Object.fromEntries(Object.entries(c.forbidden).map(([r, cols]) => [nameOf[r], cols]))
  };
  fs.writeFileSync(path.join(outDir, c.name + '.txt'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, c.name + '.truth.json'), JSON.stringify(truth, null, 1));
  console.log(c.name, regions.length, 'regions', csp.edges.length, 'edges', fs.statSync(path.join(outDir, c.name + '.txt')).size, 'bytes');
}
