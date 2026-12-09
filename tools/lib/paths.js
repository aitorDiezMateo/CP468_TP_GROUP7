// Canonical locations in the repository, so no script builds paths by hand.
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

module.exports = {
  ROOT,
  NODES_DIR: path.join(ROOT, 'src', 'nodes'),         // JavaScript of each workflow Code node
  WORKFLOW_FILE: path.join(ROOT, 'workflow', 'map-colouring-csp.json'),
  INSTANCES_DIR: path.join(ROOT, 'data', 'instances'), // CSP inputs (regions, edges, colours)
  SYNTHETIC_DIR: path.join(ROOT, 'data', 'instances', 'synthetic'),
  GEO_DIR: path.join(ROOT, 'data', 'geo'),             // polygons for the visualization
  TEXT_DIR: path.join(ROOT, 'data', 'text'),           // plain-text map descriptions + ground truth
  RESULTS_DIR: path.join(ROOT, 'results'),
  SUBMISSION_DIR: path.join(ROOT, 'submission'),
  TEMPLATE_FILE: path.join(ROOT, 'tools', 'build', 'template.html')
};
