// Relax Analysis: the search PROVED there is no solution. Before anyone decides what to relax, find out why.
// No LLM here. It looks for obstructions: a region (the centre) whose neighbours cannot be coloured with one
// colour less than the palette, which makes the centre impossible to colour. With 3 colours that is an odd "wheel"
// (e.g. Luxembourg touching Belgium, Germany and France, which touch each other). Ignoring ANY border inside an
// obstruction fixes that obstruction. Each obstruction is a list of borders.
// If no wheel is found, a minimal group of regions that cannot be coloured is used instead.
const s = $input.first().json;
const { regions, adj, colors } = s;
const k = colors.length;

// Can the sub-graph induced by `nodes` be coloured with k colours? (DSATUR backtracking, colours interchangeable)
function colourable(nodes, k) {
  const inSet = new Set(nodes);
  const colour = {};

  function solve(left, usedMax) {
    if (left === 0) return true;
    let best = null;
    let bestSat = -1;
    let bestDeg = -1;
    let bestUsed = null;
    for (const v of nodes) {
      if (v in colour) continue;
      const used = new Set();
      let deg = 0;
      for (const n of adj[v]) {
        if (!inSet.has(n)) continue;
        deg++;
        if (n in colour) used.add(colour[n]);
      }
      if (used.size > bestSat || (used.size === bestSat && deg > bestDeg)) {
        best = v; bestSat = used.size; bestDeg = deg; bestUsed = used;
      }
    }
    for (let c = 0; c < k && c <= usedMax + 1; c++) {
      if (bestUsed.has(c)) continue;
      colour[best] = c;
      if (solve(left - 1, Math.max(usedMax, c))) return true;
      delete colour[best];
    }
    return false;
  }

  return solve(nodes.length, -1);
}

// Remove nodes one by one while the rest still cannot be coloured with k colours
function minimise(nodes, k) {
  let kept = [...nodes];
  for (const v of [...nodes]) {
    const without = kept.filter(x => x !== v);
    if (!colourable(without, k)) kept = without;
  }
  return kept;
}

const key = ([a, b]) => [a, b].sort().join("|");
const obstructions = [];
const seen = new Set();

function add(centre, members) {
  const set = new Set(members);
  const edges = [];
  for (const m of members) {
    if (centre !== null) edges.push([centre, m]);
    for (const n of adj[m]) {
      if (set.has(n) && m < n) edges.push([m, n]);
    }
  }
  const id = edges.map(key).sort().join(",");
  if (seen.has(id)) return;
  seen.add(id);
  obstructions.push({ centre, members, edges });
}

for (const v of regions) {
  if (adj[v].length < k) continue;
  if (!colourable(adj[v], k - 1)) {
    add(v, minimise(adj[v], k - 1));
  }
}

if (obstructions.length === 0) {
  // No wheel: find a minimal set of regions that cannot be coloured at all
  if (!colourable(regions, k)) add(null, minimise(regions, k));
}

// Smallest first; the seed varies the order of equal-size obstructions, so repeated runs differ
let seed = s.seed;
const random = () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const jitter = new Map(obstructions.map(o => [o, random()]));
obstructions.sort((a, b) => a.edges.length - b.edges.length || jitter.get(a) - jitter.get(b));

return [{json: {
  ...s,
  obstructions,
  relaxRoute: s.relax.advisor === "openrouter" ? "llm" : "baseline"
}}];
