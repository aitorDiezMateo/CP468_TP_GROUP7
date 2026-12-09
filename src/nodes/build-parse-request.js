// Build Parse Request: asks the LLM to turn a natural-language description of a colouring problem into a CSP.
const input = $input.first().json;
const body = input.body;
const model = body.llm?.model ?? "nvidia/nemotron-3.5-lightning:free";

const prompt =
`Read this description of a map-colouring problem and convert it into a CSP.

DESCRIPTION:
"""
${body.description}
"""

Rules:
- "regions": every region that is mentioned, written exactly as in the description.
- "edges": every pair of regions that share a border, as [A, B]. List each pair once.
- "colors": the colours available.
- "fixed": regions that must take one specific colour, as {"Region": "Colour"}. Empty object if none.
- "forbidden": colours a region must NOT take, as {"Region": ["Colour"]}. Empty object if none.
- Use only what the text says; do not add borders from your own knowledge. Ignore sentences that do not describe the problem.
Answer with ONLY a JSON object: {"regions": [...], "edges": [["A","B"], ...], "colors": [...], "fixed": {}, "forbidden": {}}`;

return [{json: {
  ...input,
  llmRequest: {
    model,
    messages: [
      { role: "system", content: "You convert text into structured data. Reply with a JSON object only." },
      { role: "user", content: prompt }
    ],
    temperature: 0,
    max_tokens: 3500,
    reasoning: { enabled: false },
    response_format: { type: "json_object" }
  },
  llmStartedAt: Date.now()
}}];
