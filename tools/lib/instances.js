// Catalog of the CSP instances under data/instances/ (and data/instances/synthetic/).
// An instance is named after its file, without ".json" (e.g. "Europe_4colours").
const fs = require('fs');
const path = require('path');
const { INSTANCES_DIR, SYNTHETIC_DIR } = require('./paths');

/** { name: absolute file path } for every instance. */
function catalog() {
  const found = {};
  for (const dir of [INSTANCES_DIR, SYNTHETIC_DIR]) {
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.json')) found[f.replace(/\.json$/, '')] = path.join(dir, f);
    }
  }
  return found;
}

/** Loads one instance by name; throws if it does not exist. */
function loadInstance(name) {
  const file = catalog()[name];
  if (!file) throw new Error('Unknown instance: ' + name);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

module.exports = { catalog, loadInstance };
