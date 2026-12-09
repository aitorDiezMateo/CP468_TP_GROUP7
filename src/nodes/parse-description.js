// Parse Description: checks the CSP the LLM produced and hands it to Init CSP in the usual request shape.
// Strict on purpose: edges or constraints that mention unknown regions or colours are dropped and counted,
// so the solver never receives an inconsistent problem. Every failure is recorded in `parsing`.
const prev = $("Build Parse Request").first().json;
const res = $input.first().json;
const body = prev.body;

const text = res.choices?.[0]?.message?.content ?? "";
let error = res.error ? String(res.error.message ?? JSON.stringify(res.error)).slice(0, 200) : null;
const dropped = { edges: 0, fixed: 0, forbidden: 0 };

let regions = [];
let edges = [];
let colors = ["Red", "Green", "Blue"];
let fixed = {};
let forbidden = {};

try {
  const p = JSON.parse(text.match(/\{[\s\S]*\}/)[0]);
  regions = [...new Set((p.regions ?? []).map(String))];
  if (Array.isArray(p.colors) && p.colors.length) colors = [...new Set(p.colors.map(String))];

  const known = new Set(regions);
  const seen = new Set();
  for (const e of p.edges ?? []) {
    const ok = Array.isArray(e) && e.length === 2 && known.has(String(e[0])) && known.has(String(e[1])) && String(e[0]) !== String(e[1]);
    const key = ok ? [String(e[0]), String(e[1])].sort().join("|") : null;
    if (!ok) { dropped.edges++; continue; }
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push([String(e[0]), String(e[1])]);
  }
  for (const [r, c] of Object.entries(p.fixed ?? {})) {
    if (known.has(r) && colors.includes(String(c))) fixed[r] = String(c); else dropped.fixed++;
  }
  for (const [r, list] of Object.entries(p.forbidden ?? {})) {
    const ok = known.has(r) && Array.isArray(list);
    const cs = ok ? list.map(String).filter(c => colors.includes(c)) : [];
    if (cs.length) forbidden[r] = cs; else dropped.forbidden++;
  }
  if (!regions.length) error = error ?? "no regions in the answer";
} catch (e) {
  error = error ?? "unparseable answer";
  regions = []; edges = []; fixed = {}; forbidden = {};
}

const parsing = {
  source: "description",
  model: prev.body.llm?.model ?? "nvidia/nemotron-3.5-lightning:free",
  latencyMs: Date.now() - prev.llmStartedAt,
  tokens: res.usage?.total_tokens ?? 0,
  error,
  droppedItems: dropped,
  raw: text.slice(0, 300)
};

const { description, ...rest } = body;
return [{json: {
  body: { ...rest, regions, edges, colors, fixed, forbidden },
  parsing
}}];
