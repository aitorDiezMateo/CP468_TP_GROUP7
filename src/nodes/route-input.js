// Route Input: a request is either a ready CSP (regions, edges, colors) or a free-text description to be modelled by the LLM.
const input = $input.first().json;
const body = input.body ?? {};
const inputType = typeof body.description === "string" && body.description.trim() ? "text" : "csp";
return [{json: { ...input, inputType }}];
