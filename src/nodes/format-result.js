// Format Result: independent check of the solution, plus the metrics used by the benchmark.
// "valid" is checked against the problem that was actually solved: if borders were ignored (relaxation)
// or a colour was added, that is the relaxed problem. "violatedBorders" counts the ORIGINAL borders
// that ended up with the same colour on both sides.
const r = $input.first().json;
const {regions, adj, colors, allowed} = r;

// An empty problem from a failed description parse is not a solved problem
const unparsed = !!r.parsing?.error && regions.length === 0;
let valid = r.status === "solved" && regions.every(x => x in r.assignment && (allowed[x] ?? colors).includes(r.assignment[x]));
if (unparsed) valid = false;
if(valid) {
  for (const reg of regions) {
    for (const neighbour of adj[reg]) {
      if (r.assignment[reg] === r.assignment[neighbour]) {
        valid = false;
      }
    }
  }
}

const violatedBorders = r.status === "solved"
  ? r.originalEdges.filter(([a, b]) => r.assignment[a] === r.assignment[b]).length
  : null;

const out = {
  solver: r.solver,
  status: unparsed ? "failed" : r.status,
  valid,
  reason: unparsed ? "the description could not be turned into a CSP: " + r.parsing.error : r.reason,
  regions: r.regions,
  colors: r.colors,
  assignment: r.assignment,
  steps: r.steps,
  backtracks: r.backtracks,
  attempts: r.attempt,
  llmCalls: r.llmCalls,
  llmLatencyMs: r.llmLatencyMs,
  llmTokens: r.llmTokens,
  llmLog: r.llmLog,
  hints: r.hints.priority,
  relaxation: r.relax.enabled ? {
    advisor: r.relax.advisor,
    rounds: r.relax.rounds,
    droppedBorders: r.relax.dropped.length,
    dropped: r.relax.dropped,
    addedColors: r.relax.addedColors,
    violatedBorders,
    calls: r.relax.calls,
    latencyMs: r.relax.latencyMs,
    tokens: r.relax.tokens,
    log: r.relax.log
  } : null,
  parsing: r.parsing ? {
    ...r.parsing,
    csp: { regions: r.regions, edges: r.originalEdges, colors: r.originalColors, fixed: r.fixed, forbidden: r.forbidden }
  } : null,
  dynamicUpdates: r.dynamicLog?.length ?? 0,
  edges: r.edges,
  format: r.format,
  events: r.events
};

// The JSON response is for machines (benchmark): keep it small
if (r.format === "json") {
  out.eventCount = out.events.length;
  delete out.events;
  delete out.edges;
  delete out.regions;
}

return [{json: out}];
