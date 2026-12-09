// Parse LLM Advice: validates the LLM answer and turns it into hints for the next attempt.
// The answer is never trusted: unknown or repeated codes are dropped, and any failure
// (HTTP error, bad JSON, empty answer) simply means "no hint", so the solver restarts as usual.
const s = $("Build LLM Request").first().json;
const res = $input.first().json;
const { llmRequest, llmStartedAt, llmAllowed, ...state } = s;

const text = res.choices?.[0]?.message?.content ?? "";
let error = res.error ? String(res.error.message ?? JSON.stringify(res.error)).slice(0, 200) : null;
let priority = [];
let reason = "";

try {
  const parsed = JSON.parse(text.match(/\{[\s\S]*\}/)[0]);
  const proposed = Array.isArray(parsed.priority) ? parsed.priority : [];
  priority = [...new Set(proposed.map(String))].filter(r => llmAllowed.includes(r)).slice(0, s.llm.maxPriority);
  reason = String(parsed.reason ?? "").slice(0, 200);
} catch (e) {
  error = error ?? "unparseable answer";
}

const latencyMs = Date.now() - llmStartedAt;
const tokens = res.usage?.total_tokens ?? 0;

return [{json: {
  ...state,
  hints: { priority: [...new Set([...priority, ...s.hints.priority])].slice(0, s.llm.maxPriority) },
  llmCalls: s.llmCalls + 1,
  llmLatencyMs: s.llmLatencyMs + latencyMs,
  llmTokens: s.llmTokens + tokens,
  llmLog: [...s.llmLog, {
    call: s.llmCalls + 1,
    attempt: s.attempt,
    timestamp: new Date().toISOString(),
    advisor: "openrouter",
    model: s.llm.model,
    stallInfo: s.stallInfo ? { stuck: s.stallInfo.stuck, deepestSize: s.stallInfo.deepestSize } : null,
    latencyMs,
    tokens,
    priority,
    reason,
    error,
    raw: text.slice(0, 300)
  }]
}}];
