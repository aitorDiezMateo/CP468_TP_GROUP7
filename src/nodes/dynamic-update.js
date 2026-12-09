// Dynamic Update: applies live CSP modifications (add/remove regions, change edges, change domains, colours, pins)
// to the running problem. The Search Driver sends the state here when dynamicOps are pending; the counters
// (steps, backtracks, attempts, LLM usage) are kept and the next search attempt works on the modified CSP.
const s = $input.first().json;
const { dynamicOps, ...state } = s;
if (!dynamicOps || dynamicOps.length === 0) return [{json: state}];

const ops = Array.isArray(dynamicOps) ? dynamicOps : [dynamicOps];
let { regions, edges, colors, allowed, fixed, forbidden, assignment, adj } = s;

// Deep copy mutable structures
regions = [...regions];
edges = edges.map(e => [...e]);
allowed = { ...allowed };
for (const r of regions) allowed[r] = [...(allowed[r] || [])];
adj = { ...adj };
for (const r of regions) adj[r] = [...(adj[r] || [])];
fixed = { ...fixed };
forbidden = { ...forbidden };
assignment = { ...assignment };

const key = (a, b) => [a, b].sort().join("|");
const removedKeys = new Set();
const addedEdges = [];
const edgeSet = new Set(edges.map(([a, b]) => key(a, b)));

for (const op of ops) {
  switch (op.type) {
    case "addRegion": {
      const { region, color, neighbors = [], domain } = op;
      if (regions.includes(region)) break;
      regions.push(region);
      adj[region] = [];
      allowed[region] = domain ? [...domain] : [...colors];
      if (color) { fixed[region] = color; assignment[region] = color; }
      for (const n of neighbors) {
        if (!regions.includes(n)) continue;
        const k = key(region, n);
        if (!edgeSet.has(k)) {
          edges.push([region, n]);
          addedEdges.push([region, n]);
          removedKeys.delete(k);
          edgeSet.add(k);
          adj[region].push(n);
          adj[n].push(region);
        }
      }
      break;
    }
    case "removeRegion": {
      const { region } = op;
      if (!regions.includes(region)) break;
      // Remove from assignment
      delete assignment[region];
      delete fixed[region];
      delete forbidden[region];
      // Remove edges
      edges = edges.filter(([a, b]) => a !== region && b !== region);
      for (const n of adj[region] || []) {
        adj[n] = (adj[n] || []).filter(x => x !== region);
      }
      delete adj[region];
      delete allowed[region];
      regions = regions.filter(r => r !== region);
      break;
    }
    case "addEdge": {
      const { a, b } = op;
      if (!regions.includes(a) || !regions.includes(b) || a === b) break;
      const k = key(a, b);
      if (edgeSet.has(k)) break;
      edges.push([a, b]);
      addedEdges.push([a, b]);
      removedKeys.delete(k);
      edgeSet.add(k);
      adj[a].push(b);
      adj[b].push(a);
      // If both assigned and conflict, mark for backtracking
      if (assignment[a] && assignment[b] && assignment[a] === assignment[b]) {
        state.conflict = { a, b, color: assignment[a] };
      }
      break;
    }
    case "removeEdge": {
      const { a, b } = op;
      const k = key(a, b);
      if (!edgeSet.has(k)) break;
      edges = edges.filter(([u, v]) => key(u, v) !== k);
      removedKeys.add(k);
      edgeSet.delete(k);
      adj[a] = adj[a].filter(x => x !== b);
      adj[b] = adj[b].filter(x => x !== a);
      break;
    }
    case "setDomain": {
      const { region, domain } = op;
      if (!regions.includes(region)) break;
      allowed[region] = [...domain];
      // If assigned color no longer in domain, unassign
      if (assignment[region] && !domain.includes(assignment[region])) {
        delete assignment[region];
        delete fixed[region];
      }
      break;
    }
    case "addColor": {
      const { color } = op;
      if (colors.includes(color)) break;
      colors = [...colors, color];
      for (const r of regions) {
        if (!fixed[r]) allowed[r].push(color);
      }
      break;
    }
    case "removeColor": {
      const { color } = op;
      if (!colors.includes(color)) break;
      colors = colors.filter(c => c !== color);
      for (const r of regions) {
        allowed[r] = allowed[r].filter(c => c !== color);
        if (assignment[r] === color) {
          delete assignment[r];
          delete fixed[r];
        }
      }
      break;
    }
    case "pinRegion": {
      const { region, color } = op;
      if (!regions.includes(region) || !colors.includes(color)) break;
      fixed[region] = color;
      assignment[region] = color;
      allowed[region] = [color];
      break;
    }
    case "unpinRegion": {
      const { region } = op;
      if (!regions.includes(region)) break;
      delete fixed[region];
      delete assignment[region];
      allowed[region] = [...colors];
      break;
    }
  }
}

// Rebuild adjacency from edges to ensure consistency
adj = {};
for (const r of regions) adj[r] = [];
for (const [a, b] of edges) {
  adj[a].push(b);
  adj[b].push(a);
}

// originalEdges is the reference for "violatedBorders" in Format Result: keep it consistent with the new CSP
const originalEdges = [...(state.originalEdges ?? []), ...addedEdges]
  .filter(([a, b]) => regions.includes(a) && regions.includes(b) && !removedKeys.has(key(a, b)));

return [{json: {
  ...state,
  regions,
  edges,
  originalEdges,
  colors,
  allowed,
  fixed,
  forbidden,
  assignment,
  adj,
  dynamicApplied: true,
  dynamicLog: [...(state.dynamicLog || []), { ops, timestamp: Date.now() }]
}}];