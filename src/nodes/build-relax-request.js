// Build Relax Request: tells the LLM why the map cannot be coloured and asks which borders to ignore.
// The LLM only chooses among borders listed in the obstructions; the solver verifies the result afterwards.
const s = $input.first().json;
const { colors } = s;
const shown = s.obstructions.slice(0, 25);

const lines = shown.map((o, i) =>
  "G" + (i + 1) + (o.centre ? " [centre " + o.centre + "]" : "") + ": " + o.edges.map(e => e[0] + "-" + e[1]).join(" ")
);
const more = s.obstructions.length > shown.length ? "\n(" + (s.obstructions.length - shown.length) + " more groups are not shown.)" : "";

const prompt =
`A map must be coloured with ${colors.length} colours (${colors.join(", ")}) so that neighbouring regions differ, but a search proved this is impossible.
The cause is the groups of regions below. In each group, every listed border (A-B means regions A and B touch) is needed to make it impossible:
ignoring ANY ONE border of a group removes that group's problem.

${lines.join("\n")}${more}

We may IGNORE some borders (allow the same colour on both sides) but want to ignore as FEW as possible.
Choose borders that together fix every group. A border that appears in several groups fixes all of them at once, so prefer those.
Use only borders written above, at most ${s.relax.maxDrop} of them.
Answer with ONLY a JSON object: {"drop": [["A","B"], ...], "reason": "<one short sentence>"}`;

return [{json: {
  ...s,
  llmRequest: {
    model: s.llm.model,
    messages: [
      { role: "system", content: "You are an expert in constraint satisfaction and graph colouring. Reply with a JSON object only." },
      { role: "user", content: prompt }
    ],
    temperature: 0,
    max_tokens: 1200,
    reasoning: { enabled: false },
    response_format: { type: "json_object" }
  },
  llmStartedAt: Date.now()
}}];
