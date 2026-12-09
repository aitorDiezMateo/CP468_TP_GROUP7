// Parse Relax Advice: validates the borders the LLM wants to ignore.
// Only borders that appear in an obstruction (and exist on the map) are accepted. Any failure
// (HTTP error, bad JSON, nothing valid) means "no relaxation this round".
const s = $("Build Relax Request").first().json;
const res = $input.first().json;
const { llmRequest, llmStartedAt, ...state } = s;

const text = res.choices?.[0]?.message?.content ?? "";
let error = res.error ? String(res.error.message ?? JSON.stringify(res.error)).slice(0, 200) : null;
let reason = "";
let drop = [];

const key = (a, b) => [a, b].sort().join("|");
const allowedBorders = new Map();
for (const o of s.obstructions) {
  for (const [a, b] of o.edges) allowedBorders.set(key(a, b), [a, b]);
}

try {
  const parsed = JSON.parse(text.match(/\{[\s\S]*\}/)[0]);
  const proposed = Array.isArray(parsed.drop) ? parsed.drop : [];
  const seen = new Set();
  for (const pair of proposed) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const k = key(String(pair[0]), String(pair[1]));
    if (allowedBorders.has(k) && !seen.has(k)) {
      seen.add(k);
      drop.push(allowedBorders.get(k));
    }
  }
  drop = drop.slice(0, s.relax.maxDrop);
  reason = String(parsed.reason ?? "").slice(0, 200);
  if (proposed.length && !drop.length) error = "no valid border in the answer";
} catch (e) {
  error = error ?? "unparseable answer";
}

const latencyMs = Date.now() - llmStartedAt;
const tokens = res.usage?.total_tokens ?? 0;
const covered = s.obstructions.filter(o => o.edges.some(([a, b]) => drop.some(d => key(d[0], d[1]) === key(a, b)))).length;

return [{json: {
  ...state,
  relaxDrop: drop,
  relax: {
    ...s.relax,
    calls: s.relax.calls + 1,
    latencyMs: s.relax.latencyMs + latencyMs,
    tokens: s.relax.tokens + tokens,
    log: [...s.relax.log, {
      round: s.relax.rounds + 1, advisor: "openrouter", model: s.llm.model, latencyMs, tokens,
      obstructions: s.obstructions.length, proposed: drop.length, coveredObstructions: covered,
      reason, error, raw: text.slice(0, 300)
    }]
  }
}}];
