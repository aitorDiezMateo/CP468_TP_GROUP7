// Init CSP: validates the request and builds the adjacency list and the initial solver state.
//
// Request body:
//   regions, edges, colors            the CSP
//   fixed      { region: colour }     the region must take this colour
//   forbidden  { region: [colours] }  the region may not take these colours
//   solver   "basic" | "optimized" | "llm" | "llm-optimized"   (default "optimized")
//   format   "html" | "json"                                    (default "html")
//   seed, budget, maxAttempts         search settings
//   lcv      true | false (default true)   least-constraining-value ordering in the optimized solvers
//   llm      { advisor: "openrouter" | "mock", model, maxCalls, maxPriority }   hints when the search stalls
//   relax    { enabled, advisor: "openrouter" | "greedy" | "random" | "addcolor", maxRounds, maxDrop }
//            what to do when the search PROVES there is no solution: ignore some borders (or add a colour) and retry
//   description                       free text; handled before this node (it becomes regions, edges, ...)
//   type      "map-coloring" | "exam-scheduling" | "job-shop" | "3d-graph-coloring" (auto-detected)
//   roomCapacity   (exam scheduling)  max exams per timeslot
//   machine, job    (job shop)        metadata for visualization
//   dynamicOps  [ {type, ...} ]       live changes to the CSP (addRegion, removeRegion, addEdge, removeEdge, setDomain,
//            addColor, removeColor, pinRegion, unpinRegion). They are applied by the Dynamic Update node once the
//            first search attempt ends, and the search then continues on the modified CSP (see dynamic-update.js)
const input = $input.first().json;
const body = input.body;

const regions = body.regions || [];
const edges = body.edges || [];
const colors = body.colors || ['Red', 'Green', 'Blue'];
const solver = body.solver ?? 'optimized';
const format = body.format ?? 'html';
const fixed = body.fixed ?? {};
const forbidden = body.forbidden ?? {};

// Detect CSP type and extract metadata
const type = body.type ?? (body.meta?.type ?? 'map-coloring');
const roomCapacity = body.roomCapacity;  // exam scheduling
const machine = body.machine;            // job shop
const job = body.job;                    // job shop
const meta = body.meta ?? {};

const dynamicOps = body.dynamicOps ?? [];
const opTypes = ['addRegion', 'removeRegion', 'addEdge', 'removeEdge', 'setDomain', 'addColor', 'removeColor', 'pinRegion', 'unpinRegion'];
if (!Array.isArray(dynamicOps)) throw new Error('dynamicOps must be an array');
for (const op of dynamicOps) {
  if (!op || !opTypes.includes(op.type)) throw new Error('dynamicOps: unknown operation type "' + op?.type + '". Use one of: ' + opTypes.join(', '));
}

const solvers = ['basic', 'optimized', 'llm', 'llm-optimized'];
if (!solvers.includes(solver)) {
  throw new Error('Unknown solver "' + solver + '". Use one of: ' + solvers.join(', '));
}
if (!['html', 'json'].includes(format)) {
  throw new Error('Unknown format "' + format + '". Use html or json');
}

const adj = {};
for (const r of regions) {
  adj[r] = []
}

for (const [a, b] of edges) {
  if (!(a in adj) || !(b in adj)) {
    throw new Error("The edge " + a + " - " + b + " connects a non-existing region");
  }
  if (a === b) {
    throw new Error("The edge " + a + " - " + b + " connects with a region with itself");
  }
  if (!adj[a].includes(b)) {
    adj[a].push(b);
  }
  if (!adj[b].includes(a)) {
    adj[b].push(a);
  }
}

// Unary constraints become the list of colours each region may use
for (const [r, c] of Object.entries(fixed)) {
  if (!(r in adj)) throw new Error("fixed: unknown region " + r);
  if (!colors.includes(c)) throw new Error("fixed: unknown colour " + c + " for " + r);
}
for (const r of Object.keys(forbidden)) {
  if (!(r in adj)) throw new Error("forbidden: unknown region " + r);
}
const allowed = {};
for (const r of regions) {
  allowed[r] = r in fixed ? [fixed[r]] : colors.filter(c => !(forbidden[r] ?? []).includes(c));
}

return [{json: {
  regions,
  colors,
  adj,
  edges,
  originalEdges: edges,
  originalColors: colors,
  fixed,
  forbidden,
  allowed,
  assignment: {},
  solver,
  format,
  lcv: body.lcv ?? true,
  ac3: body.ac3 ?? false,
  seed: body.seed ?? 42,
  budget: body.budget ?? 200,
  maxAttempts: body.maxAttempts ?? 5,
  llm: {
    advisor: body.llm?.advisor ?? 'openrouter',
    model: body.llm?.model ?? 'nvidia/nemotron-3.5-lightning:free',
    maxCalls: body.llm?.maxCalls ?? 3,
    maxPriority: body.llm?.maxPriority ?? 20   // how many regions a hint may fix at the start
  },
  llmCalls: 0,
  llmLatencyMs: 0,
  llmTokens: 0,
  llmLog: [],
  hints: { priority: [] },
  relax: {
    enabled: body.relax?.enabled ?? false,
    advisor: body.relax?.advisor ?? 'openrouter',
    maxRounds: body.relax?.maxRounds ?? 8,
    maxDrop: body.relax?.maxDrop ?? 25,
    rounds: 0,
    dropped: [],
    addedColors: 0,
    calls: 0,
    latencyMs: 0,
    tokens: 0,
    log: []
  },
  dynamicOps,
  dynamicLog: [],
  parsing: input.parsing ?? null,
  // CSP type metadata
  type,
  roomCapacity,
  machine,
  job,
  meta
}}]
