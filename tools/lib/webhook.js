// Client for the n8n webhook that runs the workflow.

const DEFAULT_URL = 'http://localhost:5678/webhook/map-colouring';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * POSTs `body` as JSON and returns the parsed JSON response.
 * Throws an Error with a short message on HTTP errors or non-JSON replies.
 */
async function callWebhook(url, body, timeoutMs = 300000) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error('HTTP ' + res.status + ' ' + text.slice(0, 120).replace(/\s+/g, ' ')); }
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + String(json.message || '').slice(0, 120));
  return json;
}

module.exports = { DEFAULT_URL, sleep, callWebhook };
