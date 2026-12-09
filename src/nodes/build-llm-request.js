// Build LLM Request: describes where the search got stuck and asks the LLM which regions to colour first.
// The task is deliberately small (a few regions around the dead ends) because free models cannot
// reliably produce a full ordering of dozens of regions.
const s = $input.first().json;
const { adj, colors } = s;
const info = s.stallInfo ?? { stuck: [], deepest: {} };

const stuckRegions = info.stuck.map(x => x.region);
let focus = [...new Set(stuckRegions.flatMap(r => [r, ...adj[r]]))];
// Grow outwards (neighbours of neighbours) so the model has enough regions to build a hint from
const wanted = Math.round(s.llm.maxPriority * 1.5);
while (focus.length > 0 && focus.length < wanted) {
  const before = focus.length;
  focus = [...new Set([...focus, ...focus.flatMap(r => adj[r])])];
  if (focus.length === before) break;
}
if (focus.length === 0) {
  // No dead end was recorded: fall back to the most connected regions
  focus = [...s.regions].sort((a, b) => adj[b].length - adj[a].length).slice(0, 12);
}
focus = focus.slice(0, 45);

const deadEndText = info.stuck.length
  ? info.stuck.map(x => x.region + " (" + x.count + " dead ends)").join(", ")
  : "none recorded";
const regionLines = focus.map(r =>
  r + ": neighbours " + adj[r].join(" ") + " | colour in the deepest partial assignment: " + (info.deepest[r] ?? "not coloured")
);

const prompt =
`A backtracking solver is colouring a map. Adjacent regions must get different colours. Colours: ${colors.join(", ")}.
The solver ran out of steps without finishing. Regions where it hit the most dead ends (every colour conflicted): ${deadEndText}.
Deepest partial assignment reached: ${Object.keys(info.deepest).length} of ${s.regions.length} regions coloured.

Relevant regions:
${regionLines.join("\n")}

Choose up to ${s.llm.maxPriority} of these regions that the solver should colour FIRST in its next attempt.
Order them as a connected chain: start with the most constrained region around the dead ends, and make each next
region a neighbour of one already listed, so conflicts show up early. Use only the region codes listed above.
Answer with ONLY a JSON object: {"priority": ["CODE", ...], "reason": "<one short sentence>"}`;

return [{json: {
  ...s,
  llmRequest: {
    model: s.llm.model,
    messages: [
      { role: "system", content: "You are an expert in constraint satisfaction. Reply with a JSON object only." },
      { role: "user", content: prompt }
    ],
    temperature: 0,
    max_tokens: 500,
    reasoning: { enabled: false },
    response_format: { type: "json_object" }
  },
  llmStartedAt: Date.now(),
  llmAllowed: focus
}}];
