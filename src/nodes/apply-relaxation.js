// Apply Relaxation: removes the chosen borders (or adds a colour), then restarts the search on the relaxed problem.
// Steps keep accumulating, so the cost of the proofs and of the later search is counted together.
const s = $input.first().json;
const { obstructions, relaxDrop, relaxAddColors, ...state } = s;
const drop = relaxDrop ?? [];
const addColors = relaxAddColors ?? 0;

const key = (a, b) => [a, b].sort().join("|");
const dropped = new Set(drop.map(([a, b]) => key(a, b)));
const edges = s.edges.filter(([a, b]) => !dropped.has(key(a, b)));

const adj = {};
for (const r of s.regions) adj[r] = [];
for (const [a, b] of edges) {
  adj[a].push(b);
  adj[b].push(a);
}

// New colours go to every region that is not pinned to a colour
const spare = ["Yellow", "Orange", "Purple", "Pink", "Brown", "Grey"].filter(c => !s.colors.includes(c));
const newColors = spare.slice(0, addColors);
const colors = [...s.colors, ...newColors];
const allowed = {};
for (const r of s.regions) {
  allowed[r] = r in s.fixed ? s.allowed[r] : [...s.allowed[r], ...newColors];
}

return [{json: {
  ...state,
  edges,
  adj,
  colors,
  allowed,
  assignment: {},
  events: [],
  attempt: 0,
  status: null,
  reason: null,
  route: null,
  stallInfo: null,
  hints: { priority: [] },
  relax: {
    ...s.relax,
    rounds: s.relax.rounds + 1,
    dropped: [...s.relax.dropped, ...drop],
    addedColors: s.relax.addedColors + newColors.length
  }
}}];
