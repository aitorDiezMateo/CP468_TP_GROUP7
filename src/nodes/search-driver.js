// Search Driver: one attempt of randomized backtracking, then it reports how it ended.
//
// "basic" and "llm":                  chronological backtracking, random variable and value order.
// "optimized" and "llm-optimized":    MRV (fewest legal colours first, then most unassigned neighbours),
//                                     forward checking, and LCV (least constraining value: try first the
//                                     colour that removes the fewest options from the unassigned neighbours).
//                                     LCV can be switched off with lcv: false (used to measure its effect).
// hints.priority (set by the LLM advisor): regions to colour first. In basic mode they form the start
// of the variable order; in optimized mode they only break MRV ties, so the search stays complete.
const s = $input.first().json;
const {regions, colors, adj, dynamicOps } = s;
const solver = s.solver ?? "optimized";
const optimized = solver === "optimized" || solver === "llm-optimized";
const useLcv = s.lcv ?? true;
const useAc3 = s.ac3 ?? false;
let seed = s.seed;
const attempt = s.attempt ?? 0;
const prevSteps = s.steps ?? 0;
const prevBack = s.backtracks ?? 0;
const maxAttempts = s.maxAttempts;
// Unary constraints (fixed or forbidden colours) arrive as a list of allowed colours per region
const allowedOf = r => s.allowed?.[r] ?? colors;
const priority = (s.hints?.priority ?? []).filter(r => regions.includes(r));

// dynamicOps: pending live changes to the CSP. Once this attempt ends (solved or not) the route goes to the
// Dynamic Update node, which applies them and clears dynamicOps; the next attempt searches the modified CSP.

function random() {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const assignment = {};
const events = [];
let steps = 0;
let backtracks = 0;
const budget = s.budget;
let exhausted = false;

// Failure statistics, used to tell the LLM where the search got stuck.
// A dead end is a region left with no legal colour at all: that is where the real conflict is,
// unlike the regions the search merely backtracks through.
const deadEnds = {};
const blame = (region) => { deadEnds[region] = (deadEnds[region] ?? 0) + 1; };
let deepest = {};
let deepestSize = 0;

function assign(region, color) {
  assignment[region] = color;
  events.push({
    type: "assign",
    region,
    color,
    assignment: { ...assignment }
  });

  const size = Object.keys(assignment).length;
  if (size > deepestSize) {
    deepestSize = size;
    deepest = { ...assignment };
  }
}

function undo(region, color) {
  delete assignment[region];
  backtracks++;
  events.push({
    type: "backtrack",
    region,
    color,
    assignment: { ...assignment }
  });
}

// ---- basic: chronological backtracking ----

const order = [...priority, ...shuffle(regions.filter(r => !priority.includes(r)))];

function solveBasic() {
  if (Object.keys(assignment).length === regions.length) {
    return true;
  }

  const region = order.find(r => !(r in assignment));
  let anyLegal = false;

  for (const color of shuffle(allowedOf(region))) {
    if (steps >= budget) {
      exhausted = true;
      return false;
    }

    steps++;

    if (adj[region].every(neighbour => assignment[neighbour] !== color)) {
      anyLegal = true;
      assign(region, color);
      if (solveBasic()) {
        return true;
      }
      undo(region, color);
      if (exhausted) {
        return false;
      }
    }
  }

  if (!anyLegal) {
    blame(region);
  }
  return false;
}

// ---- optimized: MRV + forward checking ----

// Remaining legal colours per region. Forward checking keeps these up to date.
const domains = {};
for (const r of regions) {
  domains[r] = [...allowedOf(r)];
}

const rank = r => priority.includes(r) ? priority.indexOf(r) : Infinity;

// MRV: pick the unassigned region with the fewest legal colours left.
// Ties go to the region with the most unassigned neighbours (degree), then to the LLM priority, then to a random one.
function selectRegion() {
  let best = [];
  let bestSize = Infinity;
  let bestDegree = -1;

  for (const r of regions) {
    if (r in assignment) continue;
    const size = domains[r].length;
    const degree = adj[r].filter(n => !(n in assignment)).length;

    if (size < bestSize || (size === bestSize && degree > bestDegree)) {
      best = [r];
      bestSize = size;
      bestDegree = degree;
    } else if (size === bestSize && degree === bestDegree) {
      best.push(r);
    }
  }

  const bestRank = Math.min(...best.map(rank));
  best = best.filter(r => rank(r) === bestRank);
  return best[Math.floor(random() * best.length)];
}

// LCV: order the colours of a region from least to most constraining, i.e. by how many unassigned
// neighbours still have that colour available (assigning it would remove it from all of them).
// The colours are shuffled first and the sort is stable, so ties keep a random order and the random
// number sequence is the same with LCV on or off.
function orderValues(region) {
  const values = shuffle(domains[region]);
  if (!useLcv) return values;
  const cost = {};
  for (const c of values) {
    cost[c] = adj[region].filter(n => !(n in assignment) && domains[n].includes(c)).length;
  }
  return values.sort((a, b) => cost[a] - cost[b]);
}

// Forward checking: remove the colour from every unassigned neighbour.
// ok is false if a neighbour is left with no colours (wipe-out).
function forwardCheck(region, color) {
  const pruned = [];
  let ok = true;
  let wiped = null;

  for (const neighbour of adj[region]) {
    if (neighbour in assignment) continue;
    if (domains[neighbour].includes(color)) {
      domains[neighbour] = domains[neighbour].filter(c => c !== color);
      pruned.push(neighbour);
      if (domains[neighbour].length === 0) {
        ok = false;
        wiped = neighbour;
        break;
      }
    }
  }

  return { ok, pruned, wiped };
}

function restore(pruned, color) {
  for (const neighbour of pruned) {
    domains[neighbour].push(color);
  }
}

// AC-3 / MAC (Maintaining Arc Consistency) for binary != constraints.
// Enforces arc consistency over all unassigned variables reachable from initialQueue.
function ac3(initialQueue, assignedRegion = null, assignedColor = null) {
  const queue = [...initialQueue];
  const pruned = [];
  while (queue.length > 0) {
    const [xi, xj] = queue.shift();
    if (xi in assignment || xi === assignedRegion) continue;
    const dj = xj === assignedRegion ? [assignedColor]
      : (xj in assignment ? [assignment[xj]] : domains[xj]);
    if (dj.length === 0) return { ok: false, pruned, wiped: xj };
    if (dj.length === 1) {
      const val = dj[0];
      if (domains[xi].includes(val)) {
        domains[xi] = domains[xi].filter(c => c !== val);
        pruned.push([xi, val]);
        if (domains[xi].length === 0) return { ok: false, pruned, wiped: xi };
        for (const xk of adj[xi]) {
          if (xk !== xj && !(xk in assignment) && xk !== assignedRegion) {
            queue.push([xk, xi]);
          }
        }
      }
    }
  }
  return { ok: true, pruned, wiped: null };
}

function restorePairs(pruned) {
  for (const [r, c] of pruned) {
    domains[r].push(c);
  }
}

function solveOptimized() {
  if (Object.keys(assignment).length === regions.length) {
    return true;
  }

  const region = selectRegion();

  for (const color of orderValues(region)) {
    if (steps >= budget) {
      exhausted = true;
      return false;
    }

    steps++;

    const check = useAc3
      ? ac3(adj[region].filter(n => !(n in assignment)).map(n => [n, region]), region, color)
      : forwardCheck(region, color);
    const { ok, pruned, wiped } = check;

    if (!ok) {
      blame(wiped);
    }

    if (ok) {
      assign(region, color);
      if (solveOptimized()) {
        return true;
      }
      undo(region, color);
    }

    if (useAc3) restorePairs(pruned);
    else restore(pruned, color);

    if (exhausted) {
      return false;
    }
  }

  return false;
}

let preCheckOk = true;
if (optimized && useAc3) {
  const allArcs = [];
  for (const r of regions) {
    for (const n of adj[r]) allArcs.push([r, n]);
  }
  const initRes = ac3(allArcs);
  preCheckOk = initRes.ok;
  if (!preCheckOk) blame(initRes.wiped);
}

const solved = optimized ? (preCheckOk && solveOptimized()) : solveBasic();

let status = solved ? "solved": (exhausted ? "stalled" : "failed");
let reason = null;

if (status === "stalled" && attempt + 1 >= maxAttempts) {
  status = "failed";
  reason = "max attempts reached";
}

// Where to go next: finish, plain restart, ask the advisor (LLM or mock) before restarting, relax an unsolvable problem, or dynamic update
let route = "done";
if (status === "stalled") {
  const canAsk = solver.startsWith("llm") && (s.llmCalls ?? 0) < (s.llm?.maxCalls ?? 0);
  route = canAsk ? (s.llm.advisor === "mock" ? "mock" : "api") : "retry";
}

// The search ended without hitting the budget and found nothing: the problem has no solution.
// If relaxation is enabled, find out why and relax the problem instead of giving up.
if (status === "failed" && reason === null && s.relax?.enabled && s.relax.rounds < s.relax.maxRounds) {
  route = "relax";
}

// Pending dynamic operations are applied as soon as this attempt ends, whatever its outcome
if (dynamicOps && dynamicOps.length > 0) {
  route = "dynamic";
}

const stuck = Object.entries(deadEnds)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 3)
  .map(([region, count]) => ({ region, count }));

return [{json: {
  ...s,
  status,
  reason,
  route,
  assignment: solved ? assignment : {},
  events,
  steps: prevSteps + steps,
  backtracks: prevBack + backtracks,
  attempt: attempt + 1,
  seed: s.seed + 1,
  stallInfo: status === "stalled" ? { stuck, deepest, deepestSize } : null
}}];
