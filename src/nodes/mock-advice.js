// Mock Advice: a deterministic stand-in for the LLM (llm.advisor = "mock").
// It proposes the stuck regions and their most connected neighbours as the regions to colour first.
// Used to test the plumbing without API calls, and as a control: if the real LLM does no better than
// this rule, it adds nothing beyond a simple degree heuristic.
const s = $input.first().json;
const { adj } = s;
const stuck = s.stallInfo?.stuck ?? [];

const deadEnds = Object.fromEntries(stuck.map(x => [x.region, x.count]));
const candidates = new Set();
for (const { region } of stuck) {
  candidates.add(region);
  for (const n of adj[region]) {
    candidates.add(n);
  }
}
// Grow the set outwards (neighbours of neighbours) until there is enough to fill a hint
while (candidates.size > 0 && candidates.size < s.llm.maxPriority) {
  const before = candidates.size;
  for (const r of [...candidates]) {
    for (const n of adj[r]) {
      candidates.add(n);
    }
  }
  if (candidates.size === before) break;
}
if (candidates.size === 0) {
  s.regions.forEach(r => candidates.add(r));
}

const priority = [...candidates]
  .sort((a, b) => (deadEnds[b] ?? 0) - (deadEnds[a] ?? 0) || adj[b].length - adj[a].length || a.localeCompare(b))
  .slice(0, s.llm.maxPriority);

return [{json: {
  ...s,
  hints: { priority: [...new Set([...priority, ...s.hints.priority])].slice(0, s.llm.maxPriority) },
  llmCalls: s.llmCalls + 1,
  llmLog: [...s.llmLog, {
    call: s.llmCalls + 1,
    attempt: s.attempt,
    timestamp: new Date().toISOString(),
    advisor: "mock",
    stallInfo: s.stallInfo ? { stuck: s.stallInfo.stuck, deepestSize: s.stallInfo.deepestSize } : null,
    priority,
    latencyMs: 0,
    tokens: 0
  }]
}}];
